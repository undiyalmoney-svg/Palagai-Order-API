'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const http = require('node:http');
const { BOOKS, CAPITALS, bookById } = require('./books');
const { STRATEGIES, strategyById } = require('./strategies');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { workingCapital, sizeTrade, simulate, nextPlan, stakeCapital, compoundWalk, maxOptionLots } = require('./simulate');
const { stepEarn } = require('./earn');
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
      stepEarn: () => ({
        liveOrders: false,
        startedRs: 10_000,
        equityRs: 10_000,
        netRs: 0,
        todayRs: 0,
        seeded: true,
        pending: null,
        fills: [],
        lastMessage: 'Palagai book started at ₹10000.',
      }),
    }),
  );
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const { port } = server.address();
  const health = await fetch(`http://127.0.0.1:${port}/eod-desk/health`).then((r) => r.json());
  assert.equal(health.status, 'ok');
  assert.equal(health.liveOrders, false);
  assert.equal(health.earn, true);
  assert.ok(health.strategies.includes('close_mom'));
  const empty = await fetch(`http://127.0.0.1:${port}/eod-desk`).then((r) => r.json());
  assert.equal(empty.ready, false);
  const run = await fetch(`http://127.0.0.1:${port}/eod-desk/run`, { method: 'POST' }).then((r) => r.json());
  assert.equal(run.ready, true);
  assert.equal(run.desk.strategyId, 'close_mom');
  assert.equal(run.earn.startedRs, 10_000);
  const cached = await fetch(`http://127.0.0.1:${port}/eod-desk`).then((r) => r.json());
  assert.equal(cached.desk.strategyId, 'close_mom');
  await new Promise((r) => server.close(r));
  assert.ok(STRATEGIES.length >= 5);
});

test('Crude Mini options never size more than 1 lot', () => {
  const crude = bookById('crudeoilmini');
  const sized = sizeTrade(crude, 10_000, 72);
  assert.equal(sized.qty, 1);
  assert.equal(maxOptionLots(crude), 1);
});

test('index options cap at 5 lots even with a large book', () => {
  const nifty = bookById('nifty');
  const sized = sizeTrade(nifty, 1_000_000, 24_800);
  assert.equal(sized.qty, 5);
});

test('stake uses Angel cash when that is all Palagai has', () => {
  assert.equal(stakeCapital(0, 25_258), 25_258);
  assert.equal(stakeCapital(18_000, 25_258), 18_000);
  assert.equal(stakeCapital(40_000, 25_258), 25_258);
  assert.equal(stakeCapital(0, null), 10_000);
});

test('compoundWalk grows equity on a persistent uptrend', () => {
  const bars = weekdayBars(40, 24_500, 0.008);
  const walked = compoundWalk(bars, strategyById('close_mom'), bookById('nifty'), 10_000);
  assert.ok(walked.trades > 5);
  assert.ok(walked.equity > walked.startCapital);
});

test('stepEarn starts at Angel cash and sizes the next ticket from that book', async () => {
  const file = path.join(os.tmpdir(), `palagai-earn-${Date.now()}.json`);
  process.env.EOD_EARN_FILE = file;
  try {
    fs.rmSync(file, { force: true });
    const niftyBars = weekdayBars(36, 24_600, 0.007);
    const bankBars = weekdayBars(36, 52_000, 0.007);
    const sensexBars = weekdayBars(36, 81_000, 0.007);
    const stockBars = weekdayBars(36, 920, 0.009);
    const tape = {
      nifty: { bars: niftyBars, source: 'test', symbol: '^NSEI' },
      banknifty: { bars: bankBars, source: 'test', symbol: '^NSEBANK' },
      sensex: { bars: sensexBars, source: 'test', symbol: '^BSESN' },
      crudeoilmini: { bars: weekdayBars(36, 70, 0.006), source: 'test', symbol: 'CL=F' },
      stocks: {
        source: 'test',
        names: [{ name: 'RELIANCE', symbol: 'RELIANCE.NS', bars: stockBars, source: 'test' }],
      },
    };
    const report = await findDaily({
      loadBars: async () => tape,
      loadAngel: async () => ({
        accounts: [{ id: 'mine', label: 'My Angel One', connected: true, availableRs: 25_258, netRs: 25_662 }],
        usableCashRs: 25_258,
        note: 'capped',
      }),
    });
    const { tape: _tape, ...clean } = report;
    void _tape;
    const earn = stepEarn(clean, tape, new Date('2026-12-09T12:00:00+05:30'));
    assert.equal(earn.liveOrders, false);
    assert.equal(earn.startedRs, 25_258);
    assert.equal(earn.equityRs, 25_258);
    assert.ok(earn.pending);
    assert.ok(earn.pending.qty >= 1);
    assert.ok(earn.pending.qty <= 5);
    assert.match(earn.lastMessage, /Next session/);
  } finally {
    fs.rmSync(file, { force: true });
    delete process.env.EOD_EARN_FILE;
  }
});

test('stepEarn realizes the pending ticket on the next bar and compounds the book', async () => {
  const file = path.join(os.tmpdir(), `palagai-earn-fill-${Date.now()}.json`);
  process.env.EOD_EARN_FILE = file;
  try {
    const signalDay = '2026-12-08';
    const tradeDay = '2026-12-09';
    const bars = [
      { d: '2026-12-07', o: 24_500, h: 24_700, l: 24_400, c: 24_600 },
      { d: signalDay, o: 24_600, h: 24_900, l: 24_550, c: 24_850 },
    ];
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        liveOrders: false,
        startedRs: 10_000,
        equityRs: 10_000,
        seeded: true,
        pending: {
          signalDay,
          bookId: 'nifty',
          bookName: 'NIFTY 50',
          symbol: '^NSEI',
          strategyId: 'close_mom',
          strategyName: 'Close momentum',
          dir: 1,
          qty: 1,
          instrument: 'BUY CE',
          notional: 6_448,
          workingCapital: 10_000,
        },
        fills: [],
        lastMessage: 'waiting',
      }),
    );
    const later = bars.concat([{ d: tradeDay, o: 24_900, h: 25_200, l: 24_880, c: 25_150 }]);
    const tape = {
      nifty: { bars: later, source: 'test', symbol: '^NSEI' },
      banknifty: { bars: later, source: 'test', symbol: '^NSEBANK' },
      sensex: { bars: later, source: 'test', symbol: '^BSESN' },
      crudeoilmini: { bars: later, source: 'test', symbol: 'CL=F' },
      stocks: { source: 'test', names: [] },
    };
    const earn = stepEarn(
      {
        liveOrders: false,
        angel: { usableCashRs: 10_000 },
        books: [],
      },
      tape,
      new Date('2026-12-09T16:00:00+05:30'),
    );
    assert.equal(earn.pending, null);
    assert.ok(earn.fills.length >= 1);
    assert.equal(earn.fills[0].tradeDay, tradeDay);
    assert.ok(earn.equityRs !== 10_000);
    assert.match(earn.lastMessage, /Filled/);
  } finally {
    fs.rmSync(file, { force: true });
    delete process.env.EOD_EARN_FILE;
  }
});
