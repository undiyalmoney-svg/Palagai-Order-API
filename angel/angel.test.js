'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { totp } = require('./totp');
const {
  ptsFor,
  fillKey,
  orderKey,
  isFilled,
  isTriggerEntry,
  isPendingEntry,
  isCancelled,
  roboFromFill,
  triggerFromOrder,
  gttOcoFromFill,
} = require('./copy');
const se = require('./secure-exit');
const store = require('./store');

test('TOTP is six digits from a base32 secret', () => {
  const code = totp('JBSWY3DPEHPK3PXP', 1_700_000_000_000);
  assert.match(code, /^\d{6}$/);
  assert.equal(totp('JBSWY3DPEHPK3PXP', 1_700_000_000_000), code);
});

test('₹750 SL on Bank lot 30 is 25 points on a ROBO ticket', () => {
  const fill = {
    tradingsymbol: 'BANKNIFTY26NOV52000PE',
    symboltoken: '111',
    exchange: 'NFO',
    transactiontype: 'BUY',
    quantity: 30,
    orderid: '1',
    fillid: '2',
    fillprice: 101,
    status: 'complete',
  };
  assert.equal(ptsFor(750, 30), 25);
  assert.equal(fillKey(fill), '1:2:BANKNIFTY26NOV52000PE');
  assert.equal(isFilled(fill), true);
  const robo = roboFromFill(fill, { stopRs: 750, targetRs: 750, qtyMult: 1 });
  assert.equal(robo.variety, 'ROBO');
  assert.equal(robo.producttype, 'BO');
  assert.equal(robo.quantity, '30');
  assert.equal(robo.stoploss, '25');
  assert.equal(robo.squareoff, '25');
  assert.equal(robo.ordertype, 'MARKET');
  assert.equal(robo.price, '0');
  assert.equal(robo.ordertag, 'PALAGAI_COPY');
  const gtt = gttOcoFromFill(fill, 101, { stopRs: 750, targetRs: 750 });
  assert.equal(gtt.transactiontype, 'SELL');
  assert.equal(gtt.gttType, 'OCO');
  assert.ok(gtt.stoplossprice < 101);
  assert.ok(gtt.price > 101);
});

test('public view never returns PIN, TOTP or JWT', () => {
  const raw = store.empty();
  raw.accounts.a1 = {
    ...raw.accounts.a1,
    apiKey: 'k',
    clientcode: 'A1234',
    pin: '1111',
    totpSecret: 'SECRET',
    jwtToken: 'jwt',
  };
  const view = store.publicView(raw);
  const dump = JSON.stringify(view);
  assert.equal(view.accounts[0].connected, true);
  assert.doesNotMatch(dump, /1111/);
  assert.doesNotMatch(dump, /SECRET/);
  assert.doesNotMatch(dump, /"jwt"/);
  assert.doesNotMatch(dump, /apiKey/);
});

test('legacy mine/wife state becomes any-account copy pair', () => {
  const next = store.migrate({
    mine: { clientcode: 'H1', jwtToken: 'a', pin: '1111' },
    wife: { clientcode: 'W1', jwtToken: 'b', pin: '2222' },
    copyOn: true,
  });
  assert.equal(next.copyFrom, 'a1');
  assert.equal(next.copyTo, 'a2');
  assert.equal(next.accounts.a1.clientcode, 'H1');
  assert.equal(next.accounts.a2.clientcode, 'W1');
  const dump = JSON.stringify(store.publicView(next));
  assert.doesNotMatch(dump, /1111/);
  assert.doesNotMatch(dump, /2222/);
});

test('Secure Exit fires on book loss/gain and skips delivery', () => {
  const pe = {
    tradingsymbol: 'BANKNIFTY26NOV52000PE',
    symboltoken: '111',
    exchange: 'NFO',
    producttype: 'INTRADAY',
    netqty: '30',
    buyamount: '3000',
    sellamount: '0',
    ltp: '70',
  };
  const equity = {
    tradingsymbol: 'RELIANCE-EQ',
    exchange: 'NSE',
    producttype: 'DELIVERY',
    netqty: '1',
    buyamount: '100000',
    sellamount: '0',
    ltp: '1',
  };
  assert.equal(se.covered(pe), true);
  assert.equal(se.covered(equity), false);
  assert.equal(se.pnlOf(pe), 30 * 70 - 3000);
  assert.equal(se.bookPnl([pe, equity]), -900);
  assert.equal(se.shouldFire(-900, 750, 750), 'loss');
  assert.equal(se.shouldFire(800, 750, 750), 'gain');
  assert.equal(se.shouldFire(-100, 750, 750), null);
  const exit = se.exitFromPosition(pe);
  assert.equal(exit.transactiontype, 'SELL');
  assert.equal(exit.quantity, '30');
  assert.equal(exit.ordertag, 'PALAGAI_SE');
  const cancels = se.cancelsForPositions(
    [
      { tradingsymbol: 'BANKNIFTY26NOV52000PE', variety: 'ROBO', orderid: '9', parentorderid: '8', status: 'open' },
      { tradingsymbol: 'RELIANCE-EQ', variety: 'NORMAL', orderid: '7', status: 'open' },
    ],
    [pe],
  );
  assert.deepEqual(cancels, [{ variety: 'ROBO', orderid: '8' }]);
});

test('trigger copies trigger; your market stays market so she is not stuck at 312', () => {
  const pending = {
    tradingsymbol: 'BANKNIFTY26NOV52000PE',
    symboltoken: '111',
    exchange: 'NFO',
    transactiontype: 'BUY',
    quantity: 30,
    orderid: '88',
    variety: 'STOPLOSS',
    ordertype: 'STOPLOSS_MARKET',
    triggerprice: '95',
    producttype: 'INTRADAY',
    status: 'trigger pending',
  };
  assert.equal(orderKey(pending), 'order:88');
  assert.equal(isTriggerEntry(pending), true);
  assert.equal(isPendingEntry(pending), true);
  assert.equal(isCancelled({ ...pending, status: 'cancelled' }), true);
  const ticket = triggerFromOrder(pending, { qtyMult: 1 });
  assert.equal(ticket.variety, 'STOPLOSS');
  assert.equal(ticket.ordertype, 'STOPLOSS_MARKET');
  assert.equal(ticket.triggerprice, '95');
  assert.equal(ticket.quantity, '30');
  const marketFill = {
    tradingsymbol: pending.tradingsymbol,
    symboltoken: '111',
    exchange: 'NFO',
    transactiontype: 'BUY',
    quantity: 30,
    orderid: '89',
    fillid: '1',
    fillprice: 101,
    status: 'complete',
    variety: 'NORMAL',
    ordertype: 'MARKET',
  };
  assert.equal(isTriggerEntry(marketFill), false);
  assert.equal(isFilled(marketFill), true);
  const robo = roboFromFill({ ...marketFill, fillprice: 312 }, { stopRs: 750, targetRs: 750 });
  assert.equal(robo.variety, 'ROBO');
  assert.equal(robo.ordertype, 'MARKET');
  assert.equal(robo.price, '0');
  const limit = roboFromFill(
    { ...marketFill, ordertype: 'LIMIT', price: 312, fillprice: 312 },
    { stopRs: 750, targetRs: 750 },
  );
  assert.equal(limit.ordertype, 'LIMIT');
  assert.equal(limit.price, '312');
});
