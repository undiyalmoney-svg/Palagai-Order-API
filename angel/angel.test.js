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
  isExitVsNet,
  destExitToMatch,
  exitTicket,
  gttOcoFromFill,
} = require('./copy');
const se = require('./secure-exit');
const store = require('./store');

const { totpCode, publisherLoginUrl } = require('./login');

test('TOTP is six digits from a base32 secret', () => {
  const code = totp('JBSWY3DPEHPK3PXP', 1_700_000_000_000);
  assert.match(code, /^\d{6}$/);
  assert.equal(totp('JBSWY3DPEHPK3PXP', 1_700_000_000_000), code);
});

test('PIN login uses the 6-digit TOTP from the Angel One app', () => {
  assert.equal(totpCode({ totp: '654321' }), '654321');
  assert.equal(totpCode({ totp: '654321', totpSecret: 'JBSWY3DPEHPK3PXP' }), '654321');
  assert.equal(totpCode({ totpSecret: 'JBSWY3DPEHPK3PXP' }, 1_700_000_000_000), totp('JBSWY3DPEHPK3PXP', 1_700_000_000_000));
});

test('Angel One app login URL carries api key, account, and Palagai callback', () => {
  const url = publisherLoginUrl('abcKey', 'a1', 'https://palagai.app/angel-callback');
  assert.match(url, /^https:\/\/smartapi\.angelone\.in\/publisher-login\?/);
  assert.match(url, /api_key=abcKey/);
  assert.match(url, /state=a1/);
  assert.match(url, /redirect_url=https%3A%2F%2Fpalagai\.app%2Fangel-callback/);
});

test('₹1000 SL / ₹2150 target per lot; two lots double the rupees not the points', () => {
  const fill = {
    tradingsymbol: 'BANKNIFTY26NOV52000PE',
    symboltoken: '111',
    exchange: 'NFO',
    transactiontype: 'BUY',
    quantity: 30,
    lotsize: 30,
    orderid: '1',
    fillid: '2',
    fillprice: 101,
    status: 'complete',
  };
  assert.equal(ptsFor(1000, 30), 33.33);
  assert.equal(ptsFor(2150, 30), 71.67);
  assert.equal(fillKey(fill), '1:2:BANKNIFTY26NOV52000PE');
  assert.equal(isFilled(fill), true);
  const gtt = gttOcoFromFill(fill, 101, { stopRs: 1000, targetRs: 2150 });
  assert.equal(gtt.transactiontype, 'SELL');
  assert.equal(gtt.gttType, 'OCO');
  assert.equal(gtt.qty, 30);
  assert.equal(gtt.stoplossprice, 67.67);
  assert.equal(gtt.price, 172.67);
  const two = gttOcoFromFill({ ...fill, quantity: 60 }, 101, { stopRs: 1000, targetRs: 2150 });
  assert.equal(two.qty, 60);
  assert.equal(two.stoplossprice, gtt.stoplossprice);
  assert.equal(two.price, gtt.price);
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
  assert.equal(view.accounts[0].hasApiKey, true);
  assert.doesNotMatch(dump, /"apiKey"/);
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
  const robo = roboFromFill({ ...marketFill, fillprice: 312 }, { stopRs: 1000, targetRs: 2150 });
  assert.equal(robo.ordertype, 'MARKET');
  assert.equal(robo.price, '0');
  const limit = roboFromFill(
    { ...marketFill, ordertype: 'LIMIT', price: 312, fillprice: 312 },
    { stopRs: 1000, targetRs: 2150 },
  );
  assert.equal(limit.ordertype, 'LIMIT');
  assert.equal(limit.price, '312');
});

test('source exit copies as market/trigger close, not a new ROBO', () => {
  assert.equal(isExitVsNet({ transactiontype: 'SELL' }, 30), true);
  assert.equal(isExitVsNet({ transactiontype: 'BUY' }, 30), false);
  assert.deepEqual(destExitToMatch(0, 30), { side: 'SELL', qty: 30 });
  assert.equal(destExitToMatch(30, 30), null);
  const exit = exitTicket(
    {
      tradingsymbol: 'BANKNIFTY26NOV52000PE',
      symboltoken: '111',
      exchange: 'NFO',
      transactiontype: 'SELL',
      quantity: 30,
      producttype: 'INTRADAY',
      ordertype: 'MARKET',
    },
    { qtyMult: 1 },
  );
  assert.equal(exit.variety, 'NORMAL');
  assert.equal(exit.ordertype, 'MARKET');
  assert.equal(exit.transactiontype, 'SELL');
  assert.equal(exit.ordertag, 'PALAGAI_EX');
  const trig = exitTicket(
    {
      tradingsymbol: 'BANKNIFTY26NOV52000PE',
      symboltoken: '111',
      exchange: 'NFO',
      transactiontype: 'SELL',
      quantity: 30,
      variety: 'STOPLOSS',
      ordertype: 'STOPLOSS_MARKET',
      triggerprice: '90',
    },
    { qtyMult: 1 },
  );
  assert.equal(trig.variety, 'STOPLOSS');
  assert.equal(trig.triggerprice, '90');
});
