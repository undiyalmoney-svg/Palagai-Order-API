'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const scrip = require('../angel/scrip');
const orders = require('./orders');
const paperStore = require('../paper-live/store');

const tmp = path.join(os.tmpdir(), `angel-live-${process.pid}.json`);
process.env.ANGEL_LIVE_STATE = tmp;
const store = require('./store');
const worker = require('./worker');
const { createAngelLiveRouter } = require('./routes');

test.after(() => {
  try {
    fs.unlinkSync(tmp);
  } catch {
    /* ignore */
  }
  worker.setClient(null);
  worker.setAccountLookup(null);
});

const SCRIPS = [
  { tradingsymbol: 'CRUDEOILM25NOV5300CE', symboltoken: '11', exchange: 'MCX', expiry: '2025-11-18' },
  { tradingsymbol: 'CRUDEOILM26DEC FUT', symboltoken: '99', exchange: 'MCX', expiry: '2026-12-16' },
  { tradingsymbol: 'CRUDEOILM26DEC5300CE', symboltoken: '101', exchange: 'MCX', expiry: '2026-12-16' },
  { tradingsymbol: 'CRUDEOILM26DEC5200PE', symboltoken: '102', exchange: 'MCX', expiry: '2026-12-16' },
  { tradingsymbol: 'CRUDEOILM26DEC5400CE', symboltoken: '103', exchange: 'MCX', expiry: '2026-12-16' },
];

test('picks the live Crude Mini future and a cheap CE/PE', () => {
  const asOf = new Date('2026-12-09T10:16:00+05:30');
  const fut = scrip.pickCrudeFut(SCRIPS, asOf);
  assert.equal(fut.tradingSymbol, 'CRUDEOILM26DEC FUT');
  assert.equal(fut.symboltoken, '99');
  const ce = scrip.pickCheapOption(SCRIPS, 'L', 5200, asOf);
  assert.equal(ce.right, 'CE');
  assert.equal(ce.tradingSymbol, 'CRUDEOILM26DEC5300CE');
  const pe = scrip.pickCheapOption(SCRIPS, 'S', 5300, asOf);
  assert.equal(pe.right, 'PE');
  assert.equal(pe.tradingSymbol, 'CRUDEOILM26DEC5200PE');
});

test('parses Angel One CRUDEOILM18DEC26FUT / 16DEC2610000CE names', () => {
  const asOf = new Date('2026-12-09T17:45:00+05:30');
  const angel = [
    { tradingsymbol: 'CRUDEOILM17DEC27FUT', symboltoken: '1', exchange: 'MCX' },
    { tradingsymbol: 'CRUDEOILM18DEC26FUT', symboltoken: '2', exchange: 'MCX' },
    { tradingsymbol: 'CRUDEOILM16DEC265300CE', symboltoken: '3', exchange: 'MCX' },
    { tradingsymbol: 'CRUDEOILM16DEC265200PE', symboltoken: '4', exchange: 'MCX' },
    { tradingsymbol: 'CRUDEOILM15JAN275400CE', symboltoken: '5', exchange: 'MCX' },
  ];
  const fut = scrip.pickCrudeFut(angel, asOf);
  assert.equal(fut.tradingSymbol, 'CRUDEOILM18DEC26FUT');
  assert.equal(fut.expiry, '2026-12-18');
  const ce = scrip.pickCheapOption(angel, 'L', 5200, asOf);
  assert.equal(ce.tradingSymbol, 'CRUDEOILM16DEC265300CE');
  const pe = scrip.pickCheapOption(angel, 'S', 5300, asOf);
  assert.equal(pe.tradingSymbol, 'CRUDEOILM16DEC265200PE');
});

test('₹13,948 covers 1 lot Crude Mini CE/PE and never the future', () => {
  assert.equal(orders.optionCostRs(150), 1550);
  assert.equal(orders.cashCovers(13_948, 150), true);
  assert.equal(orders.cashCovers(400, 150), false);
  const buy = orders.entryFields({ tradingSymbol: 'CRUDEOILM16DEC265300CE', symboltoken: '3' });
  assert.match(buy.tradingsymbol, /CE$/);
  assert.doesNotMatch(buy.tradingsymbol, /FUT/);
});

test('Angel tickets are 1 lot MCX INTRADAY, never Kite fields', () => {
  const option = { tradingSymbol: 'CRUDEOILM26DEC5300CE', symboltoken: '101' };
  const buy = orders.entryFields(option);
  assert.equal(buy.exchange, 'MCX');
  assert.equal(buy.quantity, '10');
  assert.equal(Number(buy.quantity) % orders.OPTION_LOT, 0);
  assert.equal(buy.transactiontype, 'BUY');
  assert.equal(buy.producttype, 'INTRADAY');
  assert.equal(buy.ordertype, 'MARKET');
  assert.equal(buy.order_type, undefined);
  const sl = orders.slFields(option, 130);
  assert.equal(sl.ordertype, 'STOPLOSS_MARKET');
  assert.equal(sl.variety, 'STOPLOSS');
  assert.equal(sl.quantity, '10');
  assert.equal(sl.triggerprice, '130');
  const exit = orders.exitFields(option, 148.3);
  assert.equal(exit.ordertype, 'LIMIT');
  assert.equal(exit.transactiontype, 'SELL');
  assert.equal(exit.price, '147.3');
  assert.equal(exit.squareoff, '1');
});

test('empty lots is 1; custom lots size BUY, SL and exit the same', () => {
  assert.equal(orders.lotsOf(), 1);
  assert.equal(orders.lotsOf(''), 1);
  assert.equal(orders.lotsOf(null), 1);
  assert.equal(orders.lotsOf(0), 1);
  assert.equal(orders.lotsOf(2), 2);
  const option = { tradingSymbol: 'CRUDEOILM26DEC5300CE', symboltoken: '101' };
  assert.equal(orders.entryFields(option).quantity, '10');
  assert.equal(orders.entryFields(option, 2).quantity, '20');
  assert.equal(orders.slFields(option, 130, 2).quantity, '20');
  assert.equal(orders.exitFields(option, 148.3, 2).quantity, '20');
  assert.equal(orders.optionCostRs(150, 2), 3100);
  assert.equal(orders.cashCovers(2000, 150, 1), true);
  assert.equal(orders.cashCovers(2000, 150, 2), false);
  const view = store.publicView({ ...store.empty('2026-12-11'), lots: 2 });
  assert.equal(view.lots, 2);
  assert.equal(view.buy, '2 lots CE/PE');
  assert.equal(store.publicView(store.empty('2026-12-11')).lots, 1);
});

