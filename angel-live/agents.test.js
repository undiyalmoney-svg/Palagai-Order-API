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

test('a losing trap skips trap and hunts the other rules', () => {
  const learned = agents.learnFromFill(agents.emptyLearn(), { rule: 'trap', signalT: '18:40' }, -12);
  assert.equal(learned.skipTrap, true);
  assert.equal(learned.skipPdhl, false);
  assert.equal(learned.sitToday, false);
  assert.equal(learned.losses.trap, 1);
  const win = agents.learnFromFill(learned, { rule: 'trap', signalT: '11:15', side: 'S' }, 20);
  assert.equal(win.book.trap.netPts, 8);
  assert.equal(win.skipTrap, false);
  assert.equal(win.wins.trap, 1);
});

test('if every rule is skipped, the next day retries the least-damaging one', () => {
  const dead = agents.normalizeLearn({
    skipPdhl: true,
    skipOrFade: true,
    skipTrap: true,
    book: {
      pdhl: { wins: 0, losses: 2, netPts: -40 },
      orb: { wins: 0, losses: 1, netPts: -10 },
      trap: { wins: 0, losses: 3, netPts: -60 },
    },
  });
  const rolled = agents.rollLearn(dead, '2026-12-08', '2026-12-09');
  assert.equal(rolled.sitToday, false);
  assert.equal(rolled.skipOrFade, false);
  assert.equal(rolled.skipPdhl, true);
  assert.equal(rolled.skipTrap, true);
});

test('a CE loss skips longs and still takes a PE short', () => {
  const lost = agents.learnFromFill(
    agents.emptyLearn(),
    { rule: 'pdhl', signalT: '10:10', side: 'L', instrument: 'CRUDEOILM16DEC267300CE' },
    -5,
  );
  assert.equal(lost.sitToday, false);
  assert.equal(lost.skipLong, true);
  assert.equal(lost.skipShort, false);
  assert.equal(lost.skipPdhl, true);
  assert.match(lost.lastChange, /Hunt PE/);
  assert.match(agents.improveLine(lost), /hunt PE/i);
  const sameLong = agents.debate({
    found: { action: 'enter', side: 'L', rule: 'pdhl', signalT: '11:50' },
    learn: lost,
    barMin: 11 * 60 + 50,
    cashOk: true,
    dayNetPts: -5,
    dayNetRs: -514,
    tradesToday: 10,
  });
  assert.equal(sameLong.skeptic.veto, true);
  assert.equal(sameLong.judge.enter, false);
  const pe = agents.debate({
    found: { action: 'enter', side: 'S', rule: 'trap', signalT: '16:05' },
    learn: lost,
    barMin: 16 * 60 + 5,
    cashOk: true,
    dayNetPts: -5,
    dayNetRs: -514,
    tradesToday: 10,
  });
  assert.equal(pe.skeptic.veto, false);
  assert.equal(pe.judge.enter, true);
  assert.match(pe.scout.why, /short on trap/);
  const pdhlPe = agents.debate({
    found: { action: 'enter', side: 'S', rule: 'pdhl', signalT: '18:25' },
    learn: lost,
    barMin: 18 * 60 + 25,
    cashOk: true,
    dayNetPts: -5,
    tradesToday: 10,
  });
  assert.equal(pdhlPe.skeptic.veto, false);
  assert.equal(pdhlPe.judge.enter, true);
  const pathPe = agents.debate({
    found: { action: 'enter', side: 'S', rule: 'path', signalT: '18:25' },
    learn: lost,
    barMin: 18 * 60 + 25,
    cashOk: true,
    dayNetPts: -5,
    tradesToday: 10,
  });
  assert.equal(pathPe.judge.enter, true);
  assert.match(pathPe.scout.why, /short on path/);
  const ceTrend = agents.debate({
    found: {
      action: 'enter',
      side: 'L',
      rule: 'path',
      signalT: '18:55',
      path: { dir: 1, mode: 'trend', net: 14, why: 'Tape +14 pts. Path is CE.' },
    },
    learn: lost,
    barMin: 18 * 60 + 55,
    cashOk: true,
    dayNetPts: -5,
    tradesToday: 10,
  });
  assert.equal(ceTrend.skeptic.veto, false);
  assert.equal(ceTrend.judge.enter, true);
});

test('a loss skips that rule and still hunts the others', () => {
  const lost = agents.learnFromFill(agents.emptyLearn(), { rule: 'trap', signalT: '11:10' }, -12);
  assert.equal(lost.sitToday, false);
  assert.equal(lost.skipTrap, true);
  assert.match(lost.lastChange, /Hunt CE/);
  const hunt = agents.debate({
    found: { action: 'enter', side: 'L', rule: 'pdhl', signalT: '11:20' },
    learn: lost,
    barMin: 11 * 60 + 20,
    cashOk: true,
    dayNetPts: -12,
    tradesToday: 1,
  });
  assert.equal(hunt.skeptic.veto, false);
  assert.equal(hunt.judge.enter, true);
  const sameRule = agents.debate({
    found: { action: 'enter', side: 'S', rule: 'trap', signalT: '18:40' },
    learn: lost,
    barMin: 18 * 60 + 40,
    cashOk: true,
    dayNetPts: -12,
    tradesToday: 1,
  });
  assert.equal(sameRule.skeptic.veto, true);
  assert.equal(sameRule.judge.enter, false);

  let book = agents.emptyLearn();
  book = agents.learnFromFill(book, { rule: 'pdhl', signalT: '10:10' }, 8);
  book = agents.learnFromFill(book, { rule: 'orb', signalT: '11:10' }, -5);
  assert.equal(agents.bestRule(book), 'pdhl');
  assert.deepEqual(book.order[0], 'pdhl');
  assert.match(agents.improveLine(book), /Prefer PDHL/);
});

