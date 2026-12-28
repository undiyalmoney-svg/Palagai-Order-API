'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { attachAngel } = require('./routes');
const { searchMaster, searchPaper, optionChain, parseExpiry, strikeOf, atmWindow } = require('./paper');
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
];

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

test('optionChain pairs Angel CE/PE around spot and fills LTP from quotes', async () => {
  resetMasterCache();
  const view = await optionChain({
    symbol: 'NIFTY',
    store: connectedStore(),
    client: {
      getQuotes: async (_account, map) => {
        const nse = map.NSE || [];
        if (nse.includes('99926000')) return [{ symbolToken: '99926000', ltp: 25310 }];
        return [
          { symbolToken: '5001', ltp: 80 },
          { symbolToken: '5002', ltp: 70 },
          { symbolToken: '5003', ltp: 40 },
        ];
      },
    },
    loadMaster: async () => MASTER,
    now: new Date('2025-12-01T10:00:00+05:30'),
  });
  assert.equal(view.connected, true);
  assert.equal(view.symbol, 'NIFTY');
  assert.equal(view.expiry, '2025-12-30');
  assert.equal(view.spot, 25310);
  assert.equal(view.lotSize, 65);
  const atm = view.rows.find((r) => r.strike === 25300);
  assert.equal(atm.ce.symbol, 'NIFTY30DEC2525300CE');
  assert.equal(atm.ce.ltp, 80);
  assert.equal(atm.pe.ltp, 70);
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
      expiries: ['2025-12-30'],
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