test('Angel trade book fills the Crude Mini blotter with every CE/PE ticket', () => {
  const rows = [
    { tradingsymbol: 'CRUDEOILM16DEC267100PE', transactiontype: 'BUY', fillprice: 133.95, quantity: 10, orderid: 'b1' },
    { tradingsymbol: 'CRUDEOILM16DEC267100PE', transactiontype: 'SELL', fillprice: 145.35, quantity: 10, orderid: 's1' },
    { tradingsymbol: 'CRUDEOILM16DEC267150PE', transactiontype: 'BUY', fillprice: 133.53, quantity: 20, orderid: 'b2' },
    { tradingsymbol: 'CRUDEOILM16DEC267150PE', transactiontype: 'SELL', fillprice: 146.15, quantity: 20, orderid: 's2' },
    { tradingsymbol: 'CRUDEOILM16DEC267200PE', transactiontype: 'BUY', fillprice: 134.22, quantity: 20, orderid: 'b3' },
    { tradingsymbol: 'CRUDEOILM16DEC267200PE', transactiontype: 'SELL', fillprice: 144.82, quantity: 20, orderid: 's3' },
    { tradingsymbol: 'CRUDEOILM16DEC267250PE', transactiontype: 'BUY', fillprice: 127.7, quantity: 10, orderid: 'b4' },
    { tradingsymbol: 'CRUDEOILM16DEC267250PE', transactiontype: 'SELL', fillprice: 142.5, quantity: 10, orderid: 's4' },
    { tradingsymbol: 'CRUDEOILM16DEC267300PE', transactiontype: 'BUY', fillprice: 124.95, quantity: 10, orderid: 'b5' },
    { tradingsymbol: 'CRUDEOILM16DEC267300PE', transactiontype: 'SELL', fillprice: 140, quantity: 10, orderid: 's5' },
  ];
  const tickets = orders.ticketsFromTrades(rows);
  assert.equal(tickets.length, 5);
  assert.equal(tickets[0].instrument, 'CRUDEOILM16DEC267100PE');
  assert.equal(tickets[0].lots, 1);
  assert.equal(tickets[0].gross, 114);
  assert.equal(tickets[1].lots, 2);
  assert.equal(tickets[1].gross, 252.4);
  assert.equal(tickets[2].gross, 212);
  assert.equal(tickets[3].gross, 148);
  assert.equal(tickets[4].gross, 150.5);
  const gross = tickets.reduce((s, t) => s + t.gross, 0);
  assert.equal(Math.round(gross * 10) / 10, 876.9);
  assert.equal(tickets[0].brokerage, 40);
  assert.equal(tickets[0].orders, 2);
  assert.ok(tickets[0].charges > 40);
  assert.ok(tickets[0].net < tickets[0].gross);
  assert.equal(tickets[0].net, orders.ticketCharges(133.95, 145.35, 10, 2).net);
  assert.equal(tickets[1].brokerage, 40);
  const view = store.publicView({ ...store.empty('2026-12-11'), tickets });
  assert.equal(view.tickets.length, 5);
});

test('FIFO blotter keeps closed Crude Mini tickets when the same strike is bought again', () => {
  const rows = [
    { tradingsymbol: 'CRUDEOILM16DEC267300PE', transactiontype: 'BUY', fillprice: 124.95, fillsize: 10, filltime: '10:35:04', orderid: 'b5' },
    { tradingsymbol: 'CRUDEOILM16DEC267300PE', transactiontype: 'SELL', fillprice: 140, fillsize: 10, filltime: '12:03:12', orderid: 's5' },
    { tradingsymbol: 'CRUDEOILM16DEC267250PE', transactiontype: 'BUY', fillprice: 127.7, fillsize: 10, filltime: '12:15:06', orderid: 'b4' },
    { tradingsymbol: 'CRUDEOILM16DEC267250PE', transactiontype: 'SELL', fillprice: 142.5, fillsize: 10, filltime: '12:30:51', orderid: 's4' },
    { tradingsymbol: 'CRUDEOILM16DEC267200PE', transactiontype: 'BUY', fillprice: 130.05, fillsize: 10, filltime: '12:45:22', orderid: 'b3a' },
    { tradingsymbol: 'CRUDEOILM16DEC267200PE', transactiontype: 'SELL', fillprice: 139.1, fillsize: 10, filltime: '13:09:07', orderid: 's3a' },
    { tradingsymbol: 'CRUDEOILM16DEC267200PE', transactiontype: 'BUY', fillprice: 138.4, fillsize: 10, filltime: '13:15:07', orderid: 'b3b' },
    { tradingsymbol: 'CRUDEOILM16DEC267200PE', transactiontype: 'SELL', fillprice: 150.55, fillsize: 10, filltime: '13:20:35', orderid: 's3b' },
    { tradingsymbol: 'CRUDEOILM16DEC267150PE', transactiontype: 'BUY', fillprice: 127.4, fillsize: 10, filltime: '13:25:07', orderid: 'b2a' },
    { tradingsymbol: 'CRUDEOILM16DEC267150PE', transactiontype: 'SELL', fillprice: 138.1, fillsize: 10, filltime: '13:35:52', orderid: 's2a' },
    { tradingsymbol: 'CRUDEOILM16DEC267150PE', transactiontype: 'BUY', fillprice: 139.65, fillsize: 10, filltime: '13:40:01', orderid: 'b2b' },
    { tradingsymbol: 'CRUDEOILM16DEC267150PE', transactiontype: 'SELL', fillprice: 154.2, fillsize: 10, filltime: '13:41:21', orderid: 's2b' },
    { tradingsymbol: 'CRUDEOILM16DEC267100PE', transactiontype: 'BUY', fillprice: 133.95, fillsize: 10, filltime: '13:45:21', orderid: 'b1a' },
    { tradingsymbol: 'CRUDEOILM16DEC267100PE', transactiontype: 'SELL', fillprice: 145.35, fillsize: 10, filltime: '13:50:08', orderid: 's1a' },
    { tradingsymbol: 'CRUDEOILM16DEC267100PE', transactiontype: 'BUY', fillprice: 145.4, fillsize: 10, filltime: '13:55:05', orderid: 'b1b' },
  ];
  const tickets = orders.ticketsFromTrades(rows);
  const closed = tickets.filter((t) => !t.open);
  const open = tickets.filter((t) => t.open);
  assert.equal(closed.length, 5);
  assert.equal(open.length, 1);
  assert.equal(closed.find((t) => /7100PE/.test(t.instrument)).gross, 114);
  assert.equal(closed.find((t) => /7150PE/.test(t.instrument)).lots, 2);
  assert.equal(closed.find((t) => /7150PE/.test(t.instrument)).gross, 252.4);
  assert.equal(closed.find((t) => /7200PE/.test(t.instrument)).lots, 2);
  assert.equal(closed.find((t) => /7250PE/.test(t.instrument)).gross, 148);
  assert.equal(closed.find((t) => /7300PE/.test(t.instrument)).gross, 150.5);
  assert.equal(open[0].instrument, 'CRUDEOILM16DEC267100PE');
  assert.equal(open[0].buy, 145.4);
  const gross = closed.reduce((s, t) => s + t.gross, 0);
  assert.equal(Math.round(gross * 10) / 10, 876.9);
  const pe7150 = closed.find((t) => /7150PE/.test(t.instrument));
  const pe7100 = closed.find((t) => /7100PE/.test(t.instrument));
  assert.equal(pe7150.orders, 4);
  assert.equal(pe7150.brokerage, 80);
  assert.equal(pe7100.brokerage, 40);
  assert.ok(pe7100.net < pe7100.gross);
  const net = closed.reduce((s, t) => s + t.net, 0);
  const fees = closed.reduce((s, t) => s + t.charges, 0);
  assert.equal(Math.round((gross - fees) * 100) / 100, Math.round(net * 100) / 100);
});

