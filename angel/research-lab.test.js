'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rankLab, paperIntentFromIdea, paperIntentFromTape, hourStats } = require('./research-lab');

function pack(over = {}) {
  return {
    under: 'RELIANCE',
    label: 'RELIANCE',
    strike: 1600,
    ceStrike: 1620,
    peStrike: 1580,
    expiry: '2026-01-02',
    lotSize: 250,
    spot: 1600,
    kind: 'long',
    score: 78,
    combined: 82,
    ce: { symbol: 'RELIANCE02JAN261600CE', ltp: 42, token: '21', exchange: 'NFO' },
    pe: { symbol: 'RELIANCE02JAN261600PE', ltp: 40, token: '22', exchange: 'NFO' },
    ...over,
  };
}

test('hourStats reads 5m impulse and range', () => {
  const candles = [];
  for (let i = 0; i < 12; i += 1) {
    candles.push([`t${i}`, 100, 100.4, 99.8, 100.1, 1]);
  }
  candles.push(['impulse', 100.1, 102.2, 100.0, 102.0, 1]);
  const hour = hourStats(candles);
  assert.equal(hour.impulse, true);
  assert.ok(hour.rangePct > 1);
  assert.equal(hour.side, 'up');
});

test('ranks straddle and strangle after charges and skips a quiet premium that charges eat', () => {
  const fat = pack({ combined: 12, ce: { symbol: 'A', ltp: 6, exchange: 'NFO' }, pe: { symbol: 'B', ltp: 6, exchange: 'NFO' } });
  const quiet = pack({
    under: 'TCS',
    label: 'TCS',
    combined: 180,
    lotSize: 175,
    spot: 3200,
    ce: { symbol: 'TCE', ltp: 90, exchange: 'NFO' },
    pe: { symbol: 'TPE', ltp: 90, exchange: 'NFO' },
    movePct: 0.1,
    kind: 'short',
  });
  const ranked = rankLab({
    market: {
      straddles: [fat],
      strangles: [pack({ under: 'INFY', label: 'INFY', combined: 18, ce: { symbol: 'ICE', ltp: 9 }, pe: { symbol: 'IPE', ltp: 9 } })],
      nse: [{ symbol: 'RELIANCE', last: 1600, changePct: 2.2 }],
      indices: [{ symbol: 'NIFTY', label: 'Nifty 50', last: 26240, changePct: 0.9 }],
    },
    candlesByUnder: {
      RELIANCE: Array.from({ length: 12 }, (_, i) => [`t${i}`, 1580, 1620, 1570, 1610, 1]),
    },
  });
  assert.ok(ranked.ranked.some((r) => r.kind === 'straddle'));
  assert.ok(ranked.ranked.some((r) => r.kind === 'strangle'));
  assert.ok(ranked.disclaimer.match(/charges/i));
  assert.ok(ranked.disclaimer.match(/not a guaranteed live profit/i));
  assert.equal(ranked.best.liveTrading, false);
  const dead = rankLab({ market: { straddles: [quiet], strangles: [] } });
  assert.ok(dead.ranked[0].chargesEat);
  assert.equal(paperIntentFromIdea(dead.ranked[0]), null);
});

test('paper intent is a two-leg buy, never a live sell', () => {
  const lab = rankLab({
    market: { straddles: [pack({ combined: 10, ce: { symbol: 'CE1', ltp: 5 }, pe: { symbol: 'PE1', ltp: 5 } })], strangles: [] },
    candlesByUnder: { RELIANCE: Array.from({ length: 12 }, (_, i) => [`t${i}`, 1500, 1700, 1490, 1680, 1]) },
  });
  const hit = lab.pass[0] || lab.ranked.find((r) => !r.chargesEat);
  if (!hit) return;
  const intent = paperIntentFromIdea(hit);
  assert.equal(intent.action, 'straddle');
  assert.equal(intent.legs.length, 2);
  assert.ok(intent.legs.every((l) => l.action === 'buy'));
});

test('paperIntentFromTape papers a stock and a single option, not only a straddle', () => {
  const stock = paperIntentFromTape({
    id: 'RELIANCE-stock-CE',
    title: 'RELIANCE NSE CE continuation',
    sleeve: 'NSE',
    instrument: 'RELIANCE CE',
    symbol: 'RELIANCE',
    ltp: 1600,
    under: 'RELIANCE',
  });
  assert.equal(stock.action, 'buy');
  assert.equal(stock.kind, 'stock');
  assert.equal(stock.symbol, 'RELIANCE');
  assert.ok(stock.qty >= 1);
  const opt = paperIntentFromTape({
    id: 'nifty-atm-CE',
    title: 'Nifty 50 ATM CE continuation',
    sleeve: 'Options',
    instrument: 'NIFTY 26200 CE',
    symbol: 'NIFTY01JAN2626200CE',
    right: 'CE',
    ltp: 118,
    lotSize: 65,
    under: 'NIFTY',
  });
  assert.equal(opt.kind, 'option');
  assert.equal(opt.qty, 65);
  assert.equal(opt.right, 'CE');
  assert.equal(
    paperIntentFromTape({
      id: 'x-straddle',
      title: 'RELIANCE ATM long straddle',
      sleeve: 'Straddle',
      right: 'STRADDLE',
      ltp: 82,
      symbol: 'RCE',
      ce: { symbol: 'RCE', ltp: 42 },
      pe: { symbol: 'RPE', ltp: 40 },
    }),
    null,
  );
  assert.equal(
    paperIntentFromTape({
      id: 'SBILIFE-stock-PE',
      sleeve: 'NSE',
      symbol: 'SBILIFE',
      ltp: 1684,
      right: 'PE',
    }),
    null,
  );
  assert.equal(
    paperIntentFromTape({
      id: 'CRUDEOILM-cmdty-CE',
      sleeve: 'Commodity',
      symbol: 'CRUDEOILM15JAN273250CE',
      right: 'CE',
      ltp: 3964.35,
      strike: 3250,
      lotSize: 10,
    }),
    null,
  );
});
