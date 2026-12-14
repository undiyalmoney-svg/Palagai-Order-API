/**
 * Daily-min Crude Mini scan on closed 5-minute bars.
 * PDHL, 10:00–11:00 OR fade, or 6-bar trap. Signal 10:00–23:00, confirm, flatten 23:10.
 */
'use strict';

const { minutesOfDay, sessionDate } = require('../research/time');
const {
  DNA,
  toMin,
  entryRule,
  confirmDir,
  tapePath,
  weekShouldStandDown,
  dayStandDown,
  shouldScratch,
  smellAgainst,
} = require('./dna');

function barClock(iso) {
  const m = minutesOfDay(iso);
  const hh = String(Math.floor(m / 60)).padStart(2, '0');
  const mm = String(m % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function barsFromKite(rows) {
  return (rows || [])
    .map((r) => ({
      t: barClock(r.date),
      day: sessionDate(r.date),
      o: Number(r.open),
      h: Number(r.high),
      l: Number(r.low),
      c: Number(r.close),
      v: Number(r.volume) || 0,
    }))
    .filter((b) => b.day && Number.isFinite(b.o) && Number.isFinite(b.c));
}

function closedBars(bars, now) {
  const nowMin = minutesOfDay(now);
  const day = sessionDate(now);
  return (bars || []).filter((b) => {
    if (b.day < day) return true;
    if (b.day > day) return false;
    return toMin(b.t) + 5 <= nowMin;
  });
}

function prevSessionHl(bars, day) {
  const days = [...new Set((bars || []).map((b) => b.day).filter((d) => d && d < day))].sort();
  const prev = days[days.length - 1];
  if (!prev) return null;
  const subset = bars.filter((b) => b.day === prev);
  if (!subset.length) return null;
  return {
    day: prev,
    high: Math.max(...subset.map((b) => b.h)),
    low: Math.min(...subset.map((b) => b.l)),
  };
}

function inEntryWindow(now) {
  const m = minutesOfDay(now);
  return m >= toMin(DNA.entryStart) && m <= toMin(DNA.entryEnd);
}

function pastFlatten(now) {
  return minutesOfDay(now) >= toMin(DNA.flatten);
}

function levels(side, fillPx) {
  const dir = side === 'S' ? -1 : 1;
  const fill = Number(fillPx);
  if (!(fill > 0)) return null;
  return {
    stopPx: fill - dir * DNA.stopPts,
    targetPx: fill + dir * DNA.targetPts,
    scratchPx: DNA.scratchPts > 0 ? fill - dir * DNA.scratchPts : null,
  };
}

function decideExit({ fill, lastPx, now, smellBar = null, futLast = null }) {
  if (!fill) return { action: 'flat' };
  if (pastFlatten(now)) return { action: 'flatten', reason: 'EOD' };
  const last = Number(lastPx);
  const futPx = Number(futLast);
  const futEntry = Number(fill.futEntry);
  if (futEntry > 0 && futPx > 0) {
    const dir = fill.side === 'S' ? -1 : 1;
    const pts = dir * (futPx - futEntry);
    if (pts <= -DNA.stopPts) return { action: 'flatten', reason: 'SL' };
    if (pts <= -DNA.scratchPts) return { action: 'flatten', reason: 'SCRATCH' };
    if (pts >= DNA.targetPts) return { action: 'flatten', reason: 'TARGET' };
    if (last > 0 && last >= Number(fill.target)) {
      return { action: 'flatten', reason: 'TARGET' };
    }
    if (last > 0 && last <= Math.max(1, Number(fill.entry) - DNA.stopPts)) {
      return { action: 'flatten', reason: 'SL' };
    }
    if (DNA.smellFirstBar && smellBar && smellAgainst(fill.side, futEntry, smellBar.close)) {
      return { action: 'flatten', reason: 'SMELL' };
    }
    return { action: 'hold' };
  }
  if (!(last > 0)) return { action: 'hold' };
  if (shouldScratch('L', fill.entry, last)) {
    return { action: 'flatten', reason: 'SCRATCH' };
  }
  if (DNA.smellFirstBar && smellBar && smellAgainst(fill.side || 'L', fill.entry, smellBar.close)) {
    return { action: 'flatten', reason: 'SMELL' };
  }
  const stop = Number(fill.stop);
  const target = Number(fill.target);
  if (stop > 0 && last <= stop) return { action: 'flatten', reason: 'SL' };
  if (target > 0 && last >= target) return { action: 'flatten', reason: 'TARGET' };
  return { action: 'hold' };
}

/** First closed 5m bar whose clock is after the confirm/fill bar. */
function sessionOr(bars) {
  const subset = (bars || []).filter((b) => {
    const m = toMin(b.t);
    return m >= toMin(DNA.orStart) && m <= toMin(DNA.orEnd);
  });
  if (!subset.length) return null;
  return { high: Math.max(...subset.map((b) => b.h)), low: Math.min(...subset.map((b) => b.l)) };
}

function swingHL(bars, lastT, lb = DNA.trapLookback) {
  const prior = (bars || []).filter((b) => toMin(b.t) < toMin(lastT));
  const slice = prior.slice(-Number(lb) || 6);
  if (slice.length < 3) return null;
  return { high: Math.max(...slice.map((b) => b.h)), low: Math.min(...slice.map((b) => b.l)) };
}

function firstBarAfter(bars, day, confirmT) {
  if (!confirmT) return null;
  const start = toMin(confirmT);
  const same = (bars || []).filter((b) => b.day === day && toMin(b.t) > start);
  same.sort((a, b) => toMin(a.t) - toMin(b.t));
  return same[0] || null;
}

function nextAction({
  bars,
  now,
  pending = null,
  tradesToday = 0,
  dayNetPts = 0,
  dayNetRs = null,
  weekNetPts = 0,
  fill = null,
  learn = {},
  sitToday = false,
  consecutiveLosses = 0,
} = {}) {
  if (fill) return { action: 'in-trade', message: 'Open fill — no new entry.' };
  if (weekShouldStandDown(weekNetPts)) {
    return { action: 'week-lock', message: `Week locked at +${DNA.weekLockPts} pts. Sitting out.` };
  }
  const cap = dayStandDown({
    dayNetPts,
    tradesToday,
    dayNetRs,
    sitToday: sitToday === true || learn?.sitToday === true,
    consecutiveLosses: consecutiveLosses || Number(learn?.consecutiveLosses) || 0,
  });
  if (cap.sit) {
    return { action: 'day-cap', message: cap.why };
  }
  if (pastFlatten(now)) {
    return {
      action: 'outside',
      message: `MCX closed ${DNA.flatten} IST. Armed for ${DNA.entryStart} IST. Day P&L stays on the Now card.`,
    };
  }

  const day = sessionDate(now);
  const closed = closedBars(bars, now).filter((b) => b.day === day);
  const hl = prevSessionHl(bars, day);
  if (!hl) {
    const earlyOr = sessionOr(closed);
    if (!earlyOr) return { action: 'no-prev', message: 'Waiting for yesterday’s high and low.' };
  }

  if (pending && pending.signalT) {
    const path = tapePath(closed, learn);
    const next = closed.find((b) => toMin(b.t) > toMin(pending.signalT));
    if (!next) {
      return { action: 'wait-confirm', pending, prev: hl, path, message: `Confirming ${pending.signalT}.` };
    }
    const dir = pending.dir === -1 || pending.dir === 'S' ? -1 : 1;
    if (!confirmDir(dir, pending.sig, next.o, next.c)) {
      return {
        action: 'reject-confirm',
        pending: null,
        prev: hl,
        path,
        message: `Confirm failed on ${next.t}.`,
      };
    }
    const side = dir === -1 ? 'S' : 'L';
    const fillPx = Number(next.o) > 0 ? Number(next.o) : Number(next.c);
    const lv = levels(side, fillPx);
    if (!lv) return { action: 'waiting', pending: null, prev: hl, path, message: 'Could not size the fill.' };
    return {
      action: 'enter',
      pending: null,
      side,
      rule: pending.rule || null,
      fillPx,
      stopPx: lv.stopPx,
      targetPx: lv.targetPx,
      signalT: pending.signalT,
      confirmT: next.t,
      prev: hl,
      path,
      message: `Confirm ${next.t} · ${side === 'S' ? 'short' : 'long'} @ ${fillPx}`,
    };
  }

  if (!inEntryWindow(now) && !(closed.length && toMin(closed[closed.length - 1].t) >= toMin(DNA.entryStart))) {
    return { action: 'outside', prev: hl, message: `Armed. Entries ${DNA.entryStart}–${DNA.entryEnd} IST.` };
  }

  const last = closed.filter((b) => {
    const m = toMin(b.t);
    return m >= toMin(DNA.entryStart) && m <= toMin(DNA.entryEnd);
  }).pop();
  if (!last) return { action: 'waiting', prev: hl, message: 'Waiting for a closed 5-minute bar.' };

  const untilLast = closed.filter((b) => toMin(b.t) <= toMin(last.t));
  const path = tapePath(untilLast, learn);
  const orb = sessionOr(closed);
  const swing = swingHL(closed, last.t);
  const hit = entryRule(
    last.c,
    last.o,
    last.h,
    last.l,
    hl?.high || 0,
    hl?.low || 0,
    orb?.high || 0,
    orb?.low || 0,
    swing?.high || 0,
    swing?.low || 0,
    toMin(last.t),
    learn,
    untilLast,
  );
  if (!hit.dir) {
    return {
      action: 'waiting',
      prev: hl,
      lastT: last.t,
      path,
      message: path.dir
        ? `Checked ${last.t}. Path is ${path.dir === 1 ? 'CE' : 'PE'}. Next ${path.dir === 1 ? 'up' : 'down'} 5m close buys ${path.dir === 1 ? 'CE' : 'PE'}.`
        : `Checked ${last.t}. ${path.why}`,
    };
  }
  if (DNA.confirm) {
    return {
      action: 'pending',
      pending: { dir: hit.dir, sig: last.c, signalT: last.t, rule: hit.rule },
      prev: hl,
      rule: hit.rule,
      path,
      message: `Daily-min ${hit.dir === 1 ? 'long' : 'short'} ${hit.rule} at ${last.t} — waiting next bar confirm.`,
    };
  }
  const side = hit.dir === -1 ? 'S' : 'L';
  const lv = levels(side, last.c);
  return {
    action: 'enter',
    side,
    rule: hit.rule,
    fillPx: last.c,
    stopPx: lv.stopPx,
    targetPx: lv.targetPx,
    signalT: last.t,
    confirmT: last.t,
    prev: hl,
    path,
    message: `Daily-min ${side === 'S' ? 'short' : 'long'} ${hit.rule} @ ${last.c}`,
  };
}

module.exports = {
  barsFromKite,
  closedBars,
  prevSessionHl,
  sessionOr,
  swingHL,
  inEntryWindow,
  pastFlatten,
  levels,
  decideExit,
  firstBarAfter,
  nextAction,
  tapePath,
};