test('tick copies Angel trade book into public tickets', async () => {
  const now = new Date('2026-12-09T10:16:00+05:30');
  worker.setAccountLookup(() => ({ apiKey: 'k', jwtToken: 'j', clientcode: 'A1' }));
  worker.setClient({
    searchScrip: async () => SCRIPS,
    getCandleData: async () => [
      ['2026-12-08T10:00:00+05:30', 5200, 5250, 5180, 5220, 1],
      ['2026-12-08T10:05:00+05:30', 5220, 5260, 5210, 5240, 1],
      ['2026-12-08T11:00:00+05:30', 5240, 5280, 5230, 5260, 1],
      ['2026-12-09T10:00:00+05:30', 5280, 5290, 5270, 5285, 1],
      ['2026-12-09T10:05:00+05:30', 5285, 5310, 5280, 5300, 1],
      ['2026-12-09T10:10:00+05:30', 5305, 5320, 5300, 5315, 1],
    ],
    getRms: async () => ({ availablecash: 13948 }),
    getLtp: async () => 150,
    placeOrder: async () => ({ uniqueorderid: 'u', orderid: 'o' }),
    getPositions: async () => [],
    getTradeBook: async () => [
      {
        tradingsymbol: 'CRUDEOILM16DEC267100PE',
        transactiontype: 'BUY',
        fillprice: 133.95,
        quantity: 10,
        orderid: 'b1',
      },
      {
        tradingsymbol: 'CRUDEOILM16DEC267100PE',
        transactiontype: 'SELL',
        fillprice: 145.35,
        quantity: 10,
        orderid: 's1',
      },
    ],
  });
  store.save({ ...store.empty('2026-12-09'), enabled: true });
  await worker.tick(now);
  const view = store.publicView(store.load(now));
  assert.equal(view.tickets.length, 1);
  assert.equal(view.tickets[0].instrument, 'CRUDEOILM16DEC267100PE');
  assert.equal(view.tickets[0].gross, 114);
  assert.equal(view.tickets[0].lots, 1);
});

test('Kite paper-live overlay is empty — Crude Mini live is Angel One', () => {
  const off = paperStore.empty('2026-12-09');
  off.live = true;
  off.books.crude = true;
  off.books.bank = true;
  assert.equal(paperStore.liveArmed(off), false);
  assert.deepEqual(paperStore.LIVE_TAKE, []);
  assert.equal(paperStore.publicView(off).dropletPlacing, false);
});

test('start refuses without confirm and without an Angel session', async () => {
  fs.writeFileSync(tmp, JSON.stringify(store.empty('2026-12-09')));
  const app = require('express')();
  app.use(require('express').json());
  app.use(
    '/angel-live',
    createAngelLiveRouter({
      auth: {
        requireSiteUser: (_req, _res, next) => next(),
      },
    }),
  );
  const listen = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = listen.address().port;
  try {
    const noConfirm = await fetch(`http://127.0.0.1:${port}/angel-live/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'mine' }),
    });
    assert.equal(noConfirm.status, 400);
    const body = await noConfirm.json();
    assert.equal(body.liveOrders, false);
    assert.match(body.message, /No Kite/);
    const noSession = await fetch(`http://127.0.0.1:${port}/angel-live/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true, accountId: 'mine' }),
    });
    assert.equal(noSession.status, 400);
    assert.match((await noSession.json()).message, /Connect Angel One/);
  } finally {
    await new Promise((resolve) => listen.close(resolve));
  }
});

test('public view reports day and week rupees from pts', () => {
  const view = store.publicView({
    ...store.empty('2026-12-10'),
    dayNetPts: -19.4,
    weekNetPts: -41.5,
  });
  assert.equal(view.dayRs, -194);
  assert.equal(view.weekRs, -415);
  assert.equal(view.lots, 1);
  assert.equal(view.buy, '1 lot CE/PE');
});

