'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const http = require('node:http');
const { BOOKS, CAPITALS, bookById } = require('./books');
const { STRATEGIES, strategyById } = require('./strategies');
const { workingCapital, sizeTrade, simulate, nextPlan } = require('./simulate');
const { syntheticBars } = require('./bars');
const { findDaily, dualOk, scoreOne } = require('./finder');
const { createEodDeskRouter } = require('./routes');

function weekdayBars(n, startPx, drift) {
  return syntheticBars({ startPx, n, drift, seed: 3, prefix: '2026-09' });
}

test('assumed capitals are 10k and 20k across five books', () => {
  assert.deepEqual(CAPITALS, [10_000, 20_000]);
  assert.deepEqual(
    BOOKS.map((b) => b.id),
    ['nifty', 'banknifty', 'sensex', 'stocks', 'crudeoilmini'],
  );
});

test('Angel cash caps working capital without raising it', () => {
  assert.equal(workingCapital(20_000, 12_000), 12_000);
  assert.equal(workingCapital(10_000, 12_000), 10_000);
  assert.equal(workingCapital(10_000, null), 10_000);
});

test('10k can size NIFTY ATM-ish options and Crude Mini options, not skip both', () => {
  const nifty = bookById('nifty');
  const crude = bookById('crudeoilmini');
  const nSize = sizeTrade(nifty, 10_000, 24_800);
  const cSize = sizeTrade(crude, 10_000, 72);
  assert.ok(nSize.qty >= 1, `nifty qty ${nSize.qty}`);
  assert.ok(cSize.qty >= 1, `crude qty ${cSize.qty}`);
});

test('close momentum is dual-profit on a persistent uptrend at 10k and 20k', () => {
  const bars = weekdayBars(40, 24_500, 0.008);
  const book = bookById('nifty');
  const strategy = strategyById('close_mom');
  const v10 = simulate(bars, strategy, book, 10_000, null);
  const v20 = simulate(bars, strategy, book, 20_000, null);
  assert.ok(v10.trades > 5);
  assert.ok(v10.net > 0);
  assert.ok(v20.net > 0);
  assert.equal(dualOk(v10, v20), true);
  const scored = scoreOne(bars, book, null);
  assert.ok(scored.pick);
  assert.equal(scored.pick.profitableBoth, true);
  assert.equal(scored.rows.find((r) => r.id === 'close_mom').profitableBoth, true);
  const plan = nextPlan(bars, strategy, book, 10_000, null);
  assert.equal(plan.dir, 1);
  assert.equal(plan.instrument, 'BUY CE');
});

test('finder returns a next-day plan only when both capitals profit', async () => {
  const niftyBars = weekdayBars(36, 24_600, 0.007);
  const bankBars = weekdayBars(36, 52_000, 0.007);
  const sensexBars = weekdayBars(36, 81_000, 0.007);
  const stockBars = weekdayBars(36, 920, 0.009);
  const report = await findDaily({
    loadBars: async () => ({
      nifty: { bars: niftyBars, source: 'test', symbol: '^NSEI' },
      banknifty: { bars: bankBars, source: 'test', symbol: '^NSEBANK' },
      sensex: { bars: sensexBars, source: 'test', symbol: '^BSESN' },
      crudeoilmini: { bars: weekdayBars(36, 70, 0.006), source: 'test', symbol: 'CL=F' },
      stocks: {
        source: 'test',
        names: [{ name: 'RELIANCE', symbol: 'RELIANCE.NS', bars: stockBars, source: 'test' }],
      },
    }),
    loadAngel: async () => ({
      accounts: [{ id: 'mine', label: 'My Angel One', connected: true, availableRs: 25_258, netRs: 25_662 }],
      usableCashRs: 25_258,
      note: 'capped',
    }),
  });
  assert.equal(report.liveOrders, false);
  assert.equal(report.angel.usableCashRs, 25_258);
  assert.ok(report.desk.strategyId);
  const nifty = report.books.find((b) => b.id === 'nifty');
  assert.equal(nifty.profitableBoth, true);
  assert.ok(nifty.pick.v10Net > 0);
  assert.ok(nifty.pick.v20Net > 0);
  assert.equal(nifty.next10k.instrument, 'BUY CE');
  const stocks = report.books.find((b) => b.id === 'stocks');
  assert.equal(stocks.symbol, 'RELIANCE');
  assert.equal(stocks.profitableBoth, true);
});

test('stand down when every method loses at 10k or 20k', async () => {
  const chop = [];
  for (let i = 0; i < 30; i++) {
    chop.push({
      d: `2026-10-${String((i % 27) + 1).padStart(2, '0')}`,
      o: 24_800,
      h: 25_050,
      l: 24_550,
      c: 24_800,
    });
  }
  const packed = { bars: chop, source: 'test', symbol: 'x' };
  const report = await findDaily({
    loadBars: async () => ({
      nifty: packed,
      banknifty: packed,
      sensex: packed,
      crudeoilmini: packed,
      stocks: { source: 'test', names: [{ name: 'ITC', symbol: 'ITC.NS', bars: chop, source: 'test' }] },
    }),
    loadAngel: async () => ({ accounts: [], usableCashRs: null, note: 'none' }),
  });
  assert.equal(report.desk.strategyId, null);
  assert.match(report.desk.line, /Stand down/);
});

test('GET /eod-desk/health is public and POST /run needs the finder', async () => {
  const report = { liveOrders: false, desk: { strategyId: 'close_mom', line: 'ok' }, books: [] };
  const app = express();
  app.use(express.json());
  app.use(
    '/eod-desk',
    createEodDeskRouter({
      auth: { requireSiteUser: (_req, _res, next) => next() },
      findDaily: async () => report,
    }),
  );
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const { port } = server.address();
  const health = await fetch(`http://127.0.0.1:${port}/eod-desk/health`).then((r) => r.json());
  assert.equal(health.status, 'ok');
  assert.equal(health.liveOrders, false);
  assert.ok(health.strategies.includes('close_mom'));
  const empty = await fetch(`http://127.0.0.1:${port}/eod-desk`).then((r) => r.json());
  assert.equal(empty.ready, false);
  const run = await fetch(`http://127.0.0.1:${port}/eod-desk/run`, { method: 'POST' }).then((r) => r.json());
  assert.equal(run.ready, true);
  assert.equal(run.desk.strategyId, 'close_mom');
  const cached = await fetch(`http://127.0.0.1:${port}/eod-desk`).then((r) => r.json());
  assert.equal(cached.desk.strategyId, 'close_mom');
  await new Promise((r) => server.close(r));
  assert.ok(STRATEGIES.length >= 5);
});
