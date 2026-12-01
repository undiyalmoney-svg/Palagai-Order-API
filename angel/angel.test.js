'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { totp } = require('./totp');
const { ptsFor, fillKey, isFilled, roboFromFill, gttOcoFromFill } = require('./copy');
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
  assert.equal(robo.ordertag, 'PALAGAI_COPY');
  const gtt = gttOcoFromFill(fill, 101, { stopRs: 750, targetRs: 750 });
  assert.equal(gtt.transactiontype, 'SELL');
  assert.equal(gtt.gttType, 'OCO');
  assert.ok(gtt.stoplossprice < 101);
  assert.ok(gtt.price > 101);
});

test('public view never returns PIN, TOTP or JWT', () => {
  const raw = store.empty();
  raw.mine = { ...raw.mine, apiKey: 'k', clientcode: 'A1234', pin: '1111', totpSecret: 'SECRET', jwtToken: 'jwt' };
  const view = store.publicView(raw);
  const dump = JSON.stringify(view);
  assert.equal(view.mine.connected, true);
  assert.doesNotMatch(dump, /1111/);
  assert.doesNotMatch(dump, /SECRET/);
  assert.doesNotMatch(dump, /"jwt"/);
  assert.doesNotMatch(dump, /apiKey/);
});
