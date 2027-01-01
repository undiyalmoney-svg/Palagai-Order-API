'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rankStrategies, atmOptionLegs, strangleOptionLegs, frontMonthFut, scoreStraddle, scoreStrangle, fnoNames, scanMarket } = require('./research-market');
const { resetMasterCache } = require('../gap-scan/scan');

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
  assert.ok(ranked.ideas.some((i) => i.sleeve === 'NSE' && i.symbol === 'RELIANCE' && i.ltp === 1600));
});

test('keeps a quoted stock paperable when index ATM options have no symbol', () => {
  const ranked = rankStrategies({
    market: {
      indices: [
        { id: 'nifty', symbol: 'NIFTY', label: 'Nifty 50', last: 26100, changePct: 0.9, state: 'extending' },
        { id: 'banknifty', symbol: 'BANKNIFTY', label: 'Bank Nifty', last: 59000, changePct: 0.8, state: 'extending' },
        { id: 'sensex', symbol: 'SENSEX', label: 'Sensex', last: 85000, changePct: 0.7, state: 'extending' },
      ],
      nse: [{ symbol: 'RELIANCE', label: 'RELIANCE', last: 1405, changePct: 2.2, sleeve: 'NSE', token: '2885' }],
      bse: [],
      commodities: [{ id: 'CRUDEOILM', symbol: 'CRUDEOILM', label: 'Crude Mini', last: 5400, changePct: -0.8, state: 'extending' }],
      options: [],
      straddles: [],
      strangles: [],
    },
  });
  const stock = ranked.ideas.find((i) => i.symbol === 'RELIANCE');
  assert.ok(stock);
  assert.match(stock.title, /stock/i);
  assert.equal(stock.ltp, 1405);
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

test('builds an OTM strangle one strike off ATM', () => {
  const master = [
    { token: '3', symbol: 'NIFTY01JAN2626200CE', name: 'NIFTY', exch_seg: 'NFO', instrumenttype: 'OPTIDX', expiry: '01JAN2026', strike: 2620000, lotsize: 65 },
    { token: '4', symbol: 'NIFTY01JAN2626200PE', name: 'NIFTY', exch_seg: 'NFO', instrumenttype: 'OPTIDX', expiry: '01JAN2026', strike: 2620000, lotsize: 65 },
    { token: '5', symbol: 'NIFTY01JAN2626300CE', name: 'NIFTY', exch_seg: 'NFO', instrumenttype: 'OPTIDX', expiry: '01JAN2026', strike: 2630000, lotsize: 65 },
    { token: '6', symbol: 'NIFTY01JAN2626100PE', name: 'NIFTY', exch_seg: 'NFO', instrumenttype: 'OPTIDX', expiry: '01JAN2026', strike: 2610000, lotsize: 65 },
  ];
  const wings = strangleOptionLegs(master, 'NIFTY', 26240, '2026-01-01', 1);
  assert.equal(wings.strike, 26200);
  assert.equal(wings.ceStrike, 26300);
  assert.equal(wings.peStrike, 26100);
  assert.equal(wings.ce.token, '5');
  assert.equal(wings.pe.token, '6');
  const long = scoreStrangle({ ceLtp: 18, peLtp: 16, spot: 1600, movePct: 2.4 });
  assert.equal(long.kind, 'long');
  assert.ok(long.combined < 40);
});

test('ranks F&O stock strangles without live trading', () => {
  const ranked = rankStrategies({
    market: {
      indices: [],
      nse: [{ symbol: 'INFY', label: 'INFY', last: 1500, changePct: 2.4, sleeve: 'NSE' }],
      bse: [],
      commodities: [],
      options: [],
      straddles: [],
      strangles: [
        {
          under: 'INFY',
          label: 'INFY',
          strike: 1500,
          ceStrike: 1520,
          peStrike: 1480,
          expiry: '2026-01-02',
          lotSize: 400,
          spot: 1500,
          ce: { symbol: 'INFY02JAN261520CE', ltp: 12, token: '31', exchange: 'NFO' },
          pe: { symbol: 'INFY02JAN261480PE', ltp: 11, token: '32', exchange: 'NFO' },
          combined: 23,
          costPct: 1.53,
          ratio: 0.92,
          movePct: 2.4,
          kind: 'long',
          score: 74,
        },
      ],
    },
    book: { open: [], summary: {} },
  });
  const hit = ranked.ideas.find((i) => i.sleeve === 'Strangle');
  assert.ok(hit);
  assert.equal(hit.liveTrading, false);
  assert.equal(hit.right, 'STRANGLE');
  assert.match(hit.title, /INFY long strangle/i);
  assert.match(hit.action, /OTM CE and PE/i);
});

test('scanMarket still quotes cash and builds F&O from searchScrip when the public master 403s', async () => {
  const cache = path.join(os.tmpdir(), `scrip-master-${process.pid}.json`);
  process.env.ANGEL_SCRIP_MASTER = cache;
  try {
    fs.unlinkSync(cache);
  } catch {
    // first run
  }
  resetMasterCache();
  const view = await scanMarket({
    store: {
      load: () => ({ accounts: { mine: { id: 'mine', jwtToken: 'jwt', apiKey: 'k' } } }),
    },
    client: {
      getQuotes: async (_account, map) => {
        const nse = (map.NSE || []).map(String);
        if (nse.includes('2885')) {
          return [{ symbolToken: '2885', tradingSymbol: 'RELIANCE-EQ', open: 1400, close: 1370, ltp: 1405 }];
        }
        const nfo = (map.NFO || []).map(String);
        return nfo.map((tok) => ({
          symbolToken: tok,
          tradingSymbol: tok === 'ce1' ? 'RELIANCE23FEB271400CE' : 'RELIANCE23FEB271400PE',
          ltp: 40,
        }));
      },
      searchScrip: async (_account, exchange, q) => {
        if (exchange !== 'NFO' || q !== 'RELIANCE') return [];
        return [
          { exchange: 'NFO', tradingsymbol: 'RELIANCE23FEB271400CE', symboltoken: 'ce1' },
          { exchange: 'NFO', tradingsymbol: 'RELIANCE23FEB271400PE', symboltoken: 'pe1' },
        ];
      },
    },
    loadMaster: async () => {
      throw new Error('Request failed with status code 403');
    },
  });
  try {
    assert.equal(view.connected, true);
    assert.ok(view.nse.some((r) => r.symbol === 'RELIANCE' && r.last > 0));
    assert.ok(view.straddles.some((s) => s.under === 'RELIANCE' && s.ce?.ltp > 0 && s.pe?.ltp > 0));
  } finally {
    resetMasterCache();
    try {
      fs.unlinkSync(cache);
    } catch {
      // ignore
    }
    delete process.env.ANGEL_SCRIP_MASTER;
  }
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
