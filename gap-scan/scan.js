'use strict';

const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { universe } = require('./universe');
const { rowFromQuote, splitSides, matchQuote, pickStocks, emptyPicks, emptySummary, summarizeStocks } = require('./gap');

const MASTER_URL =
  'https://margincalculator.angelone.in/OpenAPI_File/files/OpenAPIScripMaster.json';
const MASTER_URLS = [
  MASTER_URL,
  'https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json',
];
const MASTER_HEADERS = {
  Accept: 'application/json',
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
};

let masterMemo = null;
let masterAt = 0;

function masterCachePath() {
  return process.env.ANGEL_SCRIP_MASTER || path.join(__dirname, '..', 'data', 'angel', 'scrip-master.json');
}

function readMasterCache() {
  try {
    const data = JSON.parse(fs.readFileSync(masterCachePath(), 'utf8'));
    return Array.isArray(data) && data.length ? data : null;
  } catch {
    return null;
  }
}

function writeMasterCache(rows) {
  if (!Array.isArray(rows) || !rows.length) return;
  try {
    const file = masterCachePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rows));
    fs.renameSync(tmp, file);
  } catch {
    // Cache is a speed-up. Quotes still work from searchScrip.
  }
}

function connectedAccount(state, accountId) {
  const wanted = accountId === 'wife' ? 'wife' : 'mine';
  const pick = state?.accounts?.[wanted];
  if (pick?.jwtToken && pick?.apiKey) return pick;
  return Object.values(state?.accounts || {}).find((a) => a?.jwtToken && a?.apiKey) || null;
}

