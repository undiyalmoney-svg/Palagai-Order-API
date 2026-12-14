/**
 * Crude Mini daily-min scalp.
 *
 * Hunt every closed 5m bar 10:00–23:00 IST (CRUDEOILM, ₹50/RT, 1 lot ₹10/pt):
 *   Path reads the last 5m bars first. CE only on a real up tape, PE only on a real down tape.
 *   When Path names a side, trade it on the next impulse bar — do not sit waiting for trap/OR.
 *   Skip only the losing CE/PE side, not the whole rule. PDHL shorts still hunt after CE PDHL lost.
 *   Long buys CE, short buys PE. Exit FUT +25 / −10 scratch / −20 SL, else 23:10.
 *   Up to 25 fills. No day sit.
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
  pathLookback: 6,
  pathPts: 12,
  impulsePts: 6,
  huntImpulsePts: 3,
  strongPts: 40,
  rupeesPerPoint: 10,
  chargeRs: 50,
  qty: 1,
  tickSize: 1,
};

const ENGINE_VERSION = '1.3.200-trade';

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
  if (!(pdh > 0) || !(pdl > 0)) return 0;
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

function barBody(bar) {
  return Number(bar?.c) - Number(bar?.o);
}

function impulseOk(dir, bar, min = DNA.impulsePts) {
  const body = barBody(bar);
  if (!Number.isFinite(body)) return false;
  if (dir === 1) return body >= min;
  if (dir === -1) return body <= -min;
  return false;
}

function lastNet(bars, n = 3) {
  const slice = (bars || []).slice(-n);
  if (slice.length < 2) return 0;
  return slice[slice.length - 1].c - slice[0].c;
}

function priorNet(bars) {
  const slice = (bars || []).slice(-(DNA.pathLookback || 6));
  const prior = slice.slice(0, -1);
  if (prior.length < 2) return 0;
  return prior[prior.length - 1].c - prior[0].c;
}

function dirBlocked(dir, learn = {}) {
  if (dir === 1 && learn.skipLong === true) return true;
  if (dir === -1 && learn.skipShort === true) return true;
  return false;
}

function continuationOk(dir, bars) {
  const slice = sessionBars(bars).slice(-(DNA.pathLookback || 6));
  if (!slice.length) return true;
  const last = slice[slice.length - 1];
  if (!impulseOk(dir, last)) return false;
  const net = lastNet(slice, Math.min(3, slice.length));
  if (dir === 1) return net >= DNA.pathPts;
  if (dir === -1) return net <= -DNA.pathPts;
  return false;
}

function fadeOk(dir, bars) {
  const slice = sessionBars(bars).slice(-(DNA.pathLookback || 6));
  if (!slice.length) return true;
  const last = slice[slice.length - 1];
  if (!impulseOk(dir, last)) return false;
  const prior = priorNet(slice);
  if (dir === -1 && prior >= DNA.strongPts) return false;
  if (dir === 1 && prior <= -DNA.strongPts) return false;
  return true;
}

function setupAllows(rule, dir, bars, learn = {}) {
  if (!dir) return false;
  if (dirBlocked(dir, learn)) return false;
  if (ruleSkipped(rule, dir, learn)) return false;
  if (rule === 'pdhl') return continuationOk(dir, bars);
  if (rule === 'path') return impulseOk(dir, (bars || []).slice(-1)[0]);
  return fadeOk(dir, bars);
}

function ruleSkipped(rule, dir, learn = {}) {
  if (!dir) return true;
  if (rule === 'pdhl' && learn.skipPdhl) {
    if (learn.skipLong && dir === -1) return false;
    if (learn.skipShort && dir === 1) return false;
    return true;
  }
  if (rule === 'orb' && learn.skipOrFade) {
    if (learn.skipLong && dir === -1) return false;
    if (learn.skipShort && dir === 1) return false;
    return true;
  }
  if (rule === 'trap' && learn.skipTrap) {
    if (learn.skipLong && dir === -1) return false;
    if (learn.skipShort && dir === 1) return false;
    return true;
  }
  return false;
}

function followPath(bars, learn = {}) {
  const path = tapePath(bars, learn);
  if (!path.dir || path.mode === 'chop') return { dir: 0, rule: null };
  const last = (bars || []).slice(-1)[0];
  if (path.mode === 'trend') {
    if (!impulseOk(path.dir, last, DNA.impulsePts)) return { dir: 0, rule: null };
    return { dir: path.dir, rule: 'path' };
  }
  if (dirBlocked(path.dir, learn)) return { dir: 0, rule: null };
  if (!impulseOk(path.dir, last, DNA.huntImpulsePts || 3)) return { dir: 0, rule: null };
  return { dir: path.dir, rule: 'path' };
}

function sessionBars(bars) {
  const rows = bars || [];
  const day = rows.length ? rows[rows.length - 1].day : null;
  return day ? rows.filter((b) => b.day === day) : rows;
}

function tapePath(bars, learn = {}) {
  const slice = sessionBars(bars).slice(-(DNA.pathLookback || 6));
  if (slice.length < 2) {
    if (learn.skipLong) return { dir: -1, mode: 'book', net: 0, why: 'CE lost. Hunt a PE path that can pay.' };
    if (learn.skipShort) return { dir: 1, mode: 'book', net: 0, why: 'PE lost. Hunt a CE path that can pay.' };
    return { dir: 0, mode: 'chop', net: 0, why: 'Need 5m bars to pick CE or PE.' };
  }
  const net = lastNet(slice, Math.min(3, slice.length));
  const last = slice[slice.length - 1];
  if (net >= DNA.pathPts && impulseOk(1, last)) {
    return { dir: 1, mode: 'trend', net, why: `Tape +${Math.round(net)} pts. Path is CE.` };
  }
  if (net <= -DNA.pathPts && impulseOk(-1, last)) {
    return { dir: -1, mode: 'trend', net, why: `Tape ${Math.round(net)} pts. Path is PE.` };
  }
  if (learn.skipLong) {
    return { dir: -1, mode: 'fade', net, why: 'CE lost. Hunt PE on the next down 5m close.' };
  }
  if (learn.skipShort) {
    return { dir: 1, mode: 'fade', net, why: 'PE lost. Hunt CE on the next up 5m close.' };
  }
  const signed = net > 0 ? `+${Math.round(net)}` : `${Math.round(net)}`;
  return { dir: 0, mode: 'chop', net, why: `Tape chop ${signed} pts. Wait for a CE/PE path that can pay.` };
}

function entryRule(close, open, high, low, pdh, pdl, orHigh, orLow, swingHigh, swingLow, barMin, learn = {}, bars = []) {
  const follow = followPath(bars, learn);
  if (follow.dir) return follow;
  const order = Array.isArray(learn.order) && learn.order.length ? learn.order : ['pdhl', 'orb', 'trap'];
  for (const rule of order) {
    if (rule === 'pdhl') {
      const pdhl = skipWildPrevDay(pdh, pdl) ? 0 : pdhlDir(close, open, pdh, pdl);
      if (setupAllows('pdhl', pdhl, bars, learn)) return { dir: pdhl, rule: 'pdhl' };
    }
    if (rule === 'orb') {
      const orb = orbFadeDir(close, open, high, low, orHigh, orLow, barMin);
      if (setupAllows('orb', orb, bars, learn)) return { dir: orb, rule: 'orb' };
    }
    if (rule === 'trap') {
      const trap = trapDir(close, open, high, low, swingHigh, swingLow);
      if (setupAllows('trap', trap, bars, learn)) return { dir: trap, rule: 'trap' };
    }
  }
  return { dir: 0, rule: null };
}

function entryDir(close, open, high, low, pdh, pdl, orHigh, orLow, swingHigh, swingLow, barMin, learn = {}, bars = []) {
  return entryRule(close, open, high, low, pdh, pdl, orHigh, orLow, swingHigh, swingLow, barMin, learn, bars).dir;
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
  impulseOk,
  continuationOk,
  fadeOk,
  setupAllows,
  ruleSkipped,
  followPath,
  tapePath,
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
