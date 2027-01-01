'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

const tmp = path.join(os.tmpdir(), `angel-research-${process.pid}.json`);
process.env.ANGEL_RESEARCH_STATE = tmp;
process.env.ANGEL_RESEARCH_HIST_DELAY = '0';
try {
  fs.unlinkSync(tmp);
} catch {
  // first run
}

const { attachAngel } = require('./routes');
const worker = require('./research-worker');
const store = require('./research-store');
const hist = require('./research-hist');
const book = require('./research-paper-book');
const { twoLegRoundTripCharges } = require('./option-charges');

test('charges on a tiny 1h move leave a paper loss', () => {
  const gross = (20.15 - 20) * 250 * 2;
  const charges = twoLegRoundTripCharges(20, 20.15, 20, 20.15, 250);
  assert.ok(gross > 0);
  assert.ok(gross - charges < 0);
});

test('worker source never places Angel orders', () => {
  const src = fs.readFileSync(require.resolve('./research-worker.js'), 'utf8');
  assert.doesNotMatch(src, /placeOrder/);
  assert.doesNotMatch(src, /cancelOrder/);
});

test('worker analyzes every second with no small trade cap', () => {
  assert.equal(worker.TICK_MS, 1000);
  assert.ok(book.MAX_OPEN >= 1000);
});

test('arm then tick papers a long straddle after charges and stop keeps snapshot', async () => {
  store.save(store.empty(store.todayIst()));
  const fat = {
    under: 'RELIANCE',
    label: 'RELIANCE',
    strike: 1600,
    lotSize: 250,
    spot: 1600,
    kind: 'long',
    score: 80,
    combined: 10,
    movePct: 2.4,
    changePct: 2.4,
    state: 'extending',
    ce: { symbol: 'RCE', ltp: 5, token: '1', exchange: 'NFO' },
    pe: { symbol: 'RPE', ltp: 5, token: '2', exchange: 'NFO' },
  };
  worker.setAccountLookup(() => ({ jwtToken: 't', apiKey: 'k' }));
  worker.setClient({
    getCandleData: async () => Array.from({ length: 12 }, (_, i) => [`t${i}`, 1500, 1680, 1490, 1670, 1]),
  });
  worker.setRunResearch(async () => ({
    paperOnly: true,
    liveTrading: false,
    connected: true,
    needTotp: false,
    message: null,
    fills: [],
    closed: [],
    open: [],
    notes: [],
    summary: { fillCount: 0, closedCount: 0, openCount: 0, wins: 0, losses: 0, winPct: 0, realizedRs: 0, unrealisedRs: 0, netRs: 0 },
    market: {
      indices: [{ symbol: 'NIFTY', label: 'Nifty 50', last: 26240, changePct: 1.1, token: '999' }],
      nse: [{ symbol: 'RELIANCE', last: 1600, changePct: 2.4, token: '2885' }],
      bse: [],
      commodities: [],
      options: [],
      straddles: [fat],
      strangles: [
        {
          ...fat,
          under: 'INFY',
          label: 'INFY',
          ceStrike: 1620,
          peStrike: 1580,
          ce: { symbol: 'ICE', ltp: 4, token: '3', exchange: 'NFO' },
          pe: { symbol: 'IPE', ltp: 4, token: '4', exchange: 'NFO' },
          combined: 8,
        },
      ],
    },
  }));
  try {
    worker.arm({ accountId: 'mine' });
    await worker.tick();
    const st = worker.status();
    assert.equal(st.liveTrading, false);
    assert.equal(st.dropletPlacing, true);
    assert.ok((st.lab?.ranked || []).length >= 2, JSON.stringify(st.lab || st.lastError));
    assert.ok(st.paper.positions.length >= 2);
    assert.ok(st.lastMessage.match(/Chrome/i));
    assert.ok(st.lastMessage.match(/Discover|Testing|Confirmed/i));
    const stopped = worker.stop();
    assert.equal(stopped.dropletPlacing, false);
    assert.ok(stopped.paper.positions.length >= 2);
  } finally {
    worker.halt();
  }
});