function norm(s) {
  return String(s || '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function isIndexRow(row) {
  const t = String(row?.instrumenttype || row?.instrumentType || '').toUpperCase();
  return t === 'AMXIDX' || t === 'INDEX' || t.includes('IDX');
}

function fromMaster(master, inst) {
  const rows = Array.isArray(master) ? master : [];
  if (inst.kind === 'index') {
    const aliases = (inst.aliases || [inst.symbol]).map(norm);
    return (
      rows.find((row) => {
        const exch = String(row.exch_seg || row.exchange || '').toUpperCase();
        if (exch !== inst.exchange) return false;
        if (!isIndexRow(row) && inst.id !== 'sensex') return false;
        const name = norm(row.name);
        const symbol = norm(row.symbol);
        return aliases.includes(name) || aliases.includes(symbol);
      }) || null
    );
  }
  const want = norm(inst.symbol);
  const nse = rows.filter((row) => String(row.exch_seg || row.exchange || '').toUpperCase() === 'NSE');
  return (
    nse.find((row) => norm(row.symbol) === `${want}-EQ`) ||
    nse.find((row) => norm(row.symbol) === want && String(row.instrumenttype || '').toUpperCase() === 'EQ') ||
    null
  );
}

function withTokens(master, list) {
  return list.map((inst) => {
    const hit = fromMaster(master, inst);
    const token = String(hit?.token || hit?.symboltoken || inst.token || '').trim();
    const exchange = String(hit?.exch_seg || hit?.exchange || inst.exchange).toUpperCase();
    return { ...inst, token, exchange };
  });
}

async function loadMaster(fetcher) {
  if (masterMemo && Date.now() - masterAt < 6 * 60 * 60 * 1000) return masterMemo;
  let lastErr;
  try {
    const data = await fetcher();
    if (Array.isArray(data) && data.length) {
      masterMemo = data;
      masterAt = Date.now();
      if (data.length < 80_000) writeMasterCache(data);
      return masterMemo;
    }
  } catch (err) {
    lastErr = err;
  }
  const cached = readMasterCache();
  if (cached) {
    masterMemo = cached;
    masterAt = Date.now();
    return masterMemo;
  }
  if (lastErr) throw lastErr;
  return [];
}

async function defaultMasterFetcher() {
  let lastErr;
  for (const url of MASTER_URLS) {
    try {
      const res = await axios.get(url, {
        timeout: 30_000,
        headers: MASTER_HEADERS,
        maxContentLength: 80 * 1024 * 1024,
      });
      if (Array.isArray(res.data) && res.data.length) return res.data;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Could not load Angel scrip master.');
}

function eqSymbol(inst) {
  const raw = String(inst?.symbol || inst?.id || '')
    .toUpperCase()
    .trim();
  if (!raw) return '';
  return raw.endsWith('-EQ') ? raw : `${raw}-EQ`;
}

async function fillMissingTokens(account, api, instruments) {
  if (!account || typeof api?.searchScrip !== 'function') return instruments;
  const out = [];
  for (const inst of instruments || []) {
    if (String(inst.token || '').trim()) {
      out.push(inst);
      continue;
    }
    try {
      const rows = await api.searchScrip(account, inst.exchange || 'NSE', inst.symbol || inst.id);
      const want = eqSymbol(inst);
      const hit =
        (rows || []).find((r) => String(r.tradingsymbol || r.symbol || '').toUpperCase() === want) ||
        (rows || []).find((r) => String(r.tradingsymbol || r.symbol || '').toUpperCase().endsWith('-EQ'));
      const token = String(hit?.symboltoken || hit?.token || '').trim();
      out.push(token ? { ...inst, token } : inst);
    } catch {
      out.push(inst);
    }
  }
  return out;
}

function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

async function fetchQuotes(account, instruments, api) {
  const byEx = {};
  for (const inst of instruments) {
    if (!inst.token) continue;
    (byEx[inst.exchange] ||= []).push(String(inst.token));
  }
  const fetched = [];
  for (const [exchange, tokens] of Object.entries(byEx)) {
    for (const part of chunk(tokens, 49)) {
      const rows = await api.getQuotes(account, { [exchange]: part }, 'FULL');
      if (Array.isArray(rows)) fetched.push(...rows);
    }
  }
  return fetched;
}

function rowsFromQuotes(instruments, quotes) {
  return instruments.map((inst) => {
    const quote = (quotes || []).find((q) => matchQuote(inst, q));
    return rowFromQuote(inst, quote || {});
  });
}

function emptySides() {
  return { up: [], down: [], rest: [] };
}

async function scanGaps(opts = {}) {
  const store = opts.store;
  const api = opts.client;
  const state = store.load();
  const account = connectedAccount(state, opts.accountId);
  if (!account) {
    return {
      connected: false,
      needTotp: true,
      message: 'Connect Angel One first.',
      asOf: new Date().toISOString(),
      indices: emptySides(),
      stocks: emptySides(),
      picks: emptyPicks(),
      summary: emptySummary(),
    };
  }
  const list = universe();
  let master = [];
  try {
    master = await loadMaster(opts.loadMaster || defaultMasterFetcher);
  } catch {
    master = [];
  }
  let instruments = withTokens(master, list);
  if (instruments.some((i) => !String(i.token || '').trim())) {
    instruments = await fillMissingTokens(account, api, instruments);
  }
  const quotes = await fetchQuotes(account, instruments, api);
  const rows = rowsFromQuotes(instruments, quotes);
  const stockRows = rows.filter((r) => r.kind === 'stock');
  const indices = splitSides(rows.filter((r) => r.kind === 'index'));
  const stocks = splitSides(stockRows);
  const picks = pickStocks(stockRows);
  const missingTokens = instruments.filter((i) => i.kind === 'stock' && !String(i.token || '').trim()).length;
  return {
    connected: true,
    needTotp: false,
    message: null,
    asOf: new Date().toISOString(),
    accountId: account.id,
    indices,
    stocks,
    picks,
    summary: summarizeStocks(stockRows, { connected: true, missingTokens }),
  };
}

function resetMasterCache() {
  masterMemo = null;
  masterAt = 0;
}

module.exports = {
  connectedAccount,
  fromMaster,
  withTokens,
  fetchQuotes,
  rowsFromQuotes,
  scanGaps,
  fillMissingTokens,
  resetMasterCache,
  loadMaster,
  defaultMasterFetcher,
  readMasterCache,
  writeMasterCache,
  MASTER_URL,
  MASTER_URLS,
};
