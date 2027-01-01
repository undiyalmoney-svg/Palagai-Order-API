'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const express = require('express');
const { attachAngel } = require('./routes');
const { analyze, prettyName, runResearch } = require('./research');

test('research source never places or cancels Angel orders', () => {
  for (const file of [
    './research.js',
    './research-market.js',
    './research-ask.js',
    './research-lab.js',
    './research-worker.js',
    './research-paper-book.js',
    './routes.js',
  ]) {
    const src = fs.readFileSync(require.resolve(file), 'utf8');
    if (file !== './routes.js') {
      assert.doesNotMatch(src, /placeOrder/);
      assert.doesNotMatch(src, /cancelOrder/);
    }
  }
  const researchSrc = fs.readFileSync(require.resolve('./research.js'), 'utf8');
  assert.match(researchSrc, /live trade is not allowed/i);
});

test('prettyName matches Groww-style CE/PE labels', () => {
  assert.equal(prettyName('TATACONSUM29JAN271100PE'), 'TATACONSUM JAN27 1100 PE');
  assert.equal(prettyName('TCS29DEC262460CE'), 'TCS DEC26 2460 CE');
});

test('analyzes TATACONSUM CE/PE book without sending an order', () => {
  const view = analyze({
    trades: [
      { tradingsymbol: 'TATACONSUM29JAN271100PE', transactiontype: 'BUY', fillprice: 40.5, quantity: 550, filltime: '09:20:00' },
      { tradingsymbol: 'TATACONSUM29JAN271100CE', transactiontype: 'BUY', fillprice: 19.3, quantity: 550, filltime: '09:21:00' },
    ],
    positions: [
      { tradingsymbol: 'TATACONSUM29JAN271100PE', netqty: 550, avgnetprice: 40.5, ltp: 40.6, pnl: 55, exchange: 'NFO', symboltoken: '1' },
      { tradingsymbol: 'TATACONSUM29JAN271100CE', netqty: 550, avgnetprice: 19.3, ltp: 18.8, pnl: -275, exchange: 'NFO', symboltoken: '2' },
    ],
    quotes: {},
  });
  assert.equal(view.liveTrading, false);
  assert.equal(view.paperOnly, true);
  assert.equal(view.open.length, 2);
  assert.equal(view.open.find((p) => p.right === 'PE').pnl, 55);
  assert.equal(view.open.find((p) => p.right === 'CE').pnl, -275);
  assert.equal(view.summary.unrealisedRs, -220);
  assert.ok(view.notes.some((n) => /PE is paying while open CE is red/i.test(n)));
  assert.ok(view.notes.every((n) => !/place order|buy now|sell now/i.test(n)));
});

test('pairs a closed round trip for realized P&L', () => {
  const view = analyze({
    trades: [
      { tradingsymbol: 'TCS', transactiontype: 'BUY', fillprice: 3200, quantity: 1, filltime: '10:00:00' },
      { tradingsymbol: 'TCS', transactiontype: 'SELL', fillprice: 3300, quantity: 1, filltime: '11:00:00' },
    ],
    positions: [],
  });
  assert.equal(view.closed.length, 1);
  assert.equal(view.closed[0].pnl, 100);
  assert.equal(view.summary.wins, 1);
  assert.equal(view.summary.realizedRs, 100);
});

test('runResearch reads trade book and never calls placeOrder', async () => {
  let placed = 0;
  const view = await runResearch({
    accountId: 'mine',
    store: {
      load: () => ({ accounts: { mine: { jwtToken: 't', apiKey: 'k' } } }),
    },
    client: {
      getTradeBook: async () => [
        { tradingsymbol: 'TCS29DEC262500CE', transactiontype: 'BUY', fillprice: 4.2, quantity: 1, filltime: '10:00:00' },
      ],
      getPositions: async () => [
        { tradingsymbol: 'TCS29DEC262500CE', netqty: 1, avgnetprice: 4.2, ltp: 4.2, exchange: 'NFO', symboltoken: '9' },
      ],
      getQuotes: async () => [{ exchange: 'NFO', symbolToken: '9', ltp: 4.2 }],
      placeOrder: async () => {
        placed += 1;
        throw new Error('must not place');
      },
    },
    scanMarket: async () => ({
      connected: true,
      indices: [],
      nse: [],
      bse: [],
      commodities: [],
      options: [],
    }),
  });
  assert.equal(placed, 0);
  assert.equal(view.connected, true);
  assert.equal(view.liveTrading, false);
  assert.equal(view.fills[0].name, 'TCS DEC26 2500 CE');
});

test('GET /angel/research is read-only', async () => {
  const app = express();
  const router = express.Router();
  attachAngel(router, {
    runResearch: async () => ({
      paperOnly: true,
      liveTrading: false,
      connected: true,
      needTotp: false,
      message: null,
      disclaimer: 'Research only.',
      fills: [],
      closed: [],
      open: [],
      notes: ['Research only — no live or real-time order will be sent from this bot.'],
      summary: { fillCount: 0, closedCount: 0, openCount: 0, wins: 0, losses: 0, winPct: 0, realizedRs: 0, unrealisedRs: 0, netRs: 0 },
    }),
  });
  app.use(router);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/angel/research`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.liveTrading, false);
    assert.equal(body.paperOnly, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
