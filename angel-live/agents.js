/**
 * Three live agents on Crude Mini. Scout proposes, Skeptic vetoes, Judge confirms.
 * Live fills rank the rules. A loss sits the rest of the day to protect cash.
 * Still 1 lot CE/PE, never the future.
 */
'use strict';

const { DNA, toMin } = require('../crude-live/dna');

const RULES = ['pdhl', 'orb', 'trap'];

function emptyBook() {
  return {
    pdhl: { wins: 0, losses: 0, netPts: 0 },
    orb: { wins: 0, losses: 0, netPts: 0 },
    trap: { wins: 0, losses: 0, netPts: 0 },
  };
}

function emptyLearn() {
  return {
    skipPdhl: false,
    skipOrFade: false,
    skipTrap: false,
    skipAfter: null,
    sitToday: false,
    lastChange: null,
    losses: { pdhl: 0, orb: 0, trap: 0 },
    wins: { pdhl: 0, orb: 0, trap: 0 },
    book: emptyBook(),
    history: [],
    order: [...RULES],
  };
}

function numBook(raw) {
  const base = emptyBook();
  for (const rule of RULES) {
    const row = raw && typeof raw === 'object' ? raw[rule] : null;
    base[rule] = {
      wins: Number(row?.wins) || 0,
      losses: Number(row?.losses) || 0,
      netPts: Number(row?.netPts) || 0,
    };
  }
  return base;
}

function skipOf(rule, learn) {
  if (rule === 'pdhl') return learn.skipPdhl === true;
  if (rule === 'orb') return learn.skipOrFade === true;
  if (rule === 'trap') return learn.skipTrap === true;
  return false;
}

function setSkip(learn, rule, on) {
  if (rule === 'pdhl') learn.skipPdhl = on;
  if (rule === 'orb') learn.skipOrFade = on;
  if (rule === 'trap') learn.skipTrap = on;
}

function ruleOrder(learn) {
  const L = learn && typeof learn === 'object' ? learn : emptyLearn();
  const book = numBook(L.book);
  return [...RULES].sort((a, b) => {
    const as = skipOf(a, L);
    const bs = skipOf(b, L);
    if (as !== bs) return as ? 1 : -1;
    return (book[b].netPts || 0) - (book[a].netPts || 0);
  });
}

function bestRule(learn) {
  const L = learn && typeof learn === 'object' ? learn : emptyLearn();
  const book = numBook(L.book);
  let pick = null;
  let net = 0;
  for (const rule of RULES) {
    if (skipOf(rule, L)) continue;
    const n = book[rule].netPts || 0;
    if (n > net) {
      pick = rule;
      net = n;
    }
  }
  return net > 0 ? pick : null;
}