test('public day rupees follow Angel ticket net after fees', () => {
  const view = store.publicView({
    ...store.empty('2026-12-14'),
    dayNetPts: -5,
    tickets: [
      { instrument: 'CRUDEOILM16DEC267300CE', open: false, net: -244.89, charges: 298.89, gross: 54 },
      { instrument: 'CRUDEOILM16DEC267350CE', open: false, net: -249.94, charges: 98.74, gross: -151.2 },
      { instrument: 'CRUDEOILM16DEC267250CE', open: false, net: -19.25, charges: 100.45, gross: 81.2 },
    ],
  });
  assert.equal(view.dayRs, -514);
  assert.equal(view.dayNetRs, -514.08);
});

test('after a CE loss Judge still buys PE — no day sit', async () => {
  const now = new Date('2026-12-14T16:10:00+05:30');
  const placed = [];
  worker.setAccountLookup(() => ({ apiKey: 'k', jwtToken: 'j', clientcode: 'A1' }));
  worker.setClient({
    searchScrip: async () => SCRIPS,
    getCandleData: async () => [
      ['2026-12-13T10:00:00+05:30', 7100, 7120, 7080, 7110, 1],
      ['2026-12-14T16:00:00+05:30', 7172, 7175, 7160, 7162, 1],
      ['2026-12-14T16:05:00+05:30', 7160, 7161, 7148, 7150, 1],
    ],
    getRms: async () => ({ availablecash: 12820 }),
    getLtp: async (_a, _ex, token) => (String(token) === '99' ? 7150 : 150),
    placeOrder: async (_a, fields) => {
      placed.push(fields);
      return { uniqueorderid: `u-${placed.length}`, orderid: `o-${placed.length}` };
    },
    cancelOrder: async () => ({}),
    getPositions: async () => [],
  });
  const lost = require('./agents').learnFromFill(
    store.empty('2026-12-14').learn,
    { rule: 'pdhl', signalT: '15:35', side: 'L', instrument: 'CRUDEOILM16DEC267350CE' },
    -1.45,
  );
  store.save({
    ...store.empty('2026-12-14'),
    enabled: true,
    accountId: 'mine',
    lots: 2,
    dayNetPts: -5,
    tradesToday: 10,
    learn: lost,
    pending: { dir: -1, sig: 7162, signalT: '16:00', rule: 'trap' },
    tickets: [
      { instrument: 'CRUDEOILM16DEC267300CE', open: false, net: -244.89, charges: 298.89, gross: 54 },
    ],
  });
  await worker.tick(now);
  const buy = placed.find((p) => p.transactiontype === 'BUY');
  assert.ok(buy, 'expected PE BUY after CE losses');
  assert.match(buy.tradingsymbol, /PE$/);
  const state = store.load(now);
  assert.equal(state.learn.sitToday, false);
  assert.equal(state.learn.skipLong, true);
  assert.equal(state.fills[0].side, 'S');
});

test('a confirmed long places 1 lot CE BUY plus STOPLOSS_MARKET on Angel One', async () => {
  const now = new Date('2026-12-09T10:16:00+05:30');
  const placed = [];
  worker.setAccountLookup(() => ({ apiKey: 'k', jwtToken: 'j', clientcode: 'A1' }));
  worker.setClient({
    searchScrip: async () => SCRIPS,
    getCandleData: async () => [
      ['2026-12-08T10:00:00+05:30', 5200, 5250, 5180, 5220, 1],
      ['2026-12-08T10:05:00+05:30', 5220, 5260, 5210, 5240, 1],
      ['2026-12-08T11:00:00+05:30', 5240, 5280, 5230, 5260, 1],
      ['2026-12-09T10:00:00+05:30', 5280, 5290, 5270, 5285, 1],
      ['2026-12-09T10:05:00+05:30', 5285, 5310, 5280, 5300, 1],
      ['2026-12-09T10:10:00+05:30', 5305, 5320, 5300, 5315, 1],
    ],
    getRms: async () => ({ availablecash: 13948 }),
    getLtp: async (_a, _ex, token) => (String(token) === '99' ? 5310 : 150),
    placeOrder: async (_a, fields) => {
      placed.push(fields);
      return { uniqueorderid: `u-${placed.length}`, orderid: `o-${placed.length}` };
    },
    cancelOrder: async () => ({}),
    getPositions: async () => [],
  });
  store.save({
    ...store.empty('2026-12-09'),
    enabled: true,
    accountId: 'mine',
    lastError: 'No live CRUDEOILM future on Angel One.',
    pending: { dir: 1, sig: 5300, signalT: '10:05' },
  });
  await worker.tick(now);
  const buy = placed.find((p) => p.transactiontype === 'BUY');
  const sl = placed.find((p) => p.ordertype === 'STOPLOSS_MARKET');
  assert.ok(buy, 'expected Angel BUY');
  assert.equal(buy.tradingsymbol, 'CRUDEOILM26DEC5400CE');
  assert.equal(buy.quantity, '10');
  assert.equal(buy.exchange, 'MCX');
  assert.ok(sl, 'expected Angel STOPLOSS_MARKET');
  assert.equal(sl.quantity, '10');
  const state = store.load(now);
  assert.equal(state.fills.length, 1);
  assert.equal(state.fills[0].broker, 'angel');
  assert.equal(state.fills[0].qty, 1);
  assert.equal(state.lastError, null);
  assert.match(state.lastMessage, /Angel One LIVE BUY/);
  assert.match(state.lastMessage, /No Kite/);
  assert.equal(state.broker, 'angel');
  assert.equal(state.fills[0].kiteBuyOrderId, undefined);
  assert.doesNotMatch(buy.tradingsymbol, /FUT/);
  assert.equal(state.cashRs, 13948);
  assert.equal(state.debate.judge.enter, true);
  assert.match(state.debate.scout.why, /long/);
  assert.equal(state.debate.skeptic.veto, false);
});

