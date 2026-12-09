'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const agents = require('./agents');

test('Judge only enters when Scout has a side and Skeptic does not veto', () => {
  const found = {
    action: 'enter',
    side: 'S',
    rule: 'trap',
    signalT: '18:40',
    message: 'Confirm 18:45 · short @ 5310',
  };
  const yes = agents.debate({ found, learn: agents.emptyLearn(), barMin: 18 * 60 + 45, cashOk: true, dayNetPts: 0, tradesToday: 0 });
  assert.match(yes.scout.why, /short on trap/);
  assert.equal(yes.skeptic.veto, false);
  assert.equal(yes.judge.enter, true);

  const skip = agents.debate({
    found,
    learn: { ...agents.emptyLearn(), skipTrap: true },
    barMin: 18 * 60 + 45,
    cashOk: true,
    dayNetPts: 0,
    tradesToday: 0,
  });
  assert.equal(skip.skeptic.veto, true);
  assert.match(skip.skeptic.why[0], /Trap lost/);
  assert.equal(skip.judge.enter, false);
});

test('a losing trap after 18:00 turns trap and late entries off', () => {
  const learned = agents.learnFromFill(agents.emptyLearn(), { rule: 'trap', signalT: '18:40' }, -12);
  assert.equal(learned.skipTrap, true);
  assert.equal(learned.skipAfter, '18:00');
  assert.equal(learned.losses.trap, 1);
  const win = agents.learnFromFill(learned, { rule: 'trap', signalT: '11:10' }, 8);
  assert.equal(win.skipTrap, false);
  assert.equal(win.wins.trap, 1);
});

test('if every rule is skipped, the next day tries again', () => {
  const dead = { ...agents.emptyLearn(), skipPdhl: true, skipOrFade: true, skipTrap: true };
  const rolled = agents.rollLearn(dead, '2026-12-08', '2026-12-09');
  assert.equal(rolled.skipTrap, false);
  assert.equal(rolled.skipPdhl, false);
});
