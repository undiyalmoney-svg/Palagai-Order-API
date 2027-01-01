'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const tape = require('./research-tape');
const { barsFromAngel } = require('./research-lab');

function bar(o, h, l, c) {
  return [0, o, h, l, c, 1];
}

function chop(n = 12, px = 100) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const o = px + (i % 2 === 0 ? 0.05 : -0.05);
    const c = px + (i % 2 === 0 ? -0.05 : 0.05);
    out.push(bar(o, Math.max(o, c) + 0.08, Math.min(o, c) - 0.08, c));
  }
  return out;
}

test('tape source never places Angel orders', () => {
  const src = fs.readFileSync(require.resolve('./research-tape.js'), 'utf8');
  assert.doesNotMatch(src, /placeOrder/);
  assert.doesNotMatch(src, /cancelOrder/);
});

test('sweep of the prior high then close back inside is a buyer trap → sell', () => {
  const rows = [...chop(12, 100), bar(100.1, 101.4, 99.9, 99.95)];
  const bars = barsFromAngel(rows);
  const ev = tape.tagBar(bars, bars.length - 1);
  assert.ok(ev, 'expected trap');
  assert.equal(ev.type, 'trap-buyers');
  assert.equal(ev.side, 'sell');
});

test('impulse up close near the high is a buyer entry', () => {
  const rows = [...chop(12, 100), bar(100.1, 102.2, 100.05, 102.1)];
  const bars = barsFromAngel(rows);
  const ev = tape.tagBar(bars, bars.length - 1);
  assert.ok(ev, 'expected buyer entry');
  assert.equal(ev.type, 'buyer-entry');
  assert.equal(ev.side, 'buy');
});

test('after a buyer trap, sell with opposite exit is the paying pattern', () => {
  const rows = [
    ...chop(12, 100),
    bar(100.1, 101.5, 99.9, 99.9),
    bar(99.9, 100.0, 98.8, 98.9),
    bar(98.9, 99.0, 97.6, 97.7),
    bar(97.7, 97.8, 96.5, 96.6),
  ];
  const { stats } = tape.replaySymbol('RELIANCE', rows);
  const sells = Object.values(stats).filter((row) => row.kind === 'sell' && row.setup === 'trap-buyers');
  assert.ok(sells.length, JSON.stringify(stats));
  assert.ok(
    sells.some((row) => row.netRs > 0),
    JSON.stringify(sells),
  );
});

test('bestSetup picks the paying high-probability setup, not a one-off', () => {
  const best = tape.bestSetup({
    'RELIANCE-sell-trap-buyers-exit-opposite-1': { trades: 20, wins: 14, netRs: 400, kind: 'sell' },
    'TCS-buy-buyer-entry-exit-3bar-1': { trades: 20, wins: 6, netRs: -80, kind: 'buy' },
    'INFY-sell-trap-buyers-exit-3bar-1': { trades: 3, wins: 3, netRs: 90, kind: 'sell' },
  });
  assert.equal(best.id, 'sell-trap-buyers-exit-opposite');
  assert.equal(best.side, 'sell');
  assert.equal(best.setup, 'trap-buyers');
  assert.match(best.text, /Entry finding/i);
  assert.match(best.text, /Not a guaranteed live profit/i);
  assert.match(best.text, /70%/);
});

test('3-bar exit is 15 minutes after entry, not 20', () => {
  const rows = [
    ...chop(12, 100),
    bar(100.05, 100.12, 98.0, 98.1),
    bar(98.1, 98.2, 97.4, 97.5),
    bar(97.5, 97.6, 96.8, 96.9),
    bar(96.9, 97.0, 96.2, 96.3),
    bar(96.3, 110.0, 96.2, 109.5),
  ];
  const bars = barsFromAngel(rows);
  const i = 12;
  const ev = tape.tagBar(bars, i);
  assert.ok(ev, 'expected a sell signal');
  assert.equal(ev.side, 'sell');
  const fill = tape.takeTrade(bars, i, 'sell', '3bar');
  assert.ok(fill, 'expected a fill');
  assert.equal(fill.bars, 2);
  assert.ok(fill.exit < fill.entry, JSON.stringify(fill));
  const twenty = tape.takeTrade(bars, i, 'sell', '3bar', { maxHold: 3 });
  assert.ok(twenty.exit > twenty.entry, JSON.stringify(twenty));
});

test('opposite exit and 3-bar exit are scored separately because exit matters', () => {
  const rows = [
    ...chop(12, 100),
    bar(100.1, 101.5, 99.9, 99.9),
    bar(99.9, 100.0, 98.8, 98.9),
    bar(98.9, 99.0, 97.6, 97.7),
    bar(97.7, 99.8, 97.5, 99.6),
  ];
  const result = tape.replayAll({ RELIANCE: rows });
  const ids = result.setups.map((s) => s.id);
  assert.ok(ids.includes('sell-trap-buyers-exit-opposite') || ids.includes('sell-trap-buyers-exit-3bar'), JSON.stringify(ids));
  const paid = result.setups.filter((s) => s.setup === 'trap-buyers' && s.side === 'sell' && s.netRs > 0);
  assert.ok(paid.length, JSON.stringify(result.setups));
});
