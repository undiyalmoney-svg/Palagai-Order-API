'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { NIFTY_50_STOCKS, NIFTY_50_TOKENS, universe } = require('./universe');
const { rowFromQuote, splitSides, matchQuote, pickStocks, continuationOf, summarizeStocks, num } = require('./gap');
const { fromMaster, rowsFromQuotes, scanGaps, resetMasterCache, withTokens, fillMissingTokens } = require('./scan');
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

test('comma-formatted and nested OHLC quotes still count as a gap', () => {
  const comma = rowFromQuote(
    { id: 'RELIANCE', symbol: 'RELIANCE', label: 'RELIANCE', kind: 'stock', exchange: 'NSE' },
    { open: '1,400.00', close: '1,370.00', ltp: '1,405.50' },
  );
  assert.equal(comma.side, 'up');
  assert.equal(comma.open, 1400);
  const nested = rowFromQuote(
    { id: 'TCS', symbol: 'TCS', label: 'TCS', kind: 'stock', exchange: 'NSE' },
    { ohlc: { open: 3000, close: 3120 }, lastPrice: 3010 },
  );
  assert.equal(nested.side, 'down');
  assert.equal(nested.last, 3010);
  assert.equal(num('1,370.00'), 1370);
});

test('empty tables: waiting vs faded vs quiet', () => {
  const waiting = [
    rowFromQuote({ id: 'INFY', symbol: 'INFY', label: 'INFY', kind: 'stock' }, { open: 0, close: 1500, ltp: 1540 }),
  ];
  assert.equal(summarizeStocks(waiting, { connected: true }).kind, 'waiting');
  const faded = [
    rowFromQuote({ id: 'TCS', symbol: 'TCS', label: 'TCS', kind: 'stock' }, { open: 3000, close: 3120, ltp: 3010 }),
  ];
  const fadedSum = summarizeStocks(faded, { connected: true });
  assert.equal(fadedSum.kind, 'faded');
  assert.equal(fadedSum.gappedDown, 1);
  assert.equal(fadedSum.holdingDown, 0);
  const quiet = [
    rowFromQuote({ id: 'SBIN', symbol: 'SBIN', label: 'SBIN', kind: 'stock' }, { open: 800, close: 800, ltp: 801 }),
  ];
  assert.equal(summarizeStocks(quiet, { connected: true }).kind, 'quiet');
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
  assert.equal(view.stocks.up[0].state, 'extending');
  assert.equal(view.stocks.down[0].state, 'fading');
  assert.deepEqual(view.picks.up.map((r) => r.id), ['RELIANCE']);
  assert.deepEqual(view.picks.down.map((r) => r.id), []);
  assert.equal(view.indices.up[0].gapPts, 120);
  assert.equal(view.summary.kind, 'picks');
  assert.equal(view.summary.gappedUp, 1);
  assert.equal(view.summary.gappedDown, 1);
  assert.equal(view.summary.holdingUp, 1);
  assert.equal(view.summary.holdingDown, 0);
});

test('rowsFromQuotes never treat last vs close as the gap', () => {
  const inst = [{ id: 'SBIN', symbol: 'SBIN', label: 'SBIN', kind: 'stock', exchange: 'NSE', token: '3045', aliases: ['SBIN', 'SBIN-EQ'] }];
  const rows = rowsFromQuotes(inst, [{ symbolToken: '3045', open: 800, close: 800, ltp: 820 }]);
  assert.equal(rows[0].side, 'flat');
  assert.equal(rows[0].gapPts, 0);
});

test('last vs open is extending, fading, or filled', () => {
  assert.equal(continuationOf(1119.1, 1106.5, 1128.4, 'up').state, 'extending');
  assert.equal(continuationOf(1105, 1127.8, 1111.3, 'down').state, 'fading');
  assert.equal(continuationOf(922.2, 945, 948, 'down').state, 'filled');
  assert.equal(continuationOf(185.9, 188.67, 185.9, 'down').state, 'extending');
});