test('worker papers a moving stock when no straddle quotes exist', async () => {
  store.save(store.empty(store.todayIst()));
  worker.setAccountLookup(() => ({ jwtToken: 't', apiKey: 'k' }));
  worker.setClient({ getCandleData: async () => [] });
  worker.setRunResearch(async () => ({
    paperOnly: true,
    liveTrading: false,
    connected: true,
    needTotp: false,
    fills: [],
    closed: [],
    open: [],
    notes: [],
    summary: { fillCount: 0, closedCount: 0, openCount: 0, wins: 0, losses: 0, winPct: 0, realizedRs: 0, unrealisedRs: 0, netRs: 0 },
    market: {
      indices: [{ id: 'nifty', symbol: 'NIFTY', label: 'Nifty 50', last: 26100, changePct: 1.1, prevClose: 26000, open: 26050, state: 'extending' }],
      nse: [
        { symbol: 'RELIANCE', label: 'RELIANCE', last: 1405, changePct: 2.2, gapPct: 2.1, vsOpenPct: 0.4, state: 'extending', sleeve: 'NSE' },
        { symbol: 'INFY', label: 'INFY', last: 1500, changePct: 1.8, gapPct: 1.4, vsOpenPct: 0.5, state: 'extending', sleeve: 'NSE' },
        { symbol: 'TCS', label: 'TCS', last: 4000, changePct: 1.5, gapPct: 1.1, vsOpenPct: 0.4, state: 'extending', sleeve: 'NSE' },
      ],
      bse: [],
      commodities: [],
      options: [],
      straddles: [],
      strangles: [],
    },
  }));
  try {
    worker.arm({ accountId: 'mine' });
    await worker.tick();
    const st = worker.status();
    assert.equal(st.liveTrading, false);
    const stocks = st.paper.positions.filter((p) => p.kind === 'stock').map((p) => p.symbol).sort();
    assert.equal(stocks.length, 1, JSON.stringify(st.paper.positions));
    assert.equal(stocks[0], 'RELIANCE');
    const pos = st.paper.positions[0];
    assert.ok(pos.qty * pos.avg <= 10_000, JSON.stringify(pos));
  } finally {
    worker.halt();
  }
});

test('chop still papers a moving stock and keeps discovering', async () => {
  store.save(store.empty(store.todayIst()));
  worker.setAccountLookup(() => ({ jwtToken: 't', apiKey: 'k' }));
  worker.setClient({ getCandleData: async () => [] });
  worker.setRunResearch(async () => ({
    paperOnly: true,
    liveTrading: false,
    connected: true,
    needTotp: false,
    fills: [],
    closed: [],
    open: [],
    notes: [],
    summary: { fillCount: 0, closedCount: 0, openCount: 0, wins: 0, losses: 0, winPct: 0, realizedRs: 0, unrealisedRs: 0, netRs: 0 },
    market: {
      indices: [{ id: 'nifty', symbol: 'NIFTY', label: 'Nifty 50', last: 26100, changePct: 0.05, prevClose: 26090, open: 26095, state: 'inside' }],
      nse: [{ symbol: 'RELIANCE', label: 'RELIANCE', last: 1405, changePct: 2.2, gapPct: 2.1, vsOpenPct: 0.4, state: 'extending', sleeve: 'NSE' }],
      bse: [],
      commodities: [],
      options: [],
      straddles: [],
      strangles: [],
    },
  }));
  try {
    worker.arm({ accountId: 'mine' });
    await worker.tick();
    const st = worker.status();
    assert.equal(st.liveTrading, false);
    assert.ok(st.paper.positions.some((p) => p.symbol === 'RELIANCE' && p.kind === 'stock'), JSON.stringify(st.paper.positions));
    assert.equal(st.strategy?.id, 'testing');
    assert.match(st.strategy.rule, /Testing stock/i);
    assert.match(st.lastMessage, /Testing stock/i);
    assert.doesNotMatch(st.lastMessage, /Standing down/i);
  } finally {
    worker.halt();
  }
});

test('chop with no mover keeps discovering and does not sit dump', async () => {
  store.save(store.empty(store.todayIst()));
  worker.setAccountLookup(() => ({ jwtToken: 't', apiKey: 'k' }));
  worker.setClient({ getCandleData: async () => [] });
  worker.setRunResearch(async () => ({
    paperOnly: true,
    liveTrading: false,
    connected: true,
    needTotp: false,
    fills: [],
    closed: [],
    open: [],
    notes: [],
    summary: { fillCount: 0, closedCount: 0, openCount: 0, wins: 0, losses: 0, winPct: 0, realizedRs: 0, unrealisedRs: 0, netRs: 0 },
    market: {
      indices: [{ id: 'nifty', symbol: 'NIFTY', label: 'Nifty 50', last: 26100, changePct: 0.05, prevClose: 26090, open: 26095, state: 'inside' }],
      nse: [{ symbol: 'RELIANCE', label: 'RELIANCE', last: 1405, changePct: 0.08, gapPct: 0.05, vsOpenPct: 0.02, state: 'inside', sleeve: 'NSE' }],
      bse: [],
      commodities: [],
      options: [],
      straddles: [],
      strangles: [],
    },
  }));
  try {
    worker.arm({ accountId: 'mine' });
    await worker.tick();
    const st = worker.status();
    assert.equal(st.liveTrading, false);
    assert.equal(st.paper.positions.length, 0, JSON.stringify(st.paper.positions));
    assert.equal(st.strategy?.id, 'discover-test-confirm');
    assert.match(st.strategy.rule, /Discover a sleeve/i);
    assert.match(st.lastMessage, /Discover a sleeve/i);
    assert.doesNotMatch(st.lastMessage, /Standing down/i);
  } finally {
    worker.halt();
  }
});

