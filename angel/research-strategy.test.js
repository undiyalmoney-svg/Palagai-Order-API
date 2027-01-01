'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isChopStandDown, learnChopStrategy, CHOP_RULE } = require('./research-strategy');

test('chop with no pass is stand-down', () => {
  assert.equal(isChopStandDown({ marketMove: { side: 'chop' }, pass: [] }), true);
  assert.equal(isChopStandDown({ marketMove: { side: 'up' }, pass: [] }), false);
  assert.equal(isChopStandDown({ marketMove: { side: 'chop' }, pass: [{ id: 'x' }] }), false);
});

test('learns the chop stand-down rule from a paper loss', () => {
  const learned = learnChopStrategy(
    { marketMove: { side: 'chop' }, pass: [] },
    { profitRs: -1120.32 },
    '2027-01-01T05:00:00.000Z',
  );
  assert.equal(learned.id, 'stand-down-chop');
  assert.equal(learned.rule, CHOP_RULE);
  assert.match(learned.why, /Paper loss ₹-1120.32/);
});
