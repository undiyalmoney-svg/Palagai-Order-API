'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { attachAngel } = require('./routes');
const { searchMaster, searchPaper, optionChain, parseExpiry, strikeOf, atmWindow, periodPack } = require('./paper');
const { resetMasterCache } = require('../gap-scan/scan');

const MASTER = [
  { token: '99926000', symbol: 'Nifty 50', name: 'Nifty 50', exch_seg: 'NSE', instrumenttype: 'AMXIDX' },
  { token: '2885', symbol: 'RELIANCE-EQ', name: 'RELIANCE', exch_seg: 'NSE', instrumenttype: 'EQ', lotsize: '1', strike: '-1.000000' },
  { token: '11536', symbol: 'TCS-EQ', name: 'TCS', exch_seg: 'NSE', instrumenttype: 'EQ', lotsize: '1' },
  {
    token: '5001',
    symbol: 'NIFTY30DEC2525300CE',
    name: 'NIFTY',
    expiry: '30DEC2025',
    strike: '2530000.000000',
    lotsize: '65',
    instrumenttype: 'OPTIDX',
    exch_seg: 'NFO',
  },
  {
    token: '5002',
    symbol: 'NIFTY30DEC2525300PE',
    name: 'NIFTY',
    expiry: '30DEC2025',
    strike: '2530000.000000',
    lotsize: '65',
    instrumenttype: 'OPTIDX',
    exch_seg: 'NFO',
  },
  {
    token: '5003',
    symbol: 'NIFTY30DEC2525400CE',
    name: 'NIFTY',
    expiry: '30DEC2025',
    strike: '2540000.000000',
    lotsize: '65',
    instrumenttype: 'OPTIDX',
    exch_seg: 'NFO',
  },
  {
    token: '6100',
    symbol: 'RELIANCE30DEC251400CE',
    name: 'RELIANCE',
    expiry: '30DEC2025',
    strike: '140000.000000',
    lotsize: '250',
    instrumenttype: 'OPTSTK',
    exch_seg: 'NFO',
  },
  niftyOpt('5101', '02DEC2025', 25200, 'CE'),
  niftyOpt('5102', '02DEC2025', 25200, 'PE'),
  niftyOpt('5103', '02DEC2025', 25300, 'CE'),
  niftyOpt('5104', '02DEC2025', 25300, 'PE'),
  niftyOpt('5105', '02DEC2025', 25400, 'CE'),
  niftyOpt('5201', '09DEC2025', 25300, 'CE'),
  niftyOpt('5202', '09DEC2025', 25300, 'PE'),
  niftyOpt('5301', '27JAN2026', 25300, 'CE'),
  niftyOpt('5302', '27JAN2026', 25300, 'PE'),
];

function niftyOpt(token, expiry, strike, right) {
  const short = expiry.replace(/20(\d{2})$/, '$1');
  return {
    token,
    symbol: `NIFTY${short}${strike}${right}`,
    name: 'NIFTY',
    expiry,
    strike: `${strike * 100}.000000`,
    lotsize: '65',
    instrumenttype: 'OPTIDX',
    exch_seg: 'NFO',
  };
}

function connectedStore() {
  return {
    load: () => ({
      accounts: { mine: { id: 'mine', jwtToken: 'jwt', apiKey: 'k' } },
    }),
  };
}

test('Angel strike is stored times 100 and expiry is 30DEC2025', () => {
  assert.equal(strikeOf({ strike: '2530000.000000' }), 25300);
  assert.equal(parseExpiry('30DEC2025'), '2025-12-30');
  assert.deepEqual(atmWindow([25200, 25300, 25400], 25310, 1), [25200, 25300, 25400]);
});

test('searchMaster finds NSE EQ stocks and NIFTY as an option underlying', () => {
  const stocks = searchMaster(MASTER, 'reli', 'stock', '2025-12-01');
  assert.equal(stocks[0].symbol, 'RELIANCE');
  assert.equal(stocks[0].token, '2885');
  assert.equal(stocks[0].kind, 'stock');
  const opts = searchMaster(MASTER, 'NIFTY', 'option', '2025-12-01');
  assert.equal(opts[0].kind, 'under');
  assert.equal(opts[0].symbol, 'NIFTY');
  const ce = searchMaster(MASTER, 'NIFTY25300CE', 'option', '2025-12-01');
  assert.ok(ce.some((h) => h.symbol === 'NIFTY30DEC2525300CE' && h.right === 'CE' && h.strike === 25300));
});

test('searchPaper fills LTP from Angel quotes when the session is live', async () => {
  resetMasterCache();
  const view = await searchPaper({
    q: 'TCS',
    kind: 'stock',
    store: connectedStore(),
    client: {
      searchScrip: async () => [{ exchange: 'NSE', tradingsymbol: 'TCS-EQ', symboltoken: '11536' }],
      getQuotes: async () => [{ symbolToken: '11536', tradingSymbol: 'TCS-EQ', ltp: 3200 }],
    },
    loadMaster: async () => MASTER,
    now: new Date('2025-12-01T10:00:00+05:30'),
  });
  assert.equal(view.connected, true);
  assert.equal(view.needTotp, false);
  const tcs = view.hits.find((h) => h.symbol === 'TCS');
  assert.equal(tcs.ltp, 3200);
  assert.equal(tcs.token, '11536');
});

