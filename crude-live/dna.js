/**
 * Crude Mini daily-min scalp.
 *
 * Hunt every closed 5m bar 10:00–23:00 IST (CRUDEOILM, ₹50/RT, 1 lot ₹10/pt):
 *   PDHL + 10:00–11:00 OR fade + 6-bar trap. Next-bar confirm = close still in the signal direction.
 *   Long buys 1 lot CE, short buys 1 lot PE. Exit on FUT +25 / −10 scratch / −20 SL, else 23:10.
 *   Up to 25 fills. No day sit. Skip the losing rule and that CE/PE side; hunt the other side.
 *   14 Dec 2026: 10 CE longs, ~−₹514 after fees — next hunt is PE, not sit.
 *   Not a guaranteed daily ₹500.
 */
'use strict';

const DNA = {
  profileId: 'daily-min-sc10',
  entryStart: '10:00',
  entryEnd: '23:00',
  flatten: '23:10',
  orStart: '10:00',
  orEnd: '11:00',
  stopPts: 20,
  scratchPts: 10,
  smellFirstBar: true,
  targetPts: 25,
  dayLockPts: 0,
  dayLossPts: 80,
  dayLossRs: 0,
  dayLockRs: 0,
  maxTrades: 25,
  maxConsecutiveLosses: 0,
  firstWin: false,
  confirm: true,
  emaFilter: false,
  maxPrevDayRangePts: 400,
  weekLockPts: 0,
  weekLossPts: 0,
  sitAfterRedDay: false,
  trapPiercePts: 8,
  trapLookback: 6,
  orMinWidthPts: 12,
  orMaxWidthPts: 220,
  rupeesPerPoint: 10,
  chargeRs: 50,
  qty: 1,
  tickSize: 1,
};

const ENGINE_VERSION = '1.3.197-hunt';

function toMin(hhmm) {
  const [h, m] = String(hhmm || '').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function weekMonday(day) {
  const [y, m, d] = String(day).split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  const wd = dt.getUTCDay();
  const back = wd === 0 ? 6 : wd - 1;
  dt.setUTCDate(dt.getUTCDate() - back);
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function weekShouldStandDown(
  weekNetPts,
  lockPts = DNA.weekLockPts,
  lossPts = DNA.weekLossPts,
) {
  if (lockPts > 0 && weekNetPts >= lockPts) return true;
  if (lossPts > 0 && weekNetPts <= -lossPts) return true;
  return false;
}

function prevDayRangePts(high, low) {
  if (!(high > 0) || !(low > 0) || high < low) return 0;
  return high - low;
}

function skipWildPrevDay(high, low, maxRange = DNA.maxPrevDayRangePts) {
  return prevDayRangePts(high, low) > maxRange;
}

function pdhlDir(close, open, pdh, pdl) {
  if (close > pdh && close > open) return 1;
  if (close < pdl && close < open) return -1;
  return 0;
}

function orbFadeDir(
  close,
  open,
  high,
  low,
  orHigh,
  orLow,
  barMin,
  orEndMin = toMin(DNA.orEnd),
  minW = DNA.orMinWidthPts,
  maxW = DNA.orMaxWidthPts,
) {
  if (barMin <= orEndMin) return 0;
  const width = orHigh - orLow;
  if (!(width >= minW) || width > maxW) return 0;
  if (high > orHigh && close < orHigh && close < open) return -1;
  if (low < orLow && close > orLow && close > open) return 1;
  return 0;
}

function trapDir(close, open, high, low, swingHigh, swingLow, pierce = DNA.trapPiercePts) {
  if (!(swingHigh > 0) || !(swingLow > 0)) return 0;
  if (low < swingLow - pierce && close > swingLow && close > open) return 1;
  if (high > swingHigh + pierce && close < swingHigh && close < open) return -1;
  return 0;
}

function entryRule(close, open, high, low, pdh, pdl, orHigh, orLow, swingHigh, swingLow, barMin, learn = {}) {
  const order = Array.isArray(learn.order) && learn.order.length ? learn.order : ['pdhl', 'orb', 'trap'];
  for (const rule of order) {
    if (rule === 'pdhl' && !learn.skipPdhl) {
      const pdhl = skipWildPrevDay(pdh, pdl) ? 0 : pdhlDir(close, open, pdh, pdl);
      if (pdhl) return { dir: pdhl, rule: 'pdhl' };
    }
    if (rule === 'orb' && !learn.skipOrFade) {
      const orb = orbFadeDir(close, open, high, low, orHigh, orLow, barMin);
      if (orb) return { dir: orb, rule: 'orb' };
    }
    if (rule === 'trap' && !learn.skipTrap) {
      const trap = trapDir(close, open, high, low, swingHigh, swingLow);
      if (trap) return { dir: trap, rule: 'trap' };
    }
  }
  return { dir: 0, rule: null };
}

function entryDir(close, open, high, low, pdh, pdl, orHigh, orLow, swingHigh, swingLow, barMin, learn = {}) {
  return entryRule(close, open, high, low, pdh, pdl, orHigh, orLow, swingHigh, swingLow, barMin, learn).dir;
}

function confirmDir(dir, signalClose, nextOpen, nextClose) {
  if (dir === 1) return nextClose > signalClose;
  return nextClose < signalClose;
}

function adversePts(side, entry, last) {
  const e = Number(entry);
  const px = Number(last);
  if (!(e > 0) || !(px > 0)) return 0;
  return side === 'S' ? px - e : e - px;
}

function shouldScratch(side, entry, last, scratch = DNA.scratchPts) {
  return scratch > 0 && adversePts(side, entry, last) >= scratch;
}

function smellAgainst(side, entry, barClose) {
  const e = Number(entry);
  const cl = Number(barClose);
  if (!(e > 0) || !(cl > 0)) return false;
  return side === 'S' ? cl > e : cl < e;
}

function rsLabel(n) {
  const x = Math.round(Number(n) || 0);
  if (x > 0) return `+₹${x}`;
  if (x < 0) return `−₹${Math.abs(x)}`;
  return '₹0';
}

function dayStandDown({
  dayNetPts = 0,
  tradesToday = 0,
} = {}) {
  if (tradesToday >= DNA.maxTrades) return { sit: true, why: `Max ${DNA.maxTrades} fills today.` };
  if (dayNetPts <= -DNA.dayLossPts) return { sit: true, why: 'Day loss cap.' };
  if (DNA.dayLockPts > 0 && dayNetPts >= DNA.dayLockPts) return { sit: true, why: 'Day locked green.' };
  if (DNA.firstWin && dayNetPts > 0) return { sit: true, why: 'Day already green.' };
  return { sit: false, why: null };
}

function dayShouldStandDown(dayNetPts, tradesToday, extra = {}) {
  return dayStandDown({ dayNetPts, tradesToday, ...extra }).sit;
}

module.exports = {
  DNA,
  ENGINE_VERSION,
  toMin,
  weekMonday,
  weekShouldStandDown,
  prevDayRangePts,
  skipWildPrevDay,
  pdhlDir,
  orbFadeDir,
  trapDir,
  entryRule,
  entryDir,
  confirmDir,
  adversePts,
  shouldScratch,
  smellAgainst,
  dayStandDown,
  dayShouldStandDown,
  rsLabel,
};
