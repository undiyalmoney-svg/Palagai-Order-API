'use strict';

const https = require('https');
const axios = require('axios');
const { listMembers } = require('./universe');

const INSTRUMENTS_URL = 'https://growwapi-assets.groww.in/instruments/instrument.csv';
const CSV_TTL_MS = 12 * 60 * 60 * 1000;
const STRIKE_WINDOW = 12;
const RATE = 0.065;

const INDEX_UNDERS = [
  { symbol: 'NIFTY', name: 'NIFTY', heatmap: 'NIFTY50', exchange: 'NSE' },
  { symbol: 'BANKNIFTY', name: 'NIFTY BANK', heatmap: 'BANKNIFTY', exchange: 'NSE' },
  { symbol: 'SENSEX', name: 'SENSEX', heatmap: 'SENSEX', exchange: 'BSE' },
];

const ipv4HttpsAgent = new https.Agent({ family: 4, keepAlive: true });
const client = axios.create({
  timeout: 60_000,
  validateStatus: () => true,
  httpsAgent: ipv4HttpsAgent,
  maxContentLength: 80_000_000,
  headers: {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    Accept: 'text/csv,text/plain,*/*',
  },
});

function allowedStocks() {
  const seen = new Map();
  for (const id of ['NIFTY50', 'BANKNIFTY', 'SENSEX']) {
    for (const row of listMembers(id)) {
      const prev = seen.get(row.symbol) || { symbol: row.symbol, name: row.name, groups: [] };
      if (!prev.groups.includes(id)) prev.groups.push(id);
      seen.set(row.symbol, prev);
    }
  }
  return [...seen.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}

function allowedSet() {
  const set = new Set(INDEX_UNDERS.map((i) => i.symbol));
  for (const row of allowedStocks()) set.add(row.symbol);
  return set;
}

function listPaperUnderlyings() {
  return {
    indices: INDEX_UNDERS.map((i) => ({ symbol: i.symbol, name: i.name, heatmap: i.heatmap })),
    stocks: allowedStocks(),
  };
}

function heatmapIdFor(symbol) {
  const hit = INDEX_UNDERS.find((i) => i.symbol === symbol);
  if (hit) return hit.heatmap;
  const stocks = allowedStocks();
  const row = stocks.find((s) => s.symbol === symbol);
  if (row?.groups?.includes('NIFTY50')) return 'NIFTY50';
  if (row?.groups?.includes('BANKNIFTY')) return 'BANKNIFTY';
  return 'SENSEX';
}

function istDay(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
}

function yearsToExpiry(expiry) {
  const now = Date.now();
  const end = Date.parse(`${expiry}T15:30:00+05:30`);
  const t = (end - now) / (365.25 * 24 * 3600 * 1000);
  return Math.max(t, 1 / 365.25);
}

function cdf(x) {
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const sign = x < 0 ? -1 : 1;
  const t = 1 / (1 + p * Math.abs(x));
  const y = 1 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp((-x * x) / 2);
  return 0.5 * (1 + sign * y);
}

function blackScholes(spot, strike, t, iv, call) {
  if (!(spot > 0) || !(strike > 0) || !(iv > 0)) {
    return Math.max(call ? spot - strike : strike - spot, 0);
  }
  const sqrtT = Math.sqrt(t);
  const d1 = (Math.log(spot / strike) + (RATE + (iv * iv) / 2) * t) / (iv * sqrtT);
  const d2 = d1 - iv * sqrtT;
  if (call) return spot * cdf(d1) - strike * Math.exp(-RATE * t) * cdf(d2);
  return strike * Math.exp(-RATE * t) * cdf(-d2) - spot * cdf(-d1);
}

function ivFor(symbol) {
  if (symbol === 'NIFTY' || symbol === 'SENSEX') return 0.13;
  if (symbol === 'BANKNIFTY') return 0.16;
  return 0.22;
}

function roundTick(n, tick = 0.05) {
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n / tick) * tick;
}

function parseCsv(text, allow) {
  const book = new Map();
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;
    const cols = line.split(',');
    const type = cols[5];
    const segment = cols[6];
    const under = cols[9];
    if (segment !== 'FNO' || (type !== 'CE' && type !== 'PE') || !allow.has(under)) continue;
    const expiry = cols[11];
    const strike = Number(cols[12]);
    const lot = Number(cols[13]);
    const trading = cols[2];
    if (!expiry || !Number.isFinite(strike) || !trading) continue;
    let rec = book.get(under);
    if (!rec) {
      rec = { lotSize: Number.isFinite(lot) && lot > 0 ? lot : 1, expiries: new Map() };
      book.set(under, rec);
    }
    if (Number.isFinite(lot) && lot > 0) rec.lotSize = lot;
    let exp = rec.expiries.get(expiry);
    if (!exp) {
      exp = new Map();
      rec.expiries.set(expiry, exp);
    }
    let row = exp.get(strike);
    if (!row) {
      row = { strike, ce: null, pe: null };
      exp.set(strike, row);
    }
    if (type === 'CE') row.ce = trading;
    else row.pe = trading;
  }
  return book;
}

