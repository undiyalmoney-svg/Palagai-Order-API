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

function tapeFill(date, side, setup, exit, net, session) {
  return {
    symbol: 'X',
    side,
    setup,
    exit,
    net,
    win: net > 0,
    date,
    session,
    impulseX: session === 'close' ? 2 : 1.2,
    volX: 1.3,
    bodyPct: 65,
    hour: session === 'open' ? 10 : 14,
    minute: 0,
    weekday: 'Mon',
  };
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

test('loss days of the locked pair are the sample, not the green days', () => {
  const fills = [];
  const green = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24'];
  const red = ['2026-12-28', '2026-12-29', '2026-12-30'];
  for (const d of green) {
    for (let i = 0; i < 6; i++) {
      fills.push(tapeFill(d, 'sell', 'seller-entry', '3bar', 40, 'close'));
      fills.push(tapeFill(d, 'sell', 'seller-entry', '3bar', 10, 'open'));
      fills.push(tapeFill(d, 'buy', 'buyer-entry', '3bar', -20, 'close'));
    }
  }
  for (const d of red) {
    for (let i = 0; i < 6; i++) {
      fills.push(tapeFill(d, 'sell', 'seller-entry', '3bar', -35, 'close'));
      fills.push(tapeFill(d, 'sell', 'seller-entry', '3bar', -20, 'open'));
      fills.push(tapeFill(d, 'buy', 'buyer-entry', '3bar', 45, 'close'));
    }
  }
  const pack = daily.pickMaker(fills);
  const learned = pack.learner || daily.learnFromLossDays(fills, pack);
  assert.ok(learned, JSON.stringify(pack));
  assert.ok(learned.redDays >= 1, JSON.stringify({ locked: pack.locked, learned }));
  assert.match(learned.text, /Loss-day lesson/i);
  assert.match(learned.text, /Not a guaranteed live profit/i);
  assert.ok(learned.lesson, JSON.stringify(learned));
  assert.match(learned.lesson.id, /buy-/);
  assert.ok(learned.lesson.netRs > 0, JSON.stringify(learned.lesson));
});

test('loss calc recomputes 15-minute close vs 20-minute close', () => {
  const candles = {};
  const green = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24'];
  for (const d of green) {
    candles[`N${d}`] = [...chop(d, 9, 15), ...sellerDump(d, 10, 15)];
  }
  const fills = daily.collectAll(candles);
  const pack = daily.pickMaker(fills);
  const calc = daily.auditLossCalc(candles, pack);
  assert.ok(calc, JSON.stringify(calc));
  assert.match(calc.text, /Loss calc/i);
  assert.match(calc.text, /Not a prediction/i);
  assert.match(calc.text, /Not a guaranteed live profit/i);
  assert.ok(Array.isArray(calc.marks));
  assert.ok(calc.marks.some((m) => m.id === 'hold20'));
  assert.ok(calc.marks.some((m) => m.id === 'marked'));
  assert.ok(calc.marks.some((m) => m.id === 'exit-prior'));
});

test('no loss-day lesson when every day of the maker is green', () => {
  const candles = {};
  const dates = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31'];
  for (const d of dates) {
    candles[`N${d}`] = [...chop(d, 9, 15), ...sellerDump(d, 10, 15)];
  }
  const fills = daily.collectAll(candles);
  const pack = daily.pickMaker(fills);
  const learned = pack.learner || daily.learnFromLossDays(fills, pack);
  assert.equal(learned.redDays, 0, JSON.stringify(learned));
  assert.equal(learned.lesson, null);
  assert.match(learned.text, /no red days/i);
});

function trapBuyers(date, h, m, px = 100) {
  return [
    bar(`${date}T${pad(h)}:${pad(m)}:00`, px + 0.1, px + 1.5, px - 0.1, px - 0.1, 2000),
    bar(`${date}T${pad(h)}:${pad(m + 5)}:00`, px - 0.1, px, px - 1.2, px - 1.1, 1500),
    bar(`${date}T${pad(h)}:${pad(m + 10)}:00`, px - 1.1, px - 1.0, px - 2.4, px - 2.3, 1400),
    bar(`${date}T${pad(h)}:${pad(m + 15)}:00`, px - 2.3, px - 2.2, px - 3.5, px - 3.4, 1300),
  ];
}

test('₹10,000 book sells trap-buyers with opposite-open exit one stock at a time', () => {
  const candles = {};
  const dates = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31'];
  for (const d of dates) {
    candles[`N${d}`] = [...chop(d, 9, 15), ...trapBuyers(d, 10, 15)];
  }
  const book = daily.playTenK(candles);
  assert.equal(book.capitalRs, 10_000);
  assert.ok(book.trades >= 1, JSON.stringify(book));
  assert.ok(book.dayRows.length >= 1, JSON.stringify(book.dayRows));
  assert.equal(book.netRs, Math.round((book.endRs - 10_000) * 100) / 100);
  assert.ok(book.chargesRs > 0, JSON.stringify(book));
  assert.ok(Array.isArray(book.dayRows[0].names), JSON.stringify(book.dayRows[0]));
  assert.match(book.text, /₹10,000 book/i);
  assert.match(book.text, /buyers got trapped/i);
  assert.match(book.text, /after MIS equity charges/i);
  assert.match(book.text, /Not a guaranteed live profit/i);
});
