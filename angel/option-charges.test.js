'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { optionRoundTripCharges, twoLegRoundTripCharges } = require('./option-charges');

test('NSE option round trip still charges ~₹40 brokerage even when premium is flat', () => {
  const flat = optionRoundTripCharges(40, 40, 250);
  assert.ok(flat > 40);
  assert.ok(flat < 90);
});

test('two-leg straddle charges can turn a small gross win into a net loss', () => {
  const qty = 250;
  const buy = 20;
  const sell = 20.2;
  const gross = (sell - buy) * qty * 2;
  const charges = twoLegRoundTripCharges(buy, sell, buy, sell, qty);
  assert.ok(gross > 0);
  assert.ok(charges > gross);
  assert.ok(gross - charges < 0);
});