test('custom lots 2 places BUY and STOPLOSS of 20 and exits 20', async () => {
  const now = new Date('2026-12-09T10:16:00+05:30');
  const placed = [];
  worker.setAccountLookup(() => ({ apiKey: 'k', jwtToken: 'j', clientcode: 'A1' }));
  worker.setClient({
    searchScrip: async () => SCRIPS,
    getCandleData: async () => [
      ['2026-12-08T10:00:00+05:30', 5200, 5250, 5180, 5220, 1],
      ['2026-12-08T10:05:00+05:30', 5220, 5260, 5210, 5240, 1],
      ['2026-12-08T11:00:00+05:30', 5240, 5280, 5230, 5260, 1],
      ['2026-12-09T10:00:00+05:30', 5280, 5290, 5270, 5285, 1],
      ['2026-12-09T10:05:00+05:30', 5285, 5310, 5280, 5300, 1],
      ['2026-12-09T10:10:00+05:30', 5305, 5320, 5300, 5315, 1],
    ],
    getRms: async () => ({ availablecash: 13948 }),
    getLtp: async (_a, _ex, token) => (String(token) === '99' ? 5310 : 150),
    placeOrder: async (_a, fields) => {
      placed.push(fields);
      return { uniqueorderid: `u-${placed.length}`, orderid: `o-${placed.length}` };
    },
    cancelOrder: async () => ({}),
    getPositions: async () => [],
  });
  store.save({
    ...store.empty('2026-12-09'),
    enabled: true,
    accountId: 'mine',
    lots: 2,
    pending: { dir: 1, sig: 5300, signalT: '10:05' },
  });
  await worker.tick(now);
  const buy = placed.find((p) => p.transactiontype === 'BUY');
  const sl = placed.find((p) => p.ordertype === 'STOPLOSS_MARKET');
  assert.equal(buy.quantity, '20');
  assert.equal(sl.quantity, '20');
  assert.equal(store.load(now).fills[0].qty, 2);
  const exit = orders.exitFields(
    { tradingSymbol: store.load(now).fills[0].instrument, symboltoken: '103' },
    148,
    store.load(now).fills[0].qty,
  );
  assert.equal(exit.quantity, '20');
});

test('Skeptic skips a trap that already lost — Judge does not buy', async () => {
  const now = new Date('2026-12-09T10:16:00+05:30');
  const placed = [];
  worker.setAccountLookup(() => ({ apiKey: 'k', jwtToken: 'j', clientcode: 'A1' }));
  worker.setClient({
    searchScrip: async () => SCRIPS,
    getCandleData: async () => [
      ['2026-12-08T10:00:00+05:30', 5200, 5250, 5180, 5220, 1],
      ['2026-12-08T10:05:00+05:30', 5220, 5260, 5210, 5240, 1],
      ['2026-12-08T11:00:00+05:30', 5240, 5280, 5230, 5260, 1],
      ['2026-12-09T10:00:00+05:30', 5280, 5290, 5270, 5285, 1],
      ['2026-12-09T10:05:00+05:30', 5285, 5310, 5280, 5300, 1],
      ['2026-12-09T10:10:00+05:30', 5305, 5320, 5300, 5315, 1],
    ],
    getRms: async () => ({ availablecash: 13948 }),
    getLtp: async (_a, _ex, token) => (String(token) === '99' ? 5310 : 150),
    placeOrder: async (_a, fields) => {
      placed.push(fields);
      return { uniqueorderid: `u-${placed.length}`, orderid: `o-${placed.length}` };
    },
    cancelOrder: async () => ({}),
    getPositions: async () => [],
  });
  store.save({
    ...store.empty('2026-12-09'),
    enabled: true,
    accountId: 'mine',
    pending: { dir: 1, sig: 5300, signalT: '10:05', rule: 'trap' },
    learn: { ...store.empty('2026-12-09').learn, skipTrap: true },
  });
  await worker.tick(now);
  assert.equal(placed.length, 0);
  const state = store.load(now);
  assert.equal(state.fills.length, 0);
  assert.equal(state.debate.skeptic.veto, true);
  assert.equal(state.debate.judge.enter, false);
  assert.match(state.lastMessage, /Skeptic/);
});

test('skips the live buy when cash cannot cover 1 lot CE/PE', async () => {
  const now = new Date('2026-12-09T10:16:00+05:30');
  const placed = [];
  worker.setAccountLookup(() => ({ apiKey: 'k', jwtToken: 'j', clientcode: 'A1' }));
  worker.setClient({
    searchScrip: async () => SCRIPS,
    getCandleData: async () => [
      ['2026-12-08T10:00:00+05:30', 5200, 5250, 5180, 5220, 1],
      ['2026-12-08T10:05:00+05:30', 5220, 5260, 5210, 5240, 1],
      ['2026-12-08T11:00:00+05:30', 5240, 5280, 5230, 5260, 1],
      ['2026-12-09T10:00:00+05:30', 5280, 5290, 5270, 5285, 1],
      ['2026-12-09T10:05:00+05:30', 5285, 5310, 5280, 5300, 1],
      ['2026-12-09T10:10:00+05:30', 5305, 5320, 5300, 5315, 1],
    ],
    getRms: async () => ({ availablecash: 400 }),
    getLtp: async (_a, _ex, token) => (String(token) === '99' ? 5310 : 150),
    placeOrder: async (_a, fields) => {
      placed.push(fields);
      return { uniqueorderid: `u-${placed.length}`, orderid: `o-${placed.length}` };
    },
    cancelOrder: async () => ({}),
    getPositions: async () => [],
  });
  store.save({
    ...store.empty('2026-12-09'),
    enabled: true,
    accountId: 'mine',
    pending: { dir: 1, sig: 5300, signalT: '10:05' },
  });
  await worker.tick(now);
  assert.equal(placed.length, 0);
  const state = store.load(now);
  assert.equal(state.fills.length, 0);
  assert.match(state.lastError, /Cash ₹400/);
  assert.match(state.lastError, /Not buying the future/);
});