function normalizeLearn(raw) {
  const base = emptyLearn();
  if (!raw || typeof raw !== 'object') return base;
  const next = {
    skipPdhl: raw.skipPdhl === true,
    skipOrFade: raw.skipOrFade === true,
    skipTrap: raw.skipTrap === true,
    skipAfter: typeof raw.skipAfter === 'string' && /^\d{2}:\d{2}$/.test(raw.skipAfter) ? raw.skipAfter : null,
    sitToday: raw.sitToday === true,
    lastChange: typeof raw.lastChange === 'string' && raw.lastChange.trim() ? raw.lastChange.trim() : null,
    losses: { ...base.losses, ...(raw.losses || {}) },
    wins: { ...base.wins, ...(raw.wins || {}) },
    book: numBook(raw.book),
    history: Array.isArray(raw.history) ? raw.history.slice(-20) : [],
    order: [...RULES],
  };
  if (Number(next.book.pdhl.netPts) < 0) next.skipPdhl = true;
  if (Number(next.book.orb.netPts) < 0) next.skipOrFade = true;
  if (Number(next.book.trap.netPts) < 0) next.skipTrap = true;
  next.order = ruleOrder(next);
  return next;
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

function improveLine(learn) {
  const L = normalizeLearn(learn);
  const bits = [];
  if (L.sitToday) bits.push('Lost already — sit the rest of today to protect cash.');
  const best = bestRule(L);
  if (best) bits.push(`Prefer ${ruleLabel(best)} (net +${Math.round(L.book[best].netPts)}).`);
  const skipped = [];
  if (L.skipPdhl) skipped.push('PDHL');
  if (L.skipOrFade) skipped.push('OR fade');
  if (L.skipTrap) skipped.push('trap');
  if (skipped.length) bits.push(`Skip ${skipped.join(', ')}.`);
  if (L.skipAfter) bits.push(`No entries after ${L.skipAfter}.`);
  if (L.lastChange && !bits.some((b) => b.includes(L.lastChange))) bits.push(L.lastChange);
  return bits.join(' ') || 'Learning from the next 1 lot fill. Cash first.';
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

function netOf(learn, rule) {
  if (!RULES.includes(rule)) return 0;
  return Number(normalizeLearn(learn).book[rule]?.netPts) || 0;
}

function avoidReasons({ scout: sc, learn, barMin, cashOk, dayNetPts, tradesToday }) {
  const why = [];
  const L = normalizeLearn(learn);
  if (L.sitToday) why.push('Lost already today — protect cash.');
  if (sc?.rule && netOf(L, sc.rule) < 0) why.push(`${ruleLabel(sc.rule)} is net red — skip.`);
  if (sc?.rule === 'pdhl' && L.skipPdhl) why.push('PDHL lost — skip.');
  if (sc?.rule === 'orb' && L.skipOrFade) why.push('OR fade lost — skip.');
  if (sc?.rule === 'trap' && L.skipTrap) why.push('Trap lost — skip.');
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
  return { scout: sc, skeptic: sk, judge: jd, improve: improveLine(args.learn) };
}

function rollLearn(learn, prevDate, today) {
  const next = normalizeLearn(learn);
  if (!prevDate || prevDate === today) return next;
  next.sitToday = false;
  const allSkip = next.skipPdhl && next.skipOrFade && next.skipTrap;
  if (allSkip) {
    const ranked = [...RULES].sort(
      (a, b) => (next.book[b].netPts || 0) - (next.book[a].netPts || 0),
    );
    setSkip(next, ranked[0], false);
    next.lastChange = `Retry ${ruleLabel(ranked[0])} (least damage).`;
  }
  next.order = ruleOrder(next);
  return next;
}

function learnFromFill(learn, fill, pts) {
  const next = normalizeLearn(learn);
  const n = Number(pts);
  if (!Number.isFinite(n) || n === 0) return next;
  const rule = RULES.includes(fill?.rule) ? fill.rule : null;
  next.history = [
    ...(next.history || []),
    { rule, pts: n, signalT: fill?.signalT || null },
  ].slice(-20);
  if (n < 0) {
    next.sitToday = true;
    next.lastChange = `Loss ${n}. Sit rest of day.`;
    if (rule) {
      next.losses[rule] = (Number(next.losses[rule]) || 0) + 1;
      next.book[rule].losses += 1;
      next.book[rule].netPts = Math.round((next.book[rule].netPts + n) * 100) / 100;
      setSkip(next, rule, true);
      next.lastChange = `${ruleLabel(rule)} lost ${n}. Skip it. Sit rest of day.`;
    }
    if (fill?.signalT && toMin(fill.signalT) >= toMin('18:00')) next.skipAfter = '18:00';
  } else if (rule) {
    next.wins[rule] = (Number(next.wins[rule]) || 0) + 1;
    next.book[rule].wins += 1;
    next.book[rule].netPts = Math.round((next.book[rule].netPts + n) * 100) / 100;
    if (next.book[rule].netPts >= 0) setSkip(next, rule, false);
    next.lastChange = `${ruleLabel(rule)} won ${n}. Prefer it.`;
  }
  next.order = ruleOrder(next);
  return next;
}

function publicLearn(learn) {
  const L = normalizeLearn(learn);
  return {
    skipPdhl: L.skipPdhl,
    skipOrFade: L.skipOrFade,
    skipTrap: L.skipTrap,
    skipAfter: L.skipAfter,
    sitToday: L.sitToday,
    lastChange: L.lastChange,
    bestRule: bestRule(L),
    improve: improveLine(L),
    book: L.book,
  };
}

module.exports = {
  RULES,
  emptyLearn,
  normalizeLearn,
  rollLearn,
  ruleOrder,
  bestRule,
  scout,
  skeptic,
  judge,
  debate,
  learnFromFill,
  improveLine,
  publicLearn,
  ruleLabel,
};