function nearestExpiry(expiries, asOf = istDay()) {
  const dates = [...expiries].sort();
  return dates.find((d) => d >= asOf) || dates[dates.length - 1] || null;
}

function atmWindow(strikes, spot) {
  const sorted = [...strikes].sort((a, b) => a - b);
  if (!sorted.length) return [];
  if (!(spot > 0)) return sorted.slice(0, STRIKE_WINDOW * 2 + 1);
  let best = 0;
  let gap = Infinity;
  sorted.forEach((s, i) => {
    const g = Math.abs(s - spot);
    if (g < gap) {
      gap = g;
      best = i;
    }
  });
  return sorted.slice(Math.max(0, best - STRIKE_WINDOW), best + STRIKE_WINDOW + 1);
}

class OptionChainBook {
  constructor(opts = {}) {
    this.fetchCsv = opts.fetchCsv || defaultFetchCsv;
    this.now = opts.now || (() => Date.now());
    this.cache = null;
    this.cachedAt = 0;
    this.pending = null;
  }

  async book() {
    const now = this.now();
    if (this.cache && now - this.cachedAt < CSV_TTL_MS) return this.cache;
    if (this.pending) return this.pending;
    this.pending = this.fetchCsv()
      .then((text) => {
        this.cache = parseCsv(text, allowedSet());
        this.cachedAt = this.now();
        this.pending = null;
        return this.cache;
      })
      .catch((err) => {
        this.pending = null;
        if (this.cache) return this.cache;
        throw err;
      });
    return this.pending;
  }
}

async function defaultFetchCsv() {
  const res = await client.get(INSTRUMENTS_URL);
  if (res.status >= 400) throw new Error(`instruments HTTP ${res.status}`);
  return res.data;
}

async function spotFromHeatmap(heatmap, symbol) {
  const snap = await heatmap.snapshot(heatmapIdFor(symbol));
  if (INDEX_UNDERS.some((i) => i.symbol === symbol)) {
    return Number(snap?.index?.ltp) || null;
  }
  const row = (snap?.companies || []).find((c) => c.symbol === symbol);
  return Number(row?.ltp) || null;
}

async function optionChainFor(heatmap, bookLoader, symbol, expiry) {
  const name = String(symbol || 'NIFTY').toUpperCase().replace(/\s+/g, '');
  const allow = allowedSet();
  if (!allow.has(name)) {
    const err = new Error(`No paper chain for ${name}`);
    err.status = 404;
    throw err;
  }
  const book = await bookLoader.book();
  const rec = book.get(name);
  if (!rec) {
    const err = new Error(`No F&O contracts for ${name}`);
    err.status = 404;
    throw err;
  }
  const expiries = [...rec.expiries.keys()].sort();
  const want = expiry && rec.expiries.has(expiry) ? expiry : nearestExpiry(expiries);
  const strikes = rec.expiries.get(want);
  const spot = await spotFromHeatmap(heatmap, name);
  const window = atmWindow([...strikes.keys()], spot);
  const t = yearsToExpiry(want);
  const iv = ivFor(name);
  const rows = window.map((strike) => {
    const cell = strikes.get(strike);
    const ceLtp = roundTick(blackScholes(spot, strike, t, iv, true));
    const peLtp = roundTick(blackScholes(spot, strike, t, iv, false));
    return {
      strike,
      ce: cell?.ce ? { symbol: cell.ce, ltp: ceLtp } : null,
      pe: cell?.pe ? { symbol: cell.pe, ltp: peLtp } : null,
    };
  });
  return {
    public: true,
    paperPremium: true,
    symbol: name,
    expiry: want,
    expiries,
    spot,
    lotSize: rec.lotSize,
    atm: window.length ? window.reduce((best, s) => (Math.abs(s - (spot || 0)) < Math.abs(best - (spot || 0)) ? s : best), window[0]) : null,
    rows,
    warning: 'Paper premium from the underlying last, not a live option last.',
  };
}

module.exports = {
  INDEX_UNDERS,
  OptionChainBook,
  listPaperUnderlyings,
  optionChainFor,
  parseCsv,
  blackScholes,
  nearestExpiry,
  atmWindow,
  heatmapIdFor,
  allowedSet,
};