test('confirmed stock sleeve is taught and new straddles stay skipped when ruled out', async () => {
  const empty = store.empty(store.todayIst());
  empty.stats = {
    'RELIANCE-stock-CE': { trades: 1, wins: 1, losses: 0, netRs: 420, kind: 'stock', title: 'RELIANCE' },
    'SBILIFE-straddle': { trades: 1, wins: 0, losses: 1, netRs: -800, kind: 'straddle', title: 'SBILIFE' },
    'JIOFIN-straddle': { trades: 1, wins: 0, losses: 1, netRs: -320, kind: 'straddle', title: 'JIOFIN' },
  };
  store.save(empty);
  worker.setAccountLookup(() => ({ jwtToken: 't', apiKey: 'k' }));
  worker.setClient({ getCandleData: async () => [] });
  worker.setRunResearch(async () => ({
    paperOnly: true,
    liveTrading: false,
    connected: true,
    needTotp: false,
    fills: [],
    closed: [],
    open: [],
    notes: [],
    summary: { fillCount: 0, closedCount: 0, openCount: 0, wins: 0, losses: 0, winPct: 0, realizedRs: 0, unrealisedRs: 0, netRs: 0 },
    market: {
      indices: [{ id: 'nifty', symbol: 'NIFTY', label: 'Nifty 50', last: 26100, changePct: 1.1, prevClose: 26000, open: 26050, state: 'extending' }],
      nse: [{ symbol: 'INFY', label: 'INFY', last: 1500, changePct: 1.8, gapPct: 1.4, vsOpenPct: 0.5, state: 'extending', sleeve: 'NSE' }],
      bse: [],
      commodities: [],
      options: [],
      straddles: [
        {
          under: 'TCS',
          label: 'TCS',
          strike: 4000,
          lotSize: 150,
          spot: 4000,
          kind: 'long',
          score: 80,
          combined: 10,
          movePct: 2.4,
          changePct: 2.4,
          state: 'extending',
          ce: { symbol: 'TCE', ltp: 5, token: '1', exchange: 'NFO' },
          pe: { symbol: 'TPE', ltp: 5, token: '2', exchange: 'NFO' },
        },
      ],
      strangles: [],
    },
  }));
  try {
    worker.arm({ accountId: 'mine' });
    await worker.tick();
    const st = worker.status();
    assert.equal(st.strategy?.id, 'confirmed-stock');
    assert.match(st.lastMessage, /Confirmed on paper/i);
    assert.ok(st.paper.positions.some((p) => p.symbol === 'INFY' && p.kind === 'stock'), JSON.stringify(st.paper.positions));
    assert.equal(st.paper.positions.some((p) => /TCE|TPE/.test(p.symbol)), false);
  } finally {
    worker.halt();
  }
});

