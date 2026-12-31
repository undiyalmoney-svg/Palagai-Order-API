'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rankStrategies, atmOptionLegs, frontMonthFut, scoreStraddle, fnoNames } = require('./research-market');

test('ranks Nifty ATM CE continuation from an extending gap and never wants live', () => {
  const ranked = rankStrategies({
    market: {
      indices: [
        {
          id: 'nifty',
          symbol: 'NIFTY',
          label: 'Nifty 50',
          last: 26240,
          prevClose: 26000,
          open: 26180,
          changePct: 0.92,
          gapPct: 0.69,
          vsOpenPct: 0.23,
          state: 'extending',
          side: 'up',
        },
      ],
      nse: [
        { symbol: 'RELIANCE', label: 'RELIANCE', last: 1600, changePct: 1.2, sleeve: 'NSE' },
        { symbol: 'TCS', label: 'TCS', last: 3200, changePct: 0.8, sleeve: 'NSE' },
        { symbol: 'INFY', label: 'INFY', last: 1500, changePct: 0.4, sleeve: 'NSE' },
      ],
      bse: [{ symbol: 'RELIANCE', label: 'RELIANCE', last: 1600, changePct: 1.1, sleeve: 'BSE', state: 'extending', gapPct: 0.6, vsOpenPct: 0.4 }],
      commodities: [
        {
          id: 'CRUDEOILM',
          symbol: 'CRUDEOILM',
          label: 'Crude Mini',
          last: 5400,
          changePct: -0.8,
          state: 'extending',
          vsOpenPct: -0.3,
          gapPct: -0.5,
        },
      ],
      options: [
        {
          id: 'NIFTY',
          under: 'NIFTY',
          strike: 26200,
          lotSize: 65,
          expiry: '2026-01-01',
          ce: { symbol: 'NIFTY01JAN2626200CE', name: 'NIFTY 26200 CE', token: '11', exchange: 'NFO', ltp: 120 },
          pe: { symbol: 'NIFTY01JAN2626200PE', name: 'NIFTY 26200 PE', token: '12', exchange: 'NFO', ltp: 90 },
        },
      ],
    },
    book: { open: [], summary: {} },
  });
  assert.equal(ranked.best.liveTrading, false);
  assert.equal(ranked.best.paperOnly, true);
  assert.match(ranked.best.title, /Nifty 50 ATM CE/i);
  assert.ok(ranked.best.score >= 48);
  assert.ok(ranked.ideas.some((i) => i.sleeve === 'Commodity'));
  assert.ok(ranked.ideas.every((i) => /live trade is not allowed/i.test(i.why.join(' '))));
  assert.ok(ranked.ideas.every((i) => i.liveTrading === false));
});

test('picks nearest live MCX future and ATM option legs from master', () => {
  const master = [
    { token: '1', symbol: 'CRUDEOILM26JANFUT', name: 'CRUDEOILM', exch_seg: 'MCX', instrumenttype: 'FUTCOM', expiry: '20JAN2026', lotsize: 10 },
    { token: '2', symbol: 'CRUDEOILM26FEBFUT', name: 'CRUDEOILM', exch_seg: 'MCX', instrumenttype: 'FUTCOM', expiry: '17FEB2026', lotsize: 10 },
    { token: '3', symbol: 'NIFTY01JAN2626200CE', name: 'NIFTY', exch_seg: 'NFO', instrumenttype: 'OPTIDX', expiry: '01JAN2026', strike: 2620000, lotsize: 65 },
    { token: '4', symbol: 'NIFTY01JAN2626200PE', name: 'NIFTY', exch_seg: 'NFO', instrumenttype: 'OPTIDX', expiry: '01JAN2026', strike: 2620000, lotsize: 65 },
    { token: '5', symbol: 'NIFTY01JAN2626300CE', name: 'NIFTY', exch_seg: 'NFO', instrumenttype: 'OPTIDX', expiry: '01JAN2026', strike: 2630000, lotsize: 65 },
    { token: '6', symbol: 'NIFTY01JAN2626300PE', name: 'NIFTY', exch_seg: 'NFO', instrumenttype: 'OPTIDX', expiry: '01JAN2026', strike: 2630000, lotsize: 65 },
  ];
  const fut = frontMonthFut(master, ['CRUDEOILM'], '2026-01-05');
  assert.equal(fut.token, '1');
  const atm = atmOptionLegs(master, 'NIFTY', 26240, '2026-01-01');
  assert.equal(atm.strike, 26200);
  assert.equal(atm.ce.token, '3');
  assert.equal(atm.pe.token, '4');
});

test('scores a balanced stock ATM as a long straddle and skips one-sided CE', () => {
  const long = scoreStraddle({ ceLtp: 42, peLtp: 40, spot: 1600, movePct: 2.1 });
  assert.equal(long.kind, 'long');
  assert.ok(long.ratio >= 0.9);
  assert.ok(long.score >= 60);
  const quiet = scoreStraddle({ ceLtp: 28, peLtp: 30, spot: 900, movePct: 0.2 });
  assert.equal(quiet.kind, 'short');
  assert.equal(scoreStraddle({ ceLtp: 80, peLtp: 8, spot: 1600, movePct: 3 }), null);
});

test('ranks F&O stock straddles without live trading', () => {
  const ranked = rankStrategies({
    market: {
      indices: [],
      nse: [{ symbol: 'RELIANCE', label: 'RELIANCE', last: 1600, changePct: 2.2, sleeve: 'NSE' }],
      bse: [],
      commodities: [],
      options: [],
      straddles: [
        {
          under: 'RELIANCE',
          label: 'RELIANCE',
          strike: 1600,
          expiry: '2026-01-02',
          lotSize: 250,
          spot: 1600,
          ce: { symbol: 'RELIANCE02JAN261600CE', ltp: 42, token: '21', exchange: 'NFO' },
          pe: { symbol: 'RELIANCE02JAN261600PE', ltp: 40, token: '22', exchange: 'NFO' },
          combined: 82,
          costPct: 5.13,
          ratio: 0.95,
          movePct: 2.2,
          kind: 'long',
          score: 78,
        },
      ],
    },
    book: { open: [], summary: {} },
  });
  const hit = ranked.ideas.find((i) => i.sleeve === 'Straddle');
  assert.ok(hit);
  assert.equal(hit.liveTrading, false);
  assert.equal(hit.right, 'STRADDLE');
  assert.match(hit.title, /RELIANCE ATM long straddle/i);
  assert.match(hit.action, /buy CE and PE/i);
  assert.ok(ranked.best.score >= 48);
  assert.equal(ranked.best.liveTrading, false);
});

test('fnoNames only lists OPTSTK names', () => {
  const names = fnoNames([
    { name: 'RELIANCE', exch_seg: 'NFO', instrumenttype: 'OPTSTK' },
    { name: 'NIFTY', exch_seg: 'NFO', instrumenttype: 'OPTIDX' },
    { name: 'TCS', exch_seg: 'NSE', instrumenttype: 'EQ' },
  ]);
  assert.equal(names.has('RELIANCE'), true);
  assert.equal(names.has('NIFTY'), false);
  assert.equal(names.has('TCS'), false);
});
