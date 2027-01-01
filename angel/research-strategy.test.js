'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { skipBothSidesInChop, learnHuntStrategy, HUNT_RULE } = require('./research-strategy');

test('chop with no pass skips both-sides, not the hunt', () => {
  assert.equal(skipBothSidesInChop({ marketMove: { side: 'chop' }, pass: [] }), true);
  assert.equal(skipBothSidesInChop({ marketMove: { side: 'up' }, pass: [] }), false);
  assert.equal(skipBothSidesInChop({ marketMove: { side: 'chop' }, pass: [{ id: 'x' }] }), false);
});

test('learns the hunt-directional rule from a paper loss in chop', () => {
  const learned = learnHuntStrategy(
    { marketMove: { side: 'chop' }, pass: [] },
    { profitRs: -1120.32 },
    '2027-01-01T05:00:00.000Z',
  );
  assert.equal(learned.id, 'hunt-directional-chop');
  assert.equal(learned.rule, HUNT_RULE);
  assert.match(learned.rule, /Do not sit dump/i);
  assert.match(learned.why, /Paper loss ₹-1120.32/);
});
