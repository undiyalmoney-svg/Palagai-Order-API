'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const store = require('./research-store');

test('public view lists closed tests and upcoming plans', () => {
  const state = store.empty();
  state.stats = {
    'RELIANCE-stock': {
      trades: 2,
      wins: 2,
      losses: 0,
      netRs: 420,
      chargesRs: 12,
      kind: 'stock',
      title: 'RELIANCE',
    },
  };
  state.lab = {
    ranked: [
      {
        id: 'AXISBANK-strangle',
        title: 'AXISBANK strangle',
        kind: 'strangle',
        expectedNetRs: 700,
        chargesRs: 90,
        hourMovePct: 1.1,
        hourSide: 'up',
        long: true,
        chargesEat: false,
      },
      {
        id: 'RELIANCE-stock',
        title: 'RELIANCE',
        kind: 'stock',
        long: true,
        chargesEat: false,
      },
    ],
  };
  const view = store.publicView(state);
  assert.equal(view.tested[0].title, 'RELIANCE');
  assert.equal(view.tested[0].netRs, 420);
  assert.equal(view.plans.length, 1);
  assert.equal(view.plans[0].id, 'AXISBANK-strangle');
  assert.equal(view.plans[0].expectedNetRs, 700);
});
