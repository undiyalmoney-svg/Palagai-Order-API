'use strict';

const axios = require('axios');
const { universe } = require('./universe');
const { rowFromQuote, splitSides, matchQuote, pickStocks, emptyPicks, emptySummary, summarizeStocks } = require('./gap');

const MASTER_URL =
  'https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json';

let masterMemo = null;
let masterAt = 0;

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
  const data = await fetcher();
  masterMemo = Array.isArray(data) ? data : [];
  masterAt = Date.now();
  return masterMemo;
}

function defaultMasterFetcher() {
  return axios.get(MASTER_URL, { timeout: 30_000 }).then((res) => res.data);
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
  const master = await loadMaster(opts.loadMaster || defaultMasterFetcher);
  const instruments = withTokens(master, list);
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
  resetMasterCache,
  loadMaster,
  defaultMasterFetcher,
  MASTER_URL,
};