test('Angel HTTP 403 stays on the card and does not ask TOTP', async () => {
  const now = new Date('2026-12-11T09:52:00+05:30');
  const err = new Error('Request failed with status code 403');
  err.response = { status: 403, data: '' };
  worker.setAccountLookup(() => ({ apiKey: 'k', jwtToken: 'j', clientcode: 'A1' }));
  worker.setClient({
    searchScrip: async () => {
      throw err;
    },
    getRms: async () => ({ availablecash: 13700 }),
    getPositions: async () => [],
  });
  store.save({ ...store.empty('2026-12-11'), enabled: true, accountId: 'mine', sessionOk: true });
  await worker.tick(now);
  const state = store.load(now);
  assert.match(state.lastError, /HTTP 403/);
  assert.doesNotMatch(state.lastError || '', /TOTP/);
  assert.equal(state.sessionOk, true);
  assert.doesNotMatch(String(state.debate?.judge?.why || ''), /Enter TOTP/);
});

test('expired Angel JWT asks for TOTP instead of hiding as no future', async () => {
  const now = new Date('2026-12-10T13:10:00+05:30');
  worker.setAccountLookup(() => ({ apiKey: 'k', jwtToken: 'dead', clientcode: 'A1' }));
  worker.setClient({
    searchScrip: async () => {
      throw new Error('Invalid Token');
    },
    getRms: async () => ({ availablecash: 13700 }),
    getPositions: async () => [],
  });
  store.save({ ...store.empty('2026-12-10'), enabled: true, accountId: 'mine' });
  await worker.tick(now);
  const state = store.load(now);
  assert.match(state.lastError, /TOTP/);
  assert.equal(state.sessionOk, false);
  assert.match(state.debate.judge.why, /TOTP/);
  assert.match(state.debate.scout.why, /session expired/);
  assert.doesNotMatch(state.lastError || '', /future/);
});

test('scratch at −10 sells the option and records lastExit', async () => {
  const now = new Date('2026-12-10T15:20:00+05:30');
  const placed = [];
  let open = true;
  worker.setAccountLookup(() => ({ apiKey: 'k', jwtToken: 'j', clientcode: 'A1' }));
  worker.setClient({
    searchScrip: async () => SCRIPS,
    getCandleData: async () => [
      ['2026-12-10T14:50:00+05:30', 5300, 5310, 5290, 5305, 1],
      ['2026-12-10T14:55:00+05:30', 5305, 5315, 5300, 5310, 1],
      ['2026-12-10T15:00:00+05:30', 5310, 5312, 5308, 5311, 1],
    ],
    getRms: async () => ({ availablecash: 13948 }),
    getLtp: async () => 140,
    placeOrder: async (_a, fields) => {
      placed.push(fields);
      if (fields.transactiontype === 'SELL' && fields.variety !== 'STOPLOSS') open = false;
      return { uniqueorderid: `u-${placed.length}`, orderid: `o-${placed.length}` };
    },
    cancelOrder: async () => ({}),
    getPositions: async () => (open ? [{ tradingsymbol: 'CRUDEOILM26DEC5400CE', netqty: 10 }] : []),
  });
  store.save({
    ...store.empty('2026-12-10'),
    enabled: true,
    accountId: 'mine',
    fills: [
      {
        instrument: 'CRUDEOILM26DEC5400CE',
        symboltoken: '103',
        side: 'L',
        qty: 1,
        entry: 150,
        stop: 130,
        target: 175,
        signalT: '14:50',
        confirmT: '14:55',
        rule: 'orb',
        slOrderId: 'sl-1',
      },
    ],
  });
  await worker.tick(now);
  const sell = placed.find((p) => p.transactiontype === 'SELL' && p.variety !== 'STOPLOSS');
  assert.ok(sell, 'expected SELL flatten');
  assert.equal(sell.ordertype, 'LIMIT');
  assert.equal(sell.quantity, '10');
  const state = store.load(now);
  assert.equal(state.fills.length, 0);
  assert.equal(state.lastExit.reason, 'SCRATCH');
  assert.equal(state.lastExit.pts, -10);
  assert.equal(state.lastExit.entry, 150);
  assert.equal(state.lastExit.qty, 1);
  assert.ok(Number(state.lastExit.exit) > 0);
  const view = store.publicView(state);
  assert.equal(view.exitPlan.scratchPts, 10);
  assert.equal(view.exitPlan.flatten, '23:10');
  assert.equal(view.lastExit.reason, 'SCRATCH');
  assert.equal(state.learn.sitToday, false);
  assert.equal(state.learn.skipOrFade, true);
});

test('in-trade tick writes an exit debate and holds when Judge does not flatten', async () => {
  const now = new Date('2026-12-10T15:20:00+05:30');
  const placed = [];
  worker.setAccountLookup(() => ({ apiKey: 'k', jwtToken: 'j', clientcode: 'A1' }));
  worker.setClient({
    searchScrip: async () => SCRIPS,
    getCandleData: async () => [
      ['2026-12-10T14:50:00+05:30', 5300, 5310, 5290, 5305, 1],
      ['2026-12-10T14:55:00+05:30', 5305, 5315, 5300, 5310, 1],
      ['2026-12-10T15:00:00+05:30', 5310, 5312, 5308, 5311, 1],
    ],
    getRms: async () => ({ availablecash: 13948 }),
    getLtp: async () => 148,
    placeOrder: async (_a, fields) => {
      placed.push(fields);
      return { uniqueorderid: `u-${placed.length}`, orderid: `o-${placed.length}` };
    },
    cancelOrder: async () => ({}),
    getPositions: async () => [{ tradingsymbol: 'CRUDEOILM26DEC5400CE', netqty: 10 }],
  });
  store.save({
    ...store.empty('2026-12-10'),
    enabled: true,
    accountId: 'mine',
    fills: [
      {
        instrument: 'CRUDEOILM26DEC5400CE',
        symboltoken: '103',
        side: 'L',
        qty: 1,
        entry: 150,
        stop: 130,
        target: 175,
        signalT: '14:50',
        confirmT: '14:55',
        rule: 'orb',
        slOrderId: 'sl-1',
      },
    ],
  });
  await worker.tick(now);
  assert.equal(placed.length, 0);
  const state = store.load(now);
  assert.equal(state.fills.length, 1);
  assert.equal(state.debate.phase, 'exit');
  assert.equal(state.debate.judge.flatten, false);
  assert.match(state.debate.scout.why, /Hold 1 lot/);
  assert.match(state.lastMessage, /Judge:/);
});

