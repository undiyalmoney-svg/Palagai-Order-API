'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.ANGEL_RESEARCH_HIST_DELAY = '0';
const tmp = path.join(os.tmpdir(), `angel-research-hist-${process.pid}.json`);
process.env.ANGEL_RESEARCH_STATE = tmp;
try {
  fs.unlinkSync(tmp);
} catch {
  // first run
}

const hist = require('./research-hist');
const store = require('./research-store');

function hourBars(start, end, n = 12) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const o = start + ((end - start) * i) / n;
    const c = start + ((end - start) * (i + 1)) / n;
    out.push([i, o, Math.max(o, c) + 0.3, Math.min(o, c) - 0.3, c, 10]);
  }
  return out;
}

test('hist source never places Angel orders', () => {
  const src = fs.readFileSync(require.resolve('./research-hist.js'), 'utf8');
  assert.doesNotMatch(src, /placeOrder/);
  assert.doesNotMatch(src, /cancelOrder/);
});

test('up hour then up hour papers a stock long that pays', () => {
  const candles = [...hourBars(100, 102), ...hourBars(102, 104)];
  const { stats, hours } = hist.replaySymbol('RELIANCE', candles);
  assert.equal(hours, 1);
  const stock = Object.values(stats).find((row) => row.kind === 'stock');
  assert.ok(stock, JSON.stringify(stats));
  assert.ok(stock.netRs > 0, JSON.stringify(stock));
  assert.equal(stock.title, 'RELIANCE EQ');
});

test('chop hour skips call+put and stock longs', () => {
  const candles = [...hourBars(100, 100.05), ...hourBars(100.05, 103)];
  const { stats } = hist.replaySymbol('INFY', candles);
  assert.equal(
    Object.values(stats).some((row) => row.kind === 'straddle' || row.kind === 'strangle' || row.kind === 'stock'),
    false,
    JSON.stringify(stats),
  );
});

test('replayAll learns a sleeve from several names', () => {
  const up = [...hourBars(1500, 1530), ...hourBars(1530, 1560), ...hourBars(1560, 1590)];
  const result = hist.replayAll({ RELIANCE: up, TCS: up });
  assert.ok(result.names.includes('RELIANCE'));
  assert.ok(result.strategy?.confirmed?.kind, JSON.stringify(result.strategy));
  assert.match(hist.messageOf(result), /5-minute candles/i);
  assert.match(hist.messageOf(result), /Not a guaranteed live profit/i);
});

test('history check agrees when the identified stock sleeve paid on 5m candles', () => {
  const up = [...hourBars(1500, 1530), ...hourBars(1530, 1560), ...hourBars(1560, 1590)];
  const result = hist.replayAll({ RELIANCE: up, TCS: up });
  const check = hist.checkIdentified({ kind: 'stock', label: 'NSE stock longs' }, result);
  assert.equal(check.agree, true);
  assert.equal(check.kind, 'stock');
  assert.ok(check.netRs > 0, JSON.stringify(check));
  assert.match(check.text, /History check/i);
  assert.match(check.text, /agree/i);
});

test('history check disagrees when the identified stock sleeve lost on 5m candles', () => {
  const down = [...hourBars(1500, 1530), ...hourBars(1530, 1500), ...hourBars(1500, 1470)];
  const result = hist.replayAll({ INFY: down });
  const check = hist.checkIdentified({ kind: 'stock', label: 'NSE stock longs' }, result);
  assert.equal(check.kind, 'stock');
  assert.equal(check.agree, false);
  assert.ok(check.netRs <= 0, JSON.stringify(check));
  assert.match(check.text, /do not agree/i);
});

test('public view overlays hist tests when the tape is empty', () => {
  const state = store.empty();
  state.stats = {
    'NESTLEIND-straddle': { trades: 1, wins: 0, netRs: -11000, kind: 'straddle', title: 'NESTLEIND' },
  };
  state.hist = {
    active: true,
    names: ['RELIANCE'],
    hours: 4,
    at: '2026-12-31T10:00:00.000Z',
    stats: {
      'RELIANCE-h12-stock': { trades: 1, wins: 1, netRs: 180, kind: 'stock', title: 'RELIANCE EQ' },
    },
    strategy: {
      id: 'confirmed-stock',
      rule: 'Confirmed on paper: NSE stock longs (RELIANCE EQ) paid ₹180 after brokerage (1 of 1 tests). Keep testing this sleeve. Not a guaranteed live profit.',
      confirmed: { kind: 'stock', label: 'NSE stock longs', netRs: 180, wins: 1, trades: 1, bestName: 'RELIANCE EQ' },
    },
    message: 'From last sessions of 5-minute candles (1 names, 4 hour windows).',
  };
  const view = store.publicView(state);
  assert.equal(view.histActive, true);
  assert.equal(view.tested[0].title, 'RELIANCE EQ');
  assert.equal(view.tested[0].netRs, 180);
  assert.match(view.strategy.rule, /NSE stock longs/);
  assert.ok(view.plans.some((row) => row.id === 'TCS-stock-hist'));
  assert.equal(view.plans.some((row) => row.id === 'RELIANCE-stock-hist'), false);
});
