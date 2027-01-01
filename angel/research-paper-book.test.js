'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const book = require('./research-paper-book');

test('close records kind and net so a sleeve can be confirmed', () => {
  const now = new Date('2027-01-01T04:00:00.000Z');
  const paper = book.applyIntent(
    book.emptyPaper(),
    { action: 'buy', strategyId: 'RELIANCE-stock-CE', symbol: 'RELIANCE', qty: 6, px: 1600, kind: 'stock', name: 'RELIANCE' },
    now,
  );
  const closed = book.closeExpired(paper, { RELIANCE: 1610 }, {}, new Date(now.getTime() + 61 * 60 * 1000));
  const row = closed.stats['RELIANCE-stock-CE'];
  assert.equal(row.kind, 'stock');
  assert.equal(row.title, 'RELIANCE');
  assert.equal(row.trades, 1);
  assert.ok(row.netRs > 0);
});

test('does not reopen a paper test after the 1h close', () => {
  const now = new Date('2027-01-01T04:00:00.000Z');
  let paper = book.applyIntent(
    book.emptyPaper(),
    { action: 'buy', strategyId: 'RELIANCE-stock-CE', symbol: 'RELIANCE', qty: 6, px: 1600, kind: 'stock' },
    now,
  );
  assert.equal(paper.positions.length, 1);
  const closed = book.closeExpired(paper, { RELIANCE: 1602 }, {}, new Date(now.getTime() + 61 * 60 * 1000));
  assert.equal(closed.paper.positions.length, 0);
  const again = book.applyIntent(
    closed.paper,
    { action: 'buy', strategyId: 'RELIANCE-stock-CE', symbol: 'RELIANCE', qty: 6, px: 1602, kind: 'stock' },
    now,
  );
  assert.equal(again.positions.length, 0);
});

test('closes an option whose last is not a premium', () => {
  const now = new Date();
  const paper = {
    ...book.emptyPaper(),
    positions: [
      {
        symbol: 'CRUDEOILM15JAN273250CE',
        kind: 'option',
        qty: 10,
        avg: 3964.35,
        strike: 3250,
        right: 'CE',
        strategyId: 'CRUDEOILM-cmdty-CE',
        openedAt: now.toISOString(),
      },
    ],
  };
  const closed = book.closeExpired(paper, { CRUDEOILM15JAN273250CE: 3964.35 }, {}, now);
  assert.equal(closed.paper.positions.length, 0);
  assert.match(closed.paper.fills.at(-1).note, /bad option quote/);
});

test('₹10,000 book refuses a stock buy that needs more than cash', () => {
  const paper = book.emptyPaper();
  assert.equal(paper.startRs, 10_000);
  const next = book.applyIntent(
    paper,
    { action: 'buy', strategyId: 'RELIANCE-stock-CE', symbol: 'RELIANCE', qty: 20, px: 1600, kind: 'stock' },
    new Date(),
  );
  assert.equal(next.positions.length, 0);
  assert.equal(next.cashRs, 10_000);
});

test('forced close still works when a reason is passed', () => {
  const now = new Date();
  const paper = book.applyIntent(
    book.emptyPaper(),
    { action: 'buy', strategyId: 'RELIANCE-stock-CE', symbol: 'RELIANCE', qty: 6, px: 1600, kind: 'stock' },
    now,
  );
  const closed = book.closeExpired(paper, { RELIANCE: 1600 }, {}, now, 'hunt — close unsound test');
  assert.equal(closed.paper.positions.length, 0);
  assert.match(closed.paper.fills.at(-1).note, /unsound/);
});