test('searchPaper still lists scrips when Angel is disconnected', async () => {
  resetMasterCache();
  const view = await searchPaper({
    q: 'RELIANCE',
    kind: 'stock',
    store: { load: () => ({ accounts: { mine: { id: 'mine' } } }) },
    client: { searchScrip: async () => [], getQuotes: async () => [] },
    loadMaster: async () => MASTER,
    now: new Date('2025-12-01T10:00:00+05:30'),
  });
  assert.equal(view.needTotp, true);
  assert.equal(view.hits[0].symbol, 'RELIANCE');
  assert.equal(view.hits[0].ltp, null);
});

test('periodPack buckets expiries into this week, next week, this month, next month', () => {
  const periods = periodPack(
    ['2025-12-02', '2025-12-09', '2025-12-30', '2026-01-27', '2026-02-24'],
    '2025-12-01',
  );
  assert.deepEqual(
    periods.map((p) => [p.id, p.label, p.expiries]),
    [
      ['thisWeek', 'This week', ['2025-12-02']],
      ['nextWeek', 'Next week', ['2025-12-09']],
      ['thisMonth', 'This month', ['2025-12-30']],
      ['nextMonth', 'Next month', ['2026-01-27']],
    ],
  );
});

test('optionChain lists every strike and week/month expiry buckets', async () => {
  resetMasterCache();
  const client = {
    getQuotes: async (_account, map) => {
      const nse = map.NSE || [];
      if (nse.includes('99926000')) return [{ symbolToken: '99926000', ltp: 25310 }];
      return [
        { symbolToken: '5001', ltp: 80 },
        { symbolToken: '5002', ltp: 70 },
        { symbolToken: '5003', ltp: 40 },
        { symbolToken: '5101', ltp: 90 },
        { symbolToken: '5102', ltp: 60 },
        { symbolToken: '5103', ltp: 75 },
        { symbolToken: '5104', ltp: 55 },
        { symbolToken: '5105', ltp: 35 },
      ];
    },
  };
  const weekly = await optionChain({
    symbol: 'NIFTY',
    store: connectedStore(),
    client,
    loadMaster: async () => MASTER,
    now: new Date('2025-12-01T10:00:00+05:30'),
  });
  assert.equal(weekly.connected, true);
  assert.equal(weekly.symbol, 'NIFTY');
  assert.equal(weekly.expiry, '2025-12-02');
  assert.equal(weekly.spot, 25310);
  assert.equal(weekly.lotSize, 65);
  assert.deepEqual(
    weekly.periods.map((p) => [p.id, p.expiries]),
    [
      ['thisWeek', ['2025-12-02']],
      ['nextWeek', ['2025-12-09']],
      ['thisMonth', ['2025-12-30']],
      ['nextMonth', ['2026-01-27']],
    ],
  );
  assert.deepEqual(
    weekly.rows.map((r) => r.strike),
    [25200, 25300, 25400],
  );
  assert.equal(weekly.rows.find((r) => r.strike === 25300).ce.ltp, 75);

  const monthly = await optionChain({
    symbol: 'NIFTY',
    expiry: '2025-12-30',
    store: connectedStore(),
    client,
    loadMaster: async () => MASTER,
    now: new Date('2025-12-01T10:00:00+05:30'),
  });
  assert.equal(monthly.expiry, '2025-12-30');
  const atm = monthly.rows.find((r) => r.strike === 25300);
  assert.equal(atm.ce.symbol, 'NIFTY30DEC2525300CE');
  assert.equal(atm.ce.ltp, 80);
  assert.equal(atm.pe.ltp, 70);
  assert.ok(monthly.rows.some((r) => r.strike === 25400));
});

test('GET /angel/paper/search and /chain talk to Angel helpers', async () => {
  resetMasterCache();
  const app = express();
  const router = express.Router();
  attachAngel(router, {
    loadMaster: async () => MASTER,
    searchPaper: async () => ({ connected: true, needTotp: false, message: null, hits: [{ symbol: 'RELIANCE', kind: 'stock' }] }),
    optionChain: async () => ({
      connected: true,
      needTotp: false,
      symbol: 'NIFTY',
      expiry: '2025-12-30',
      expiries: ['2025-12-02', '2025-12-09', '2025-12-30', '2026-01-27'],
      periods: [
        { id: 'thisWeek', label: 'This week', expiries: ['2025-12-02'] },
        { id: 'nextWeek', label: 'Next week', expiries: ['2025-12-09'] },
        { id: 'thisMonth', label: 'This month', expiries: ['2025-12-30'] },
        { id: 'nextMonth', label: 'Next month', expiries: ['2026-01-27'] },
      ],
      rows: [],
    }),
    quoteLegs: async () => ({ connected: true, quotes: [{ symbol: 'RELIANCE', ltp: 1400 }] }),
  });
  app.use(express.json());
  app.use(router);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const search = await fetch(`http://127.0.0.1:${port}/angel/paper/search?q=reli&kind=stock`);
    const searchBody = await search.json();
    assert.equal(search.status, 200);
    assert.equal(searchBody.hits[0].symbol, 'RELIANCE');
    const chain = await fetch(`http://127.0.0.1:${port}/angel/paper/chain?symbol=NIFTY`);
    const chainBody = await chain.json();
    assert.equal(chainBody.symbol, 'NIFTY');
    const quotes = await fetch(`http://127.0.0.1:${port}/angel/paper/quotes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ legs: [{ exchange: 'NSE', token: '2885', symbol: 'RELIANCE' }] }),
    });
    const quoteBody = await quotes.json();
    assert.equal(quoteBody.quotes[0].ltp, 1400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