test('POST start/stop are paper-only and do not live-trade', async () => {
  const app = express();
  app.use(express.json());
  const router = express.Router();
  attachAngel(router, {
    runResearch: async () => ({
      paperOnly: true,
      liveTrading: false,
      connected: true,
      needTotp: false,
      message: null,
      disclaimer: 'Research only.',
      fills: [],
      closed: [],
      open: [],
      notes: [],
      summary: { fillCount: 0, closedCount: 0, openCount: 0, wins: 0, losses: 0, winPct: 0, realizedRs: 0, unrealisedRs: 0, netRs: 0 },
    }),
    researchWorker: {
      arm: ({ accountId }) => ({
        dropletPlacing: true,
        paperOnly: true,
        liveTrading: false,
        accountId,
        lab: { ranked: [], disclaimer: 'charges' },
        paper: { cashRs: 1, positions: [] },
      }),
      kick: async () => {},
      stop: () => ({ dropletPlacing: false, paperOnly: true, liveTrading: false }),
      status: () => ({ dropletPlacing: false, paperOnly: true, liveTrading: false }),
    },
  });
  app.use(router);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const started = await fetch(`http://127.0.0.1:${port}/angel/research/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accountId: 'mine' }),
    });
    const startBody = await started.json();
    assert.equal(started.status, 200);
    assert.equal(startBody.liveTrading, false);
    assert.equal(startBody.dropletPlacing, true);
    const stopped = await fetch(`http://127.0.0.1:${port}/angel/research/stop`, { method: 'POST' });
    const stopBody = await stopped.json();
    assert.equal(stopBody.dropletPlacing, false);
    assert.equal(stopBody.liveTrading, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

function hourBars(start, end, n = 12) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const o = start + ((end - start) * i) / n;
    const c = start + ((end - start) * (i + 1)) / n;
    out.push([i, o, Math.max(o, c) + 0.3, Math.min(o, c) - 0.3, c, 10]);
  }
  return out;
}

test('identified stock sleeve is checked against 5m history even when quotes remain', async () => {
  process.env.ANGEL_RESEARCH_HIST_DELAY = '0';
  const empty = store.empty(store.todayIst());
  empty.stats = {
    'EICHERMOT-stock-CE': { trades: 9, wins: 9, losses: 0, netRs: 167.55, kind: 'stock', title: 'EICHERMOT EQ' },
  };
  store.save(empty);
  hist.resetClock();
  const up = [...hourBars(1400, 1430), ...hourBars(1430, 1460), ...hourBars(1460, 1490)];
  worker.setAccountLookup(() => ({ jwtToken: 't', apiKey: 'k' }));
  worker.setClient({
    searchScrip: async (_acc, _ex, name) => [{ tradingsymbol: name, symboltoken: '2885' }],
    getCandleData: async () => up,
  });
  worker.setRunResearch(async () => ({
    paperOnly: true,
    liveTrading: false,
    connected: true,
    needTotp: false,
    fills: [],
    closed: [],
    open: [],
    notes: [],
    summary: { fillCount: 0, closedCount: 0, openCount: 0, wins: 0, losses: 0, winPct: 0, realizedRs: 0, unrealisedRs: 0, netRs: 0 },
    market: {
      nse: [{ symbol: 'EICHERMOT', last: 7100, changePct: 0.1, token: '910' }],
      bse: [],
      commodities: [],
      options: [],
      straddles: [],
      strangles: [],
      indices: [],
    },
  }));
  try {
    worker.arm({ accountId: 'mine' });
    await worker.tick();
    const st = worker.status();
    assert.equal(st.strategy?.confirmed?.kind, 'stock');
    assert.equal(st.strategy?.histCheck?.agree, true, JSON.stringify(st.strategy?.histCheck));
    assert.match(st.lastMessage || '', /History check/i);
    assert.match(st.lastMessage || '', /agree/i);
    assert.equal(st.histActive, false);
  } finally {
    worker.halt();
  }
});

test('empty tape replays 5m candles into a sleeve and does not sit dump', async () => {
  process.env.ANGEL_RESEARCH_HIST_DELAY = '0';
  store.save(store.empty(store.todayIst()));
  hist.resetClock();
  const up = [...hourBars(1400, 1430), ...hourBars(1430, 1460), ...hourBars(1460, 1490)];
  worker.setAccountLookup(() => ({ jwtToken: 't', apiKey: 'k' }));
  worker.setClient({
    searchScrip: async (_acc, _ex, name) => [{ tradingsymbol: name, symboltoken: '2885' }],
    getCandleData: async () => up,
  });
  worker.setRunResearch(async () => ({
    paperOnly: true,
    liveTrading: false,
    connected: true,
    needTotp: false,
    fills: [],
    closed: [],
    open: [],
    notes: [],
    summary: { fillCount: 0, closedCount: 0, openCount: 0, wins: 0, losses: 0, winPct: 0, realizedRs: 0, unrealisedRs: 0, netRs: 0 },
    market: { nse: [], bse: [], commodities: [], options: [], straddles: [], strangles: [], indices: [] },
  }));
  try {
    worker.arm({ accountId: 'mine' });
    await worker.tick();
    const st = worker.status();
    assert.equal(st.histActive, true);
    assert.ok(st.tested.length > 0, JSON.stringify(st.tested.slice(0, 3)));
    assert.ok(st.strategy?.confirmed || (st.strategy?.ruledOut || []).length, JSON.stringify(st.strategy));
    assert.match(st.lastMessage || '', /5-minute candles/i);
    assert.equal((st.paper.positions || []).length, 0);
  } finally {
    worker.halt();
  }
});