test('takes option TP on a green Crude Mini PE even if FUT is short of +25', async () => {
  const now = new Date('2026-12-11T11:32:00+05:30');
  const placed = [];
  let open = true;
  worker.setAccountLookup(() => ({ apiKey: 'k', jwtToken: 'j', clientcode: 'A1' }));
  worker.setClient({
    searchScrip: async () => SCRIPS,
    getCandleData: async () => [
      ['2026-12-11T11:20:00+05:30', 7350, 7355, 7340, 7349, 1],
      ['2026-12-11T11:25:00+05:30', 7349, 7352, 7338, 7340, 1],
    ],
    getRms: async () => ({ availablecash: 12140 }),
    getLtp: async (_a, _e, token) => (String(token) === '99' ? 7340 : 153.25),
    placeOrder: async (_a, fields) => {
      placed.push(fields);
      if (fields.transactiontype === 'SELL' && fields.variety !== 'STOPLOSS') open = false;
      return { uniqueorderid: `u-${placed.length}`, orderid: `o-${placed.length}` };
    },
    cancelOrder: async () => ({}),
    getPositions: async () =>
      open
        ? [
            {
              tradingsymbol: 'CRUDEOILM16DEC267300PE',
              symboltoken: '586385',
              netqty: '10',
              avgnetprice: '124.95',
              producttype: 'INTRADAY',
            },
          ]
        : [],
  });
  store.save({
    ...store.empty('2026-12-11'),
    enabled: true,
    accountId: 'mine',
    pending: { dir: -1, sig: 7349, signalT: '11:25', rule: 'pdhl' },
    lastExit: {
      reason: 'TARGET',
      pts: 27.75,
      instrument: 'CRUDEOILM16DEC267300PE',
      at: '2026-12-11T06:00:08.826Z',
    },
  });
  await worker.tick(now);
  const sell = placed.find((p) => p.transactiontype === 'SELL' && p.variety !== 'STOPLOSS');
  assert.ok(sell, 'expected SELL to take option TP');
  assert.equal(sell.ordertype, 'LIMIT');
  assert.equal(sell.tradingsymbol, 'CRUDEOILM16DEC267300PE');
  const state = store.load(now);
  assert.equal(state.fills.length, 0);
});

test('retries a ghost flatten while Angel still holds the PE', async () => {
  const now = new Date('2026-12-11T11:54:00+05:30');
  const placed = [];
  let open = true;
  worker.setAccountLookup(() => ({ apiKey: 'k', jwtToken: 'j', clientcode: 'A1' }));
  worker.setClient({
    searchScrip: async () => SCRIPS,
    getCandleData: async () => [
      ['2026-12-11T11:25:00+05:30', 7349, 7352, 7338, 7340, 1],
      ['2026-12-11T11:30:00+05:30', 7340, 7344, 7336, 7359, 1],
    ],
    getRms: async () => ({ availablecash: 12140 }),
    getLtp: async (_a, _e, token) => (String(token) === '99' ? 7360 : 145.3),
    placeOrder: async (_a, fields) => {
      placed.push(fields);
      if (fields.transactiontype === 'SELL' && fields.variety !== 'STOPLOSS') open = false;
      return { uniqueorderid: `u-${placed.length}`, orderid: `o-${placed.length}` };
    },
    cancelOrder: async () => ({}),
    getPositions: async () =>
      open
        ? [
            {
              tradingsymbol: 'CRUDEOILM16DEC267300PE',
              symboltoken: '586385',
              netqty: '10',
              avgnetprice: '124.95',
              producttype: 'INTRADAY',
            },
          ]
        : [],
  });
  store.save({
    ...store.empty('2026-12-11'),
    enabled: true,
    accountId: 'mine',
    fills: [
      {
        instrument: 'CRUDEOILM16DEC267300PE',
        symboltoken: '586385',
        exchange: 'MCX',
        side: 'S',
        qty: 1,
        entry: 124.95,
        stop: 104.95,
        target: 149.95,
        futEntry: 7359,
        broker: 'angel',
        adopted: true,
      },
    ],
    lastExit: {
      reason: 'SCRATCH',
      pts: 20.3,
      rule: 'pdhl',
      instrument: 'CRUDEOILM16DEC267300PE',
      at: '2026-12-11T06:16:46.010Z',
    },
  });
  await worker.tick(now);
  const sell = placed.find((p) => p.transactiontype === 'SELL' && p.variety !== 'STOPLOSS');
  assert.ok(sell, 'expected SELL retry after ghost scratch');
  assert.equal(sell.ordertype, 'LIMIT');
  const state = store.load(now);
  assert.equal(state.fills.length, 0);
});

test('drops a Hold ticket when Angel One already has no lot', async () => {
  const now = new Date('2026-12-11T17:25:00+05:30');
  const placed = [];
  worker.setAccountLookup(() => ({ apiKey: 'k', jwtToken: 'j', clientcode: 'A1' }));
  worker.setClient({
    searchScrip: async () => SCRIPS,
    getCandleData: async () => [['2026-12-11T17:20:00+05:30', 7210, 7220, 7200, 7215, 1]],
    getRms: async () => ({ availablecash: 13431 }),
    getLtp: async (_a, _e, token) => (String(token) === '99' ? 7206 : 130),
    placeOrder: async (_a, fields) => {
      placed.push(fields);
      return { uniqueorderid: `u-${placed.length}`, orderid: `o-${placed.length}` };
    },
    cancelOrder: async () => ({}),
    getPositions: async () => [
      {
        tradingsymbol: 'CRUDEOILM16DEC267050PE',
        symboltoken: '1',
        netqty: '0',
        buyqty: '20',
        sellqty: '20',
        avgnetprice: '0.0',
        producttype: 'INTRADAY',
      },
    ],
  });
  store.save({
    ...store.empty('2026-12-11'),
    enabled: true,
    accountId: 'mine',
    fills: [
      {
        instrument: 'CRUDEOILM16DEC267050PE',
        symboltoken: '1',
        exchange: 'MCX',
        side: 'S',
        qty: 1,
        entry: 126.6,
        stop: 106.6,
        target: 151.6,
        futEntry: 7215,
        broker: 'angel',
      },
    ],
  });
  await worker.tick(now);
  assert.equal(placed.length, 0);
  const state = store.load(now);
  assert.equal(state.fills.length, 0);
  assert.doesNotMatch(String(state.lastMessage || ''), /Hold 1 lot/);
});

