'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { totp } = require('./totp');
const store = require('./store');
const client = require('./client');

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
  assert.equal(view.accounts[0].saved, true);
  assert.equal(view.accounts[0].hasPin, true);
  assert.equal(view.accounts[0].hasKey, true);
  assert.doesNotMatch(dump, /1111/);
  assert.doesNotMatch(dump, /SECRET/);
  assert.doesNotMatch(dump, /jwt-token/);
  assert.doesNotMatch(dump, /"apiKey"/);
});

test('a single Angel position object is still an open row', () => {
  const row = { tradingsymbol: 'CRUDEOILM16DEC267750CE', netqty: '10', symboltoken: '586226' };
  assert.equal(client.asRows(row).length, 1);
  assert.equal(client.asRows(row)[0].tradingsymbol, 'CRUDEOILM16DEC267750CE');
  assert.equal(client.asRows([row]).length, 1);
  assert.equal(client.asRows(null).length, 0);
});

test('Invalid Token is a dead Angel session, not an empty scrip list', () => {
  assert.equal(client.isSessionDead({ message: 'Invalid Token', data: [] }), true);
  assert.equal(client.isSessionDead({ status: true, message: 'Invalid Token', data: '' }), true);
  assert.equal(client.isSessionDead(new Error('Angel One session expired. Enter TOTP.')), true);
  assert.equal(client.isSessionDead({ message: 'Success' }), false);
});

test('HTTP 403 without a token body is not silent axios noise', () => {
  const mapped = client.fromAxios({
    message: 'Request failed with status code 403',
    response: { status: 403, data: '<html>Access Denied</html>' },
  });
  assert.match(mapped.message, /HTTP 403/);
  assert.equal(mapped.code, 'HTTP403');
  assert.equal(mapped.backoffMs, 30_000);
  assert.equal(client.isSessionDead(mapped), false);
});

test('Angel 429 becomes a rate-limit wait, not TOTP', () => {
  const mapped = client.fromAxios({
    message: 'Request failed with status code 429',
    response: { status: 429, data: { message: 'Too many requests' } },
  });
  assert.match(mapped.message, /rate limit/);
  assert.equal(mapped.code, 'RATE');
});

test('Angel candle 403 access-rate is a wait, not reconnect', () => {
  const mapped = client.fromAxios({
    message: 'Request failed with status code 403',
    response: { status: 403, data: 'Access denied because of exceeding access rate' },
  });
  assert.match(mapped.message, /rate limit/);
  assert.equal(mapped.code, 'RATE');
  assert.equal(mapped.backoffMs, 60_000);
  assert.equal(client.isSessionDead(mapped), false);
});

test('saved credentials mean TOTP-only on later logins', () => {
  const raw = store.empty();
  raw.accounts.mine.apiKey = 'k';
  raw.accounts.mine.clientcode = 'A1234';
  raw.accounts.mine.pin = '1111';
  assert.equal(store.publicAccount(raw.accounts.mine).saved, true);
  assert.equal(JSON.stringify(store.publicAccount(raw.accounts.mine)).includes('1111'), false);
});
