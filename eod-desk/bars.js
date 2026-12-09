'use strict';

const axios = require('axios');
const { BOOKS, STOCK_LEADERS } = require('./books');

const CACHE_MS = 45 * 60 * 1000;
const cache = new Map();

function syntheticBars({ startPx, n = 48, drift = 0.006, seed = 1, prefix = '2026-08' }) {
  const bars = [];
  let px = startPx;
  let day = 1;
  let month = Number(String(prefix).slice(5, 7)) || 8;
  let year = Number(String(prefix).slice(0, 4)) || 2026;
  while (bars.length < n) {
    const d = new Date(Date.UTC(year, month - 1, day));
    const wd = d.getUTCDay();
    day += 1;
    if (day > 28) {
      day = 1;
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
    }
    if (wd === 0 || wd === 6) continue;
    const wobble = ((bars.length * 13 + seed) % 7 - 3) * 0.0008;
    const o = px;
    const c = o * (1 + drift + wobble);
    const h = Math.max(o, c) * (1.002 + (bars.length % 5) * 0.0004);
    const l = Math.min(o, c) * (0.998 - (bars.length % 4) * 0.0003);
    bars.push({
      d: d.toISOString().slice(0, 10),
      o: roundPx(o),
      h: roundPx(h),
      l: roundPx(l),
      c: roundPx(c),
    });
    px = c;
  }
  return bars;
}

function roundPx(n) {
  return Math.round(n * 100) / 100;
}

function parseYahoo(body) {
  const result = body?.chart?.result?.[0];
  const ts = result?.timestamp || [];
  const q = result?.indicators?.quote?.[0] || {};
  const bars = [];
  for (let i = 0; i < ts.length; i++) {
    const o = Number(q.open?.[i]);
    const h = Number(q.high?.[i]);
    const l = Number(q.low?.[i]);
    const c = Number(q.close?.[i]);
    if (!(o > 0 && h > 0 && l > 0 && c > 0)) continue;
    bars.push({
      d: new Date(ts[i] * 1000).toISOString().slice(0, 10),
      o,
      h,
      l,
      c,
    });
  }
  return bars;
}

async function fetchYahoo(symbol) {
  const hit = cache.get(symbol);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.bars;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}`;
  const res = await axios.get(url, {
    params: { interval: '1d', range: '6mo' },
    timeout: 12_000,
    headers: { 'User-Agent': 'Mozilla/5.0 Palagai-EOD/1.0' },
  });
  const bars = parseYahoo(res.data);
  if (bars.length < 12) throw new Error(`Yahoo returned ${bars.length} bars for ${symbol}`);
  cache.set(symbol, { at: Date.now(), bars });
  return bars;
}

async function loadSeries(symbol, fallback) {
  try {
    const bars = await fetchYahoo(symbol);
    return { bars, source: 'yahoo', symbol };
  } catch (err) {
    return {
      bars: fallback(),
      source: 'synthetic-fallback',
      symbol,
      warning: err.message || String(err),
    };
  }
}

async function loadAllBars() {
  const indexBooks = BOOKS.filter((b) => b.yahoo);
  const loaded = {};
  await Promise.all(
    indexBooks.map(async (book) => {
      loaded[book.id] = await loadSeries(book.yahoo, () =>
        syntheticBars({
          startPx: book.id === 'crudeoilmini' ? 72 : book.id === 'banknifty' ? 52_000 : book.id === 'sensex' ? 81_000 : 24_800,
          drift: 0.0055,
          seed: book.id.length,
        }),
      );
    }),
  );

  const stocks = [];
  for (const row of STOCK_LEADERS) {
    stocks.push({
      name: row.name,
      ...(await loadSeries(row.symbol, () =>
        syntheticBars({ startPx: 800 + row.name.length * 17, drift: 0.004, seed: row.name.length }),
      )),
    });
  }
  loaded.stocks = { names: stocks, source: stocks.every((s) => s.source === 'yahoo') ? 'yahoo' : 'mixed' };
  return loaded;
}

module.exports = { syntheticBars, parseYahoo, loadSeries, loadAllBars, CACHE_MS };
