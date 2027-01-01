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

test('tested rows infer kind from the strategy id when the ledger left it blank', () => {
  const rows = store.testedRows({
    'TRENT-stock-PE': { trades: 1, wins: 1, netRs: 114 },
    'AXISBANK-strangle': { trades: 1, wins: 1, netRs: 778.99 },
    'POWERGRID-straddle': { trades: 1, wins: 0, netRs: -141.25 },
  });
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
  assert.equal(byId['TRENT-stock-PE'].kind, 'stock');
  assert.equal(byId['TRENT-stock-PE'].title, 'TRENT');
  assert.equal(byId['AXISBANK-strangle'].kind, 'strangle');
  assert.equal(byId['POWERGRID-straddle'].kind, 'straddle');
});

test('upcoming plans include unused tape names, not only lab ranked', () => {
  const state = store.empty();
  state.stats = {
    'RELIANCE-stock-CE': { trades: 1, wins: 1, netRs: 40, kind: 'stock', title: 'RELIANCE EQ' },
  };
  state.paper.positions = [{ strategyId: 'TITAN-stock-CE', symbol: 'TITAN', kind: 'stock' }];
  state.tapeIdeas = [
    { id: 'RELIANCE-stock-CE', title: 'RELIANCE EQ', sleeve: 'NSE' },
    { id: 'TITAN-stock-CE', title: 'TITAN EQ', sleeve: 'NSE' },
    { id: 'SUNPHARMA-stock-CE', title: 'SUNPHARMA EQ', sleeve: 'NSE', symbol: 'SUNPHARMA' },
  ];
  const view = store.publicView(state);
  assert.equal(view.plans.length, 1);
  assert.equal(view.plans[0].id, 'SUNPHARMA-stock-CE');
  assert.equal(view.plans[0].kind, 'stock');
});