test('Prefer PDHL copy is one line and does not dump a float', () => {
  const won = agents.learnFromFill(agents.emptyLearn(), { rule: 'pdhl', signalT: '16:05' }, 4.349999999999994);
  assert.match(won.lastChange, /PDHL won \+4\.3/);
  assert.doesNotMatch(won.lastChange, /4\.349999/);
  const line = agents.improveLine(won);
  assert.equal(line, 'Prefer PDHL (net +4.3).');
  assert.doesNotMatch(line, /Prefer it/);
});

test('Scout, Skeptic, and Judge debate flatten; smell can wait, scratch and SL cannot', () => {
  const fill = { entry: 150, stop: 130, target: 175, rule: 'orb' };
  const hold = agents.debateExit({
    fill,
    lastPx: 148,
    decision: { action: 'hold' },
    learn: agents.emptyLearn(),
  });
  assert.equal(hold.phase, 'exit');
  assert.equal(hold.scout.flatten, false);
  assert.equal(hold.judge.flatten, false);
  assert.match(hold.scout.why, /Hold 1 lot/);
  assert.match(hold.judge.why, /Hold/);

  const smell = agents.debateExit({
    fill,
    lastPx: 148,
    decision: { action: 'flatten', reason: 'SMELL' },
    learn: agents.emptyLearn(),
  });
  assert.equal(smell.scout.flatten, true);
  assert.equal(smell.skeptic.veto, true);
  assert.equal(smell.judge.flatten, false);
  assert.match(smell.skeptic.why[0], /noise/);

  const scratch = agents.debateExit({
    fill,
    lastPx: 140,
    decision: { action: 'flatten', reason: 'SCRATCH' },
    learn: agents.emptyLearn(),
  });
  assert.equal(scratch.skeptic.veto, false);
  assert.equal(scratch.judge.flatten, true);
  assert.match(scratch.judge.why, /SCRATCH/);

  const sl = agents.debateExit({
    fill,
    lastPx: 128,
    decision: { action: 'flatten', reason: 'SL' },
    learn: agents.emptyLearn(),
  });
  assert.equal(sl.judge.flatten, true);
  assert.match(sl.judge.why, /SL hit/);

  const eod = agents.debateExit({
    fill,
    lastPx: 148,
    decision: { action: 'flatten', reason: 'EOD' },
    learn: agents.emptyLearn(),
  });
  assert.equal(eod.judge.flatten, true);
  assert.match(eod.scout.why, /23:10/);
});

test('Path and Pay skip a chop PDHL and still take a PE fade', () => {
  const chop = agents.debate({
    found: {
      action: 'enter',
      side: 'L',
      rule: 'pdhl',
      signalT: '11:50',
      path: { dir: 0, mode: 'chop', net: 3, why: 'Tape chop +3 pts. Wait for a CE/PE path that can pay.' },
    },
    learn: agents.emptyLearn(),
    barMin: 11 * 60 + 50,
    cashOk: true,
    dayNetPts: 0,
    tradesToday: 0,
  });
  assert.equal(chop.path.mode, 'chop');
  assert.equal(chop.pay.ok, false);
  assert.equal(chop.judge.enter, false);
  assert.match(chop.pay.why, /fees|chop/i);

  const pe = agents.debate({
    found: {
      action: 'enter',
      side: 'S',
      rule: 'trap',
      signalT: '16:05',
      path: { dir: -1, mode: 'trend', net: -18, why: 'Tape −18 pts. Path is PE.' },
    },
    learn: agents.learnFromFill(
      agents.emptyLearn(),
      { rule: 'pdhl', signalT: '10:10', side: 'L', instrument: 'CRUDEOILM16DEC267300CE' },
      -5,
    ),
    barMin: 16 * 60 + 5,
    cashOk: true,
    dayNetPts: -5,
    tradesToday: 1,
  });
  assert.equal(pe.path.dir, -1);
  assert.equal(pe.pay.ok, true);
  assert.equal(pe.skeptic.veto, false);
  assert.equal(pe.judge.enter, true);
  assert.match(pe.scout.why, /short on trap/);
});

test('after a scratch the three agents stay on flatten, not a fake new entry', () => {
  const learned = agents.learnFromFill(agents.emptyLearn(), { rule: 'orb', signalT: '14:50' }, -10);
  const after = agents.debateAfterExit({
    learn: learned,
    lastExit: { reason: 'SCRATCH', pts: -10, rule: 'orb', signalT: '14:50' },
  });
  assert.equal(after.phase, 'exit');
  assert.equal(after.judge.flatten, true);
  assert.equal(after.judge.enter, false);
  assert.match(after.scout.why, /SCRATCH -10/);
  assert.match(after.scout.why, /1 lot is out/);
  assert.match(after.skeptic.why[0], /Hunt the next 5m close/);
  assert.match(after.judge.why, /Flatten done/);
});
