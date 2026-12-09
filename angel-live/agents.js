/**
 * Three live agents on Crude Mini. Scout proposes, Skeptic vetoes, Judge confirms.
 * Losses turn off the rule that just lost. Still 1 lot CE/PE, never the future.
 */
'use strict';

const { DNA, toMin } = require('../crude-live/dna');

const RULES = ['pdhl', 'orb', 'trap'];

function emptyLearn() {
  return {
    skipPdhl: false,
    skipOrFade: false,
    skipTrap: false,
    skipAfter: null,
    losses: { pdhl: 0, orb: 0, trap: 0 },
    wins: { pdhl: 0, orb: 0, trap: 0 },
  };
}

function normalizeLearn(raw) {
  const base = emptyLearn();
  if (!raw || typeof raw !== 'object') return base;
  return {
    skipPdhl: raw.skipPdhl === true,
    skipOrFade: raw.skipOrFade === true,
    skipTrap: raw.skipTrap === true,
    skipAfter: typeof raw.skipAfter === 'string' && /^\d{2}:\d{2}$/.test(raw.skipAfter) ? raw.skipAfter : null,
    losses: { ...base.losses, ...(raw.losses || {}) },
    wins: { ...base.wins, ...(raw.wins || {}) },
  };
}

function sideWord(dir) {
  return dir === -1 || dir === 'S' ? 'short' : 'long';
}

function ruleLabel(rule) {
  if (rule === 'pdhl') return 'PDHL';
  if (rule === 'orb') return 'OR fade';
  if (rule === 'trap') return 'trap';
  return rule || 'setup';
}

function scout(found) {
  const pending = found?.pending;
  const dir =
    pending?.dir === -1 || pending?.dir === 'S' || found?.side === 'S'
      ? -1
      : pending?.dir === 1 || pending?.dir === 'L' || found?.side === 'L'
        ? 1
        : 0;
  const rule = found?.rule || pending?.rule || null;
  const t = pending?.signalT || found?.signalT;
  if (dir && (found?.action === 'enter' || found?.action === 'pending' || found?.action === 'wait-confirm')) {
    return {
      dir,
      rule,
      why: `Take ${sideWord(dir)} on ${ruleLabel(rule)}${t ? ` at ${t}` : ''}.`,
    };
  }
  return { dir: 0, rule: null, why: found?.message || 'No PDHL / OR fade / trap on this close.' };
}

function avoidReasons({ scout: sc, learn, barMin, cashOk, dayNetPts, tradesToday }) {
  const why = [];
  const L = normalizeLearn(learn);
  if (sc?.rule === 'pdhl' && L.skipPdhl) why.push('PDHL lost last time — skip.');
  if (sc?.rule === 'orb' && L.skipOrFade) why.push('OR fade lost last time — skip.');
  if (sc?.rule === 'trap' && L.skipTrap) why.push('Trap lost last time — skip.');
  if (L.skipAfter && Number.isFinite(barMin) && barMin >= toMin(L.skipAfter)) {
    why.push(`Lost after ${L.skipAfter} — skip late entries.`);
  }
  if (Number.isFinite(barMin) && barMin >= toMin('22:30')) why.push('Too close to 23:10 flatten.');
  if (cashOk === false) why.push('Cash cannot cover 1 lot CE/PE.');
  if (tradesToday >= DNA.maxTrades) why.push('Max 2 fills today.');
  if (DNA.firstWin && dayNetPts > 0) why.push('Day already green. Sit.');
  if (dayNetPts <= -DNA.dayLossPts) why.push('Day loss cap.');
  return why;
}

function skeptic(args) {
  const sc = args.scout;
  const why = avoidReasons(args);
  if (!sc?.dir) return { veto: false, why: why.length ? why : ['No setup to block.'] };
  return { veto: why.length > 0, why: why.length ? why : ['No veto.'] };
}

function judge({ found, scout: sc, skeptic: sk }) {
  if (sk?.veto && sc?.dir) {
    return { enter: false, why: sk.why[0] || 'Skeptic veto.' };
  }
  if (found?.action === 'pending' || found?.action === 'wait-confirm') {
    return { enter: false, why: 'Waiting next bar confirm.' };
  }
  if (found?.action !== 'enter' || !sc?.dir) {
    return { enter: false, why: 'No confirm. Stay flat.' };
  }
  return { enter: true, why: `Confirm ${ruleLabel(sc.rule)} ${sideWord(sc.dir)}.` };
}

function debate(args) {
  const sc = scout(args.found);
  const sk = skeptic({ ...args, scout: sc });
  const jd = judge({ ...args, scout: sc, skeptic: sk });
  return { scout: sc, skeptic: sk, judge: jd };
}

function rollLearn(learn, prevDate, today) {
  const next = normalizeLearn(learn);
  if (!prevDate || prevDate === today) return next;
  if (next.skipPdhl && next.skipOrFade && next.skipTrap) {
    next.skipPdhl = false;
    next.skipOrFade = false;
    next.skipTrap = false;
  }
  return next;
}

function learnFromFill(learn, fill, pts) {
  const next = normalizeLearn(learn);
  const rule = RULES.includes(fill?.rule) ? fill.rule : null;
  if (!(pts < 0) && !(pts > 0)) return next;
  if (pts < 0) {
    if (rule) {
      next.losses[rule] = (Number(next.losses[rule]) || 0) + 1;
      if (rule === 'pdhl') next.skipPdhl = true;
      if (rule === 'orb') next.skipOrFade = true;
      if (rule === 'trap') next.skipTrap = true;
    }
    if (fill?.signalT && toMin(fill.signalT) >= toMin('18:00')) next.skipAfter = '18:00';
  } else if (rule) {
    next.wins[rule] = (Number(next.wins[rule]) || 0) + 1;
    if (rule === 'pdhl') next.skipPdhl = false;
    if (rule === 'orb') next.skipOrFade = false;
    if (rule === 'trap') next.skipTrap = false;
  }
  return next;
}

module.exports = {
  emptyLearn,
  normalizeLearn,
  rollLearn,
  scout,
  skeptic,
  judge,
  debate,
  learnFromFill,
  ruleLabel,
};
