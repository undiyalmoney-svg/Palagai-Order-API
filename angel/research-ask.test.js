'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { attachAngel } = require('./routes');
const { runAsk, wantsLiveTrade, parsePaperIntent } = require('./research-ask');

test('strictly refuses live trade language', () => {
  assert.equal(wantsLiveTrade('buy nifty ce live'), true);
  assert.equal(wantsLiveTrade('place a live order'), true);
  assert.equal(wantsLiveTrade('place order for reliance'), true);
  assert.equal(wantsLiveTrade('real-time trade nifty'), true);
  assert.equal(wantsLiveTrade('paper buy 1 lot nifty ce'), false);
  assert.equal(wantsLiveTrade('how is my live book'), false);
  assert.equal(wantsLiveTrade('analyze my positions'), false);
});

test('runAsk refuses a live order and never returns a paperIntent', async () => {
  const out = await runAsk({
    question: 'Place a live Nifty CE order now',
    snapshot: { best: { title: 'Nifty ATM CE', score: 80, why: [], action: 'x' } },
  });
  assert.equal(out.liveTrading, false);
  assert.equal(out.refusedLive, true);
  assert.equal(out.paperIntent, null);
  assert.match(out.answer, /live trade is not allowed/i);
});

test('runAsk paper-buys ATM CE from the chain without placing a live order', async () => {
  let placed = 0;
  const out = await runAsk({
    question: 'paper buy 1 lot nifty ce',
    snapshot: { best: { title: 'Nifty ATM CE', score: 80, why: ['x'], action: 'paper', right: 'CE' } },
    client: {
      placeOrder: async () => {
        placed += 1;
        throw new Error('must not place');
      },
    },
    optionChain: async () => ({
      atm: 26200,
      lotSize: 65,
      expiry: '2026-01-01',
      rows: [
        {
          strike: 26200,
          ce: { symbol: 'NIFTY01JAN2626200CE', token: '11', exchange: 'NFO', ltp: 118.5 },
          pe: { symbol: 'NIFTY01JAN2626200PE', token: '12', exchange: 'NFO', ltp: 90 },
        },
      ],
    }),
  });
  assert.equal(placed, 0);
  assert.equal(out.refusedLive, false);
  assert.equal(out.liveTrading, false);
  assert.equal(out.paperIntent.action, 'buy');
  assert.equal(out.paperIntent.kind, 'option');
  assert.equal(out.paperIntent.symbol, 'NIFTY01JAN2626200CE');
  assert.equal(out.paperIntent.qty, 65);
  assert.equal(out.paperIntent.px, 118.5);
  assert.match(out.answer, /paper/i);
  assert.match(out.answer, /live trade is not allowed/i);
});

test('runAsk names F&O stocks suitable for a straddle', async () => {
  const out = await runAsk({
    question: 'which stock is suitable for straddle',
    snapshot: {
      best: { title: 'RELIANCE ATM long straddle', score: 78, why: ['Live trade is not allowed.'], action: 'Paper-test' },
      market: {
        straddles: [
          {
            under: 'RELIANCE',
            label: 'RELIANCE',
            strike: 1600,
            kind: 'long',
            score: 78,
            costPct: 5.1,
            movePct: 2.2,
            ce: { ltp: 42 },
            pe: { ltp: 40 },
          },
        ],
      },
    },
  });
  assert.equal(out.liveTrading, false);
  assert.equal(out.refusedLive, false);
  assert.match(out.answer, /Best stock for a straddle: RELIANCE/i);
  assert.match(out.answer, /Buy the 1600 call/i);
  assert.match(out.answer, /1600 put/i);
  assert.doesNotMatch(out.answer, /Highest-scoring tape/i);
  assert.match(out.answer, /live trade is not allowed/i);
  assert.equal((out.answer.match(/live trade is not allowed/gi) || []).length, 1);
});

test('empty straddle answer does not repeat live-trade ban', async () => {
  const out = await runAsk({
    question: 'Suggest straddle stocks',
    snapshot: { market: { straddles: [] }, best: { id: 'stand-down', title: 'Stand down' } },
  });
  assert.match(out.answer, /None have both quotes yet/i);
  assert.equal((out.answer.match(/live trade is not allowed/gi) || []).length, 1);
});

test('runAsk ranks 1h ideas after charges and does not promise live profit', async () => {
  const out = await runAsk({
    question: 'which straddle will profit in the next hour',
    snapshot: {
      lab: {
        ranked: [
          {
            id: 'reliance-straddle',
            title: 'RELIANCE straddle',
            long: true,
            chargesEat: false,
            expectedNetRs: 1800,
            chargesRs: 190,
          },
          { id: 'tcs-strangle', title: 'TCS strangle', long: true, chargesEat: true, expectedNetRs: -80, chargesRs: 150 },
        ],
        marketMove: { text: 'Next hour looks up (1.4% recent range).' },
        closedTrades: 4,
        profitableTrades: 2,
      },
      market: { straddles: [] },
    },
  });
  assert.match(out.answer, /RELIANCE straddle/i);
  assert.match(out.answer, /after charges/i);
  assert.match(out.answer, /charges eat/i);
  assert.match(out.answer, /2 of 4/i);
  assert.match(out.answer, /not a guaranteed live profit/i);
});