test('holds a PE below option TP when FUT is not at an exit', async () => {
  const now = new Date('2026-12-11T11:40:00+05:30');
  const placed = [];
  worker.setAccountLookup(() => ({ apiKey: 'k', jwtToken: 'j', clientcode: 'A1' }));
  worker.setClient({
    searchScrip: async () => SCRIPS,
    getCandleData: async () => [['2026-12-11T11:35:00+05:30', 7355, 7360, 7350, 7358, 1]],
    getRms: async () => ({ availablecash: 12140 }),
    getLtp: async (_a, _e, token) => (String(token) === '99' ? 7358 : 140),
    placeOrder: async (_a, fields) => {
      placed.push(fields);
      return { uniqueorderid: `u-${placed.length}`, orderid: `o-${placed.length}` };
    },
    cancelOrder: async () => ({}),
    getPositions: async () => [
      {
        tradingsymbol: 'CRUDEOILM16DEC267300PE',
        symboltoken: '586385',
        netqty: '10',
        avgnetprice: '124.95',
        producttype: 'INTRADAY',
      },
    ],
  });
  store.save({
    ...store.empty('2026-12-11'),
    enabled: true,
    accountId: 'mine',
    fills: [
      {
        instrument: 'CRUDEOILM16DEC267300PE',
        symboltoken: '586385',
        exchange: 'MCX',
        side: 'S',
        qty: 1,
        entry: 124.95,
        stop: 104.95,
        target: 149.95,
        futEntry: 7359,
        broker: 'angel',
        adopted: true,
      },
    ],
  });
  await worker.tick(now);
  assert.equal(placed.length, 0);
  const state = store.load(now);
  assert.equal(state.fills.length, 1);
  assert.equal(state.debate.judge.flatten, false);
});

test('adopts a live Angel Crude Mini CE when fills were cleared without a sell', async () => {
  const now = new Date('2026-12-10T18:40:00+05:30');
  const placed = [];
  worker.setAccountLookup(() => ({ apiKey: 'k', jwtToken: 'j', clientcode: 'A1' }));
  worker.setClient({
    searchScrip: async () => SCRIPS,
    getCandleData: async () => [
      ['2026-12-10T14:50:00+05:30', 5300, 5310, 5290, 5305, 1],
      ['2026-12-10T18:35:00+05:30', 5310, 5315, 5308, 5312, 1],
    ],
    getRms: async () => ({ availablecash: 12400 }),
    getLtp: async () => 124.7,
    placeOrder: async (_a, fields) => {
      placed.push(fields);
      return { uniqueorderid: `u-${placed.length}`, orderid: `o-${placed.length}` };
    },
    cancelOrder: async () => ({}),
    getPositions: async () => [
      {
        tradingsymbol: 'CRUDEOILM16DEC267750CE',
        symboltoken: '586226',
        netqty: '10',
        avgnetprice: '121.3',
        producttype: 'INTRADAY',
      },
    ],
  });
  store.save({ ...store.empty('2026-12-10'), enabled: true, accountId: 'mine', fills: [] });
  await worker.tick(now);
  assert.equal(placed.length, 0);
  const state = store.load(now);
  assert.equal(state.fills.length, 1);
  assert.equal(state.fills[0].instrument, 'CRUDEOILM16DEC267750CE');
  assert.equal(state.debate.phase, 'exit');
  assert.equal(state.debate.judge.flatten, false);
  assert.match(state.debate.scout.why, /Hold 1 lot/);
});

test('does not book the same Crude Mini CE loss twice when Angel qty is slow to clear', async () => {
  const now = new Date('2026-12-10T21:00:00+05:30');
  const placed = [];
  worker.setAccountLookup(() => ({ apiKey: 'k', jwtToken: 'j', clientcode: 'A1' }));
  worker.setClient({
    searchScrip: async () => SCRIPS,
    getCandleData: async () => [['2026-12-10T20:50:00+05:30', 5300, 5310, 5290, 5305, 1]],
    getRms: async () => ({ availablecash: 12400 }),
    getLtp: async () => 100,
    placeOrder: async (_a, fields) => {
      placed.push(fields);
      return { uniqueorderid: `u-${placed.length}`, orderid: `o-${placed.length}` };
    },
    cancelOrder: async () => ({}),
    getPositions: async () => [
      {
        tradingsymbol: 'CRUDEOILM16DEC267750CE',
        symboltoken: '586226',
        netqty: '10',
        avgnetprice: '121.3',
        producttype: 'INTRADAY',
      },
    ],
  });
  store.save({
    ...store.empty('2026-12-10'),
    enabled: true,
    accountId: 'mine',
    fills: [
      {
        instrument: 'CRUDEOILM16DEC267750CE',
        symboltoken: '586226',
        side: 'L',
        qty: 1,
        entry: 121.3,
        stop: 101.3,
        target: 146.3,
        adopted: true,
      },
    ],
  });
  await worker.tick(now);
  const afterFirst = store.load(now);
  assert.equal(afterFirst.fills.length, 1);
  assert.equal(afterFirst.dayNetPts, 0);
  await worker.tick(new Date('2026-12-10T21:00:10+05:30'));
  const afterSecond = store.load(now);
  assert.equal(afterSecond.fills.length, 1);
  assert.equal(afterSecond.dayNetPts, 0);
  assert.ok(placed.length >= 1);
});