test('picks keep isolated names that hold the open and drop the IT pile', () => {
  const rows = [
    rowFromQuote({ id: 'MAXHEALTH', symbol: 'MAXHEALTH', label: 'MAXHEALTH', kind: 'stock' }, { open: 1119.1, close: 1106.5, ltp: 1128.4 }),
    rowFromQuote({ id: 'TECHM', symbol: 'TECHM', label: 'TECHM', kind: 'stock' }, { open: 922.2, close: 945, ltp: 948 }),
    rowFromQuote({ id: 'INFY', symbol: 'INFY', label: 'INFY', kind: 'stock' }, { open: 1105, close: 1127.8, ltp: 1111.3 }),
    rowFromQuote({ id: 'WIPRO', symbol: 'WIPRO', label: 'WIPRO', kind: 'stock' }, { open: 185.9, close: 188.67, ltp: 189.4 }),
    rowFromQuote({ id: 'TCS', symbol: 'TCS', label: 'TCS', kind: 'stock' }, { open: 2525, close: 2562.1, ltp: 2541.1 }),
    rowFromQuote({ id: 'BAJAJ-AUTO', symbol: 'BAJAJ-AUTO', label: 'BAJAJ-AUTO', kind: 'stock' }, { open: 10415, close: 10480, ltp: 10340 }),
    rowFromQuote({ id: 'BAJAJFINSV', symbol: 'BAJAJFINSV', label: 'BAJAJFINSV', kind: 'stock' }, { open: 1865, close: 1872.4, ltp: 1852.3 }),
  ];
  const picks = pickStocks(rows);
  assert.deepEqual(picks.up.map((r) => r.id), ['MAXHEALTH']);
  assert.equal(picks.up[0].optionSide, 'CE');
  assert.deepEqual(picks.down.map((r) => r.id), ['BAJAJ-AUTO']);
  assert.equal(picks.down[0].optionSide, 'PE');
  assert.equal(rows.find((r) => r.id === 'TECHM').state, 'filled');
  assert.equal(rows.find((r) => r.id === 'BAJAJFINSV').state, 'extending');
});

test('one IT name per side when several still extend', () => {
  const rows = [
    rowFromQuote({ id: 'TCS', symbol: 'TCS', label: 'TCS', kind: 'stock' }, { open: 2500, close: 2600, ltp: 2480 }),
    rowFromQuote({ id: 'INFY', symbol: 'INFY', label: 'INFY', kind: 'stock' }, { open: 1100, close: 1200, ltp: 1090 }),
  ];
  const picks = pickStocks(rows);
  assert.equal(picks.down.length, 1);
  assert.equal(picks.down[0].id, 'INFY');
});

test('universe bakes NSE EQ tokens so Gap does not need the public scrip master', () => {
  assert.equal(NIFTY_50_TOKENS.RELIANCE, '2885');
  assert.equal(NIFTY_50_TOKENS.TCS, '11536');
  assert.equal(NIFTY_50_TOKENS.TATAMOTORS, '3456');
  const reliance = universe().find((r) => r.id === 'RELIANCE');
  assert.equal(reliance.token, '2885');
  const motors = universe().find((r) => r.id === 'TATAMOTORS');
  assert.equal(motors.token, '3456');
  assert.ok(motors.aliases.includes('TMPV-EQ'));
  const sensex = universe().find((r) => r.id === 'sensex');
  assert.equal(sensex.token, '99919000');
});

test('withTokens keeps baked tokens when the scrip master is empty', () => {
  const list = universe().filter((r) => r.id === 'RELIANCE' || r.id === 'nifty');
  const rows = withTokens([], list);
  assert.equal(rows.find((r) => r.id === 'RELIANCE').token, '2885');
  assert.equal(rows.find((r) => r.id === 'nifty').token, '99926000');
});

test('scanGaps still quotes when the scrip master download fails', async () => {
  resetMasterCache();
  const view = await scanGaps({
    store: {
      load: () => ({
        accounts: { mine: { id: 'mine', jwtToken: 'jwt', apiKey: 'k' } },
      }),
    },
    client: {
      getQuotes: async (_account, map) => {
        const tokens = Object.values(map || {}).flat().map(String);
        if (!tokens.includes('2885')) return [];
        return [{ symbolToken: '2885', tradingSymbol: 'RELIANCE-EQ', open: 1400, close: 1370, ltp: 1405 }];
      },
    },
    loadMaster: async () => {
      const err = new Error('Request failed with status code 403');
      err.code = 'ERR_BAD_REQUEST';
      throw err;
    },
  });
  assert.equal(view.connected, true);
  assert.equal(view.needTotp, false);
  assert.equal(view.stocks.up[0].id, 'RELIANCE');
});

test('fillMissingTokens uses searchScrip only for names without a token', async () => {
  const filled = await fillMissingTokens(
    { id: 'mine' },
    {
      searchScrip: async (_account, exchange, q) => {
        assert.equal(exchange, 'NSE');
        assert.equal(q, 'FOO');
        return [{ exchange: 'NSE', tradingsymbol: 'FOO-EQ', symboltoken: '9' }];
      },
    },
    [
      { id: 'RELIANCE', symbol: 'RELIANCE', exchange: 'NSE', token: '2885' },
      { id: 'FOO', symbol: 'FOO', exchange: 'NSE', token: '' },
    ],
  );
  assert.equal(filled[0].token, '2885');
  assert.equal(filled[1].token, '9');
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