test('confirmed paper sleeve is the strategy, not a charges-eat pick', async () => {
  const out = await runAsk({
    question: 'what is your strategy',
    snapshot: {
      strategy: {
        id: 'confirmed-stock',
        rule: 'Confirmed on paper: NSE stock longs (RELIANCE) paid ₹420 after brokerage (1 of 1 tests). Keep testing this sleeve. Not a guaranteed live profit.',
        confirmed: { kind: 'stock', label: 'NSE stock longs', netRs: 420, wins: 1, trades: 1, bestName: 'RELIANCE' },
      },
      lab: {
        ranked: [{ title: 'RELIANCE straddle', long: true, chargesEat: true, expectedNetRs: -90 }],
        pass: [],
        marketMove: { side: 'chop', text: 'Next hour looks choppy.' },
      },
      market: { straddles: [] },
    },
  });
  assert.match(out.answer, /Confirmed on paper/i);
  assert.match(out.answer, /RELIANCE/);
  assert.doesNotMatch(out.answer, /Best 1h paper idea/i);
});

test('runAsk names paper-test margin and profit', async () => {
  const paper = {
    cashRs: 80000,
    marginRs: 20500,
    profitRs: 250,
    unrealisedRs: 250,
    realizedRs: 0,
    positions: [{ symbol: 'RELIANCE', qty: 1, avg: 1600 }],
    tests: [{ kind: 'straddle', title: 'RELIANCE 1600 straddle', marginRs: 20500, pnlRs: 250 }],
    fills: [],
  };
  const found = await runAsk({
    question: 'What did you find?',
    snapshot: {
      best: { title: 'RELIANCE ATM long straddle', instrument: 'RELIANCE 1600 CE+PE', id: 'reliance-straddle' },
      market: { straddles: [{ under: 'RELIANCE', label: 'RELIANCE', strike: 1600, kind: 'long' }] },
    },
    paper,
  });
  assert.match(found.answer, /Paper tests: margin ₹20,500/i);
  assert.match(found.answer, /profit ₹250/i);

  const book = await runAsk({
    question: 'Paper tests profit?',
    snapshot: { best: { title: 'x', id: 'stand-down' } },
    paper,
  });
  assert.match(book.answer, /margin used ₹20,500/i);
  assert.match(book.answer, /RELIANCE 1600 straddle/i);
  assert.match(book.answer, /P&L ₹250/i);
  assert.match(book.answer, /live trade is not allowed/i);
});

test('runAsk answers what it found in plain words', async () => {
  const out = await runAsk({
    question: 'What did you find?',
    snapshot: {
      best: { title: 'Nifty 50 ATM CE continuation', instrument: 'NIFTY 26200 CE', score: 82, id: 'nifty-atm-CE' },
      market: {
        indices: [{ symbol: 'NIFTY', label: 'Nifty 50', last: 26240, changePct: 0.92 }],
        straddles: [{ under: 'RELIANCE', label: 'RELIANCE', strike: 1600, kind: 'long' }],
      },
    },
  });
  assert.equal(out.liveTrading, false);
  assert.match(out.answer, /I am reading live Angel data/i);
  assert.match(out.answer, /What I found/i);
  assert.match(out.answer, /Best straddle: RELIANCE/i);
  assert.match(out.answer, /live trade is not allowed/i);
});

test('parsePaperIntent reads results, reset, and close', () => {
  assert.equal(parsePaperIntent('paper results').action, 'results');
  assert.equal(parsePaperIntent('reset paper').action, 'reset');
  assert.equal(parsePaperIntent('paper close TATACONSUM29JAN271100CE').query, 'TATACONSUM29JAN271100CE');
  assert.equal(parsePaperIntent('paper the best setup').action, 'buy-best');
});

test('POST /angel/research/ask is paper-only and refuses live', async () => {
  const app = express();
  app.use(express.json());
  const router = express.Router();
  attachAngel(router, {
    runAsk: async ({ question }) =>
      /live/i.test(question)
        ? {
            liveTrading: false,
            paperOnly: true,
            refusedLive: true,
            paperIntent: null,
            answer: 'Live trade is not allowed.',
          }
        : {
            liveTrading: false,
            paperOnly: true,
            refusedLive: false,
            paperIntent: { action: 'buy', symbol: 'RELIANCE', qty: 1, px: 1400, kind: 'stock' },
            answer: 'Paper buy RELIANCE. Live trade is not allowed.',
          },
  });
  app.use(router);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const live = await fetch(`http://127.0.0.1:${port}/angel/research/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'buy it live' }),
    });
    const liveBody = await live.json();
    assert.equal(live.status, 200);
    assert.equal(liveBody.liveTrading, false);
    assert.equal(liveBody.refusedLive, true);
    assert.equal(liveBody.paperIntent, null);

    const paper = await fetch(`http://127.0.0.1:${port}/angel/research/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'paper buy reliance' }),
    });
    const paperBody = await paper.json();
    assert.equal(paperBody.liveTrading, false);
    assert.equal(paperBody.paperOnly, true);
    assert.equal(paperBody.paperIntent.action, 'buy');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
