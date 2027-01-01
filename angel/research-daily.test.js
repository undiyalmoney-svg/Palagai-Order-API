'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const daily = require('./research-daily');

function pad(n) {
  return String(n).padStart(2, '0');
}

function bar(iso, o, h, l, c, v = 1000) {
  return [iso, o, h, l, c, v];
}

function chop(date, h0, m0, px = 100) {
  const out = [];
  for (let i = 0; i < 12; i++) {
    const min = m0 + i * 5;
    const h = h0 + Math.floor(min / 60);
    const m = min % 60;
    const o = px + (i % 2 === 0 ? 0.05 : -0.05);
    const c = px + (i % 2 === 0 ? -0.05 : 0.05);
    out.push(
      bar(
        `${date}T${pad(h)}:${pad(m)}:00`,
        o,
        Math.max(o, c) + 0.08,
        Math.min(o, c) - 0.08,
        c,
        800,
      ),
    );
  }
  return out;
}

function sellerDump(date, h, m, px = 100) {
  return [
    bar(`${date}T${pad(h)}:${pad(m)}:00`, px + 0.1, px + 0.2, px - 2.0, px - 1.9, 2000),
    bar(`${date}T${pad(h)}:${pad(m + 5)}:00`, px - 1.9, px - 1.8, px - 3.0, px - 2.9, 1500),
    bar(`${date}T${pad(h)}:${pad(m + 10)}:00`, px - 2.9, px - 2.8, px - 4.0, px - 3.9, 1400),
    bar(`${date}T${pad(h)}:${pad(m + 15)}:00`, px - 3.9, px - 3.8, px - 5.0, px - 4.9, 1300),
  ];
}

test('daily source never places Angel orders', () => {
  const src = fs.readFileSync(require.resolve('./research-daily.js'), 'utf8');
  assert.doesNotMatch(src, /placeOrder/);
});

test('open-session seller-entry with opposite exit is a daily profit maker', () => {
  const candles = {};
  const dates = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31'];
  for (const d of dates) {
    candles[`N${d}`] = [...chop(d, 9, 15), ...sellerDump(d, 10, 15)];
  }
  const fills = daily.collectAll(candles);
  const pack = daily.pickMaker(fills);
  assert.ok(pack.locked, JSON.stringify(pack));
  assert.match(pack.locked.id, /sell-/);
  assert.ok(pack.maker, JSON.stringify(pack.maker));
  assert.ok(pack.maker.days >= 3, JSON.stringify(pack.maker));
  assert.ok(pack.maker.netRs > 0, JSON.stringify(pack.maker));
  assert.ok(pack.maker.greenPct >= 60, JSON.stringify(pack.maker));
  assert.match(pack.maker.text, /Daily profit maker/i);
  assert.match(pack.maker.text, /Not a guaranteed live profit/i);
});

test('IST session tags 9:15 as open', () => {
  const ms = Date.parse('2026-12-30T09:20:00+05:30');
  const p = daily.istParts(ms);
  assert.equal(p.session, 'open');
  assert.equal(p.date, '2026-12-30');
});
