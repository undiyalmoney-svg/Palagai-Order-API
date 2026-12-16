'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { NIFTY_50_STOCKS, universe } = require('./universe');
const { rowFromQuote, splitSides, matchQuote } = require('./gap');
const { fromMaster, rowsFromQuotes, scanGaps, resetMasterCache } = require('./scan');
const { attachAngel } = require('../angel/routes');

test('Nifty 50 universe is 50 cash names plus three indices', () => {
  assert.equal(NIFTY_50_STOCKS.length, 50);
  const all = universe();
  assert.equal(all.filter((r) => r.kind === 'index').map((r) => r.id).join(','), 'nifty,banknifty,sensex');
  assert.equal(all.filter((r) => r.kind === 'stock').length, 50);
  assert.ok(NIFTY_50_STOCKS.includes('RELIANCE'));
  assert.ok(NIFTY_50_STOCKS.includes('HDFCBANK'));
});

test('gap up is open above previous close, not last vs close', () => {
  const row = rowFromQuote(
    { id: 'RELIANCE', symbol: 'RELIANCE', label: 'RELIANCE', kind: 'stock', exchange: 'NSE' },
    { open: 1400, close: 1370, ltp: 1365 },
  );
  assert.equal(row.side, 'up');
  assert.equal(row.gapPts, 30);
  assert.equal(row.gapPct, 2.19);
  assert.equal(row.filled, true);
});

test('gap down is open below previous close', () => {
  const row = rowFromQuote(
    { id: 'TCS', symbol: 'TCS', label: 'TCS', kind: 'stock', exchange: 'NSE' },
    { open: 3000, close: 3120, ltp: 3010 },
  );
  assert.equal(row.side, 'down');
  assert.equal(row.gapPts, -120);
  assert.equal(row.filled, false);
});

test('missing open is wait, not a last-price change', () => {
  const row = rowFromQuote(
    { id: 'INFY', symbol: 'INFY', label: 'INFY', kind: 'stock', exchange: 'NSE' },
    { open: 0, close: 1500, ltp: 1540 },
  );
  assert.equal(row.side, 'wait');
  assert.equal(row.gapPts, null);
});

test('splitSides ranks gap up high-to-low and gap down low-to-high', () => {
  const rows = [
    rowFromQuote({ id: 'A', symbol: 'A', label: 'A', kind: 'stock' }, { open: 110, close: 100, ltp: 111 }),
    rowFromQuote({ id: 'B', symbol: 'B', label: 'B', kind: 'stock' }, { open: 90, close: 100, ltp: 91 }),
    rowFromQuote({ id: 'C', symbol: 'C', label: 'C', kind: 'stock' }, { open: 105, close: 100, ltp: 106 }),
  ];
  const { up, down } = splitSides(rows);
  assert.deepEqual(up.map((r) => r.id), ['A', 'C']);
  assert.deepEqual(down.map((r) => r.id), ['B']);
});

test('scrip master maps Nifty 50, Bank Nifty, Sensex and EQ tokens', () => {
  const master = [
    { token: '99926000', symbol: 'Nifty 50', name: 'Nifty 50', exch_seg: 'NSE', instrumenttype: 'AMXIDX' },
    { token: '99926009', symbol: 'Nifty Bank', name: 'Nifty Bank', exch_seg: 'NSE', instrumenttype: 'AMXIDX' },
    { token: '1', symbol: 'SENSEX', name: 'SENSEX', exch_seg: 'BSE', instrumenttype: 'AMXIDX' },
    { token: '2885', symbol: 'RELIANCE-EQ', name: 'RELIANCE', exch_seg: 'NSE', instrumenttype: 'EQ' },
  ];
  assert.equal(fromMaster(master, { kind: 'index', id: 'nifty', exchange: 'NSE', symbol: 'Nifty 50', aliases: ['Nifty 50', 'NIFTY 50'] }).token, '99926000');
  assert.equal(fromMaster(master, { kind: 'index', id: 'banknifty', exchange: 'NSE', symbol: 'Nifty Bank', aliases: ['Nifty Bank'] }).token, '99926009');
  assert.equal(fromMaster(master, { kind: 'index', id: 'sensex', exchange: 'BSE', symbol: 'SENSEX', aliases: ['SENSEX'] }).token, '1');
  assert.equal(fromMaster(master, { kind: 'stock', symbol: 'RELIANCE' }).token, '2885');
});

