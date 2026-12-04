'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { totp } = require('./totp');
const store = require('./store');

test('TOTP is six digits from a base32 secret', () => {
  const code = totp('JBSWY3DPEHPK3PXP', 1_700_000_000_000);
  assert.match(code, /^\d{6}$/);
  assert.equal(totp('JBSWY3DPEHPK3PXP', 1_700_000_000_000), code);
});

test('public Angel view never returns PIN, TOTP or JWT', () => {
  const raw = store.empty();
  raw.accounts.mine = {
    ...raw.accounts.mine,
    apiKey: 'k',
    clientcode: 'A1234',
    pin: '1111',
    totpSecret: 'SECRET',
    jwtToken: 'jwt-token',
  };
  const view = store.publicView(raw);
  const dump = JSON.stringify(view);
  assert.equal(view.accounts[0].connected, true);
  assert.doesNotMatch(dump, /1111/);
  assert.doesNotMatch(dump, /SECRET/);
  assert.doesNotMatch(dump, /jwt-token/);
  assert.doesNotMatch(dump, /"apiKey"/);
});
