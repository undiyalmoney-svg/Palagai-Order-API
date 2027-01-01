'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { skipBothSidesInChop, learnLesson, kindFromIntent, DISCOVER_RULE } = require('./research-strategy');

test('chop with no pass skips both-sides, not the hunt', () => {
  assert.equal(skipBothSidesInChop({ marketMove: { side: 'chop' }, pass: [] }), true);
  assert.equal(skipBothSidesInChop({ marketMove: { side: 'up' }, pass: [] }), false);
  assert.equal(skipBothSidesInChop({ marketMove: { side: 'chop' }, pass: [{ id: 'x' }] }), false);
});

test('confirms a stock sleeve that paid after brokerage', () => {
  const lesson = learnLesson(
    {
      'RELIANCE-stock-CE': {
        trades: 1,
        wins: 1,
        losses: 0,
        netRs: 420,
        chargesRs: 12,
        kind: 'stock',
        title: 'RELIANCE',
      },
    },
    { positions: [] },
    { marketMove: { side: 'up' }, pass: [] },
    '2027-01-01T05:00:00.000Z',
  );
  assert.equal(lesson.id, 'confirmed-stock');
  assert.equal(lesson.confirmed.kind, 'stock');
  assert.equal(lesson.confirmed.bestName, 'RELIANCE');
  assert.match(lesson.rule, /Confirmed on paper/i);
  assert.match(lesson.rule, /RELIANCE/);
  assert.match(lesson.rule, /₹420/);
});

test('rules out straddles after two losing tests and keeps discovering', () => {
  const lesson = learnLesson(
    {
      'SBILIFE-straddle': { trades: 1, wins: 0, losses: 1, netRs: -800, kind: 'straddle', title: 'SBILIFE' },
      'JIOFIN-straddle': { trades: 1, wins: 0, losses: 1, netRs: -320, kind: 'straddle', title: 'JIOFIN' },
    },
    { positions: [] },
    { marketMove: { side: 'chop' }, pass: [] },
    '2027-01-01T05:00:00.000Z',
  );
  assert.equal(lesson.skip.straddle, true);
  assert.equal(lesson.skip.stock, false);
  assert.match(lesson.rule, /Ruled out/i);
  assert.match(lesson.rule, /discover/i);
  assert.equal(lesson.confirmed, null);
});

test('kindFromIntent maps sleeves', () => {
  assert.equal(kindFromIntent({ action: 'straddle', right: 'STRADDLE' }), 'straddle');
  assert.equal(kindFromIntent({ action: 'buy', kind: 'stock' }), 'stock');
  assert.equal(kindFromIntent({ action: 'buy', kind: 'option', right: 'CE' }), 'option');
});

test('empty ledger is discover-test-confirm', () => {
  const lesson = learnLesson({}, { positions: [] }, { marketMove: { side: 'chop' }, pass: [] });
  assert.equal(lesson.id, 'discover-test-confirm');
  assert.equal(lesson.rule, DISCOVER_RULE);
});