test('matchQuote uses Angel token or trading symbol', () => {
  const inst = { token: '2885', symbol: 'RELIANCE', aliases: ['RELIANCE', 'RELIANCE-EQ'] };
  assert.equal(matchQuote(inst, { symbolToken: '2885', tradingSymbol: 'FOO' }), true);
  assert.equal(matchQuote(inst, { symbolToken: '9', tradingSymbol: 'RELIANCE-EQ' }), true);
  assert.equal(matchQuote(inst, { symbolToken: '9', tradingSymbol: 'TCS-EQ' }), false);
});

test('scanGaps asks for TOTP when Angel is not connected', async () => {
  resetMasterCache();
  const view = await scanGaps({
    store: { load: () => ({ accounts: { mine: { id: 'mine' } } }) },
    client: { getQuotes: async () => [] },
    loadMaster: async () => [],
  });
  assert.equal(view.connected, false);
  assert.equal(view.needTotp, true);
  assert.equal(view.stocks.up.length, 0);
});

test('scanGaps splits index and stock gap up / gap down from FULL quotes', async () => {
  resetMasterCache();
  const master = [
    { token: '99926000', symbol: 'Nifty 50', name: 'Nifty 50', exch_seg: 'NSE', instrumenttype: 'AMXIDX' },
    { token: '99926009', symbol: 'Nifty Bank', name: 'Nifty Bank', exch_seg: 'NSE', instrumenttype: 'AMXIDX' },
    { token: '1', symbol: 'SENSEX', name: 'SENSEX', exch_seg: 'BSE', instrumenttype: 'AMXIDX' },
    { token: '2885', symbol: 'RELIANCE-EQ', name: 'RELIANCE', exch_seg: 'NSE', instrumenttype: 'EQ' },
    { token: '11536', symbol: 'TCS-EQ', name: 'TCS', exch_seg: 'NSE', instrumenttype: 'EQ' },
  ];
  const quotes = [
    { symbolToken: '99926000', tradingSymbol: 'Nifty 50', open: 26120, close: 26000, ltp: 26150 },
    { symbolToken: '99926009', tradingSymbol: 'Nifty Bank', open: 58900, close: 59200, ltp: 58850 },
    { symbolToken: '1', tradingSymbol: 'SENSEX', open: 85200, close: 85000, ltp: 85100 },
    { symbolToken: '2885', tradingSymbol: 'RELIANCE-EQ', open: 1400, close: 1370, ltp: 1405 },
    { symbolToken: '11536', tradingSymbol: 'TCS-EQ', open: 3000, close: 3120, ltp: 3010 },
  ];
  const view = await scanGaps({
    store: {
      load: () => ({
        accounts: { mine: { id: 'mine', jwtToken: 'jwt', apiKey: 'k' } },
      }),
    },
    client: {
      getQuotes: async () => quotes,
    },
    loadMaster: async () => master,
  });
  assert.equal(view.connected, true);
  assert.equal(view.indices.up[0].id, 'nifty');
  assert.ok(view.indices.up.some((r) => r.id === 'sensex'));
  assert.equal(view.indices.down[0].id, 'banknifty');
  assert.equal(view.stocks.up[0].id, 'RELIANCE');
  assert.equal(view.stocks.down[0].id, 'TCS');
  assert.equal(view.indices.up[0].gapPts, 120);
});

test('rowsFromQuotes never treat last vs close as the gap', () => {
  const inst = [{ id: 'SBIN', symbol: 'SBIN', label: 'SBIN', kind: 'stock', exchange: 'NSE', token: '3045', aliases: ['SBIN', 'SBIN-EQ'] }];
  const rows = rowsFromQuotes(inst, [{ symbolToken: '3045', open: 800, close: 800, ltp: 820 }]);
  assert.equal(rows[0].side, 'flat');
  assert.equal(rows[0].gapPts, 0);
});

test('GET /angel/gaps returns the scan payload', async () => {
  const app = express();
  const router = express.Router();
  attachAngel(router, {
    scanGaps: async () => ({
      connected: false,
      needTotp: true,
      message: 'Connect Angel One first.',
      indices: { up: [], down: [], rest: [] },
      stocks: { up: [], down: [], rest: [] },
    }),
  });
  app.use(router);
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}/angel/gaps`);
  const body = await res.json();
  await new Promise((r) => server.close(r));
  assert.equal(body.status, 'ok');
  assert.equal(body.needTotp, true);
  assert.ok(body.indices);
  assert.ok(body.stocks);
});
