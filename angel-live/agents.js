/**
 * Five live agents on Crude Mini.
 * Path reads the 5m tape (CE vs PE). Scout proposes a matching setup.
 * Skeptic vetoes the losing side/rule. Pay blocks chop that cannot cover Angel fees.
 * Judge confirms only when they agree. A scratch does not sit the rest of the day.
 */
'use strict';

const { DNA, toMin, dayStandDown, tapePath } = require('../crude-live/dna');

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
    skipLong: false,
    skipShort: false,
    consecutiveLosses: 0,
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
    sitToday: false,
    skipLong: raw.skipLong === true,
    skipShort: raw.skipShort === true,
    consecutiveLosses: Math.max(0, Math.floor(Number(raw.consecutiveLosses) || 0)),
    lastChange: typeof raw.lastChange === 'string' && raw.lastChange.trim() ? raw.lastChange.trim() : null,
    losses: { ...base.losses, ...(raw.losses || {}) },
    wins: { ...base.wins, ...(raw.wins || {}) },
    book: numBook(raw.book),
    history: Array.isArray(raw.history) ? raw.history.slice(-20) : [],
    order: [...RULES],
  };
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
  if (rule === 'path') return 'path';
  return rule || 'setup';
}

function ptsLabel(n) {
  const x = Number(Number(n).toFixed(1));
  if (!Number.isFinite(x) || x === 0) return '0';
  const body = Number.isInteger(x) ? String(x) : x.toFixed(1);
  return x > 0 ? `+${body}` : `−${String(Math.abs(x))}`;
}

function fillSide(fill) {
  if (fill?.side === 'S' || fill?.side === -1 || fill?.side === '-1') return 'S';
  if (fill?.side === 'L' || fill?.side === 1 || fill?.side === '1') return 'L';
  if (/PE$/i.test(String(fill?.instrument || ''))) return 'S';
  if (/CE$/i.test(String(fill?.instrument || ''))) return 'L';
  return null;
}

function improveLine(learn) {
  const L = normalizeLearn(learn);
  const bits = [];
  const best = bestRule(L);
  if (best) bits.push(`Prefer ${ruleLabel(best)} (net ${ptsLabel(L.book[best].netPts)}).`);
  const skipped = [];
  if (L.skipPdhl) skipped.push('PDHL');
  if (L.skipOrFade) skipped.push('OR fade');
  if (L.skipTrap) skipped.push('trap');
  if (skipped.length) bits.push(`Skip ${skipped.join(', ')}.`);
  if (L.skipLong) bits.push('CE longs lost — hunt PE.');
  if (L.skipShort) bits.push('PE shorts lost — hunt CE.');
  if (L.skipAfter) bits.push(`No entries after ${L.skipAfter}.`);
  const change = L.lastChange;
  if (change && !bits.some((b) => b.includes(change)) && !(best && /won |Prefer it/i.test(change))) {
    bits.push(change);
  }
  return bits.join(' ') || 'Path reads the 5m tape. Trade only the side that can pay after fees.';
}

function foundDir(found) {
  const pending = found?.pending;
  if (pending?.dir === -1 || pending?.dir === 'S' || found?.side === 'S') return -1;
  if (pending?.dir === 1 || pending?.dir === 'L' || found?.side === 'L') return 1;
  if (found?.dir === -1 || found?.dir === 'S') return -1;
  if (found?.dir === 1 || found?.dir === 'L') return 1;
  return 0;
}

function pathAgent({ found, bars, learn }) {
  if (found?.path && typeof found.path === 'object') {
    return {
      dir: found.path.dir === -1 ? -1 : found.path.dir === 1 ? 1 : 0,
      mode: found.path.mode || (found.path.dir ? 'trend' : 'chop'),
      net: Number(found.path.net) || 0,
      why: found.path.why || 'Path from the 5m tape.',
    };
  }
  if (Array.isArray(bars) && bars.length) return tapePath(bars, learn);
  const dir = foundDir(found);
  if (dir) {
    return {
      dir,
      mode: 'setup',
      net: 0,
      why: dir === 1 ? 'Path CE from this setup.' : 'Path PE from this setup.',
    };
  }
  return tapePath([], learn);
}

function scout(found) {
  const pending = found?.pending;
  const dir = foundDir(found);
  const rule = found?.rule || pending?.rule || null;
  const t = pending?.signalT || found?.signalT;
  if (dir && (found?.action === 'enter' || found?.action === 'pending' || found?.action === 'wait-confirm')) {
    return {
      dir,
      rule,
      why: `Take ${sideWord(dir)} on ${ruleLabel(rule)}${t ? ` at ${t}` : ''}.`,
    };
  }
  return { dir: 0, rule: null, why: found?.message || 'Checked this 5m close. Hunt the CE or PE path that can pay.' };
}

function netOf(learn, rule) {
  if (!RULES.includes(rule)) return 0;
  return Number(normalizeLearn(learn).book[rule]?.netPts) || 0;
}

function avoidReasons({ scout: sc, learn, barMin, cashOk, dayNetPts, tradesToday, path }) {
  const why = [];
  const L = normalizeLearn(learn);
  if (sc?.rule === 'pdhl' && L.skipPdhl && !(L.skipLong && sc.dir === -1) && !(L.skipShort && sc.dir === 1)) {
    why.push('PDHL lost — skip. Hunt the other side.');
  }
  if (sc?.rule === 'orb' && L.skipOrFade && !(L.skipLong && sc.dir === -1) && !(L.skipShort && sc.dir === 1)) {
    why.push('OR fade lost — skip.');
  }
  if (sc?.rule === 'trap' && L.skipTrap && !(L.skipLong && sc.dir === -1) && !(L.skipShort && sc.dir === 1)) {
    why.push('Trap lost — skip.');
  }
  if (sc?.dir === 1 && L.skipLong && path?.mode !== 'trend') why.push('CE longs lost. Hunt a PE path.');
  if (sc?.dir === -1 && L.skipShort && path?.mode !== 'trend') why.push('PE shorts lost. Hunt a CE path.');
  if (sc?.rule === 'pdhl' && path?.mode === 'chop') why.push('Chop. PDHL will not pay after fees.');
  if (sc?.dir && path?.dir && path.dir !== sc.dir && sc.rule === 'pdhl') {
    why.push(`PDHL fights the ${path.dir === 1 ? 'CE' : 'PE'} path.`);
  }
  if (L.skipAfter && Number.isFinite(barMin) && barMin >= toMin(L.skipAfter)) {
    why.push(`Lost after ${L.skipAfter} — skip late entries.`);
  }
  if (Number.isFinite(barMin) && barMin >= toMin('22:55')) why.push('Too close to 23:10 flatten.');
  if (cashOk === false) why.push('Cash cannot cover this lot size.');
  const cap = dayStandDown({ dayNetPts, tradesToday });
  if (cap.sit) why.push(cap.why);
  return why;
}

function payAgent({ scout: sc, path, found }) {
  const dir = sc?.dir || 0;
  if (!dir) {
    return { ok: false, why: path?.why || 'No path yet. Do not spend cash on chop.' };
  }
  if (sc.rule === 'pdhl' && path?.mode === 'chop') {
    return { ok: false, why: 'Chop PDHL cannot cover Angel fees. Wait for a real CE/PE path.' };
  }
  if (path?.dir && path.dir !== dir && sc.rule === 'pdhl') {
    return { ok: false, why: `Path is ${path.dir === 1 ? 'CE' : 'PE'}. Do not buy the other side.` };
  }
  const feePts = Math.ceil((DNA.chargeRs || 50) / (DNA.rupeesPerPoint || 10));
  const net = Number(path?.net);
  if (sc.rule === 'pdhl' && Number.isFinite(net) && Math.abs(net) > 0 && Math.abs(net) < feePts) {
    return { ok: false, why: `Tape ${Math.round(net)} pts cannot cover ~₹${DNA.chargeRs} fees.` };
  }
  const lot = dir === 1 ? 'CE' : 'PE';
  return {
    ok: true,
    why: found?.action === 'enter' || found?.action === 'pending' || found?.action === 'wait-confirm'
      ? `${lot} path can pay after ~₹${DNA.chargeRs} fees.`
      : `Hunt ${lot} only if the next 5m close still pays.`,
  };
}

function skeptic(args) {
  const sc = args.scout;
  const why = avoidReasons(args);
  if (!sc?.dir) return { veto: false, why: why.length ? why : ['No setup to block.'] };
  return { veto: why.length > 0, why: why.length ? why : ['No veto.'] };
}

function judge({ found, scout: sc, skeptic: sk, pay: py }) {
  if (sk?.veto && sc?.dir) {
    return { enter: false, why: sk.why[0] || 'Skeptic veto.' };
  }
  if (py && py.ok === false && sc?.dir) {
    return { enter: false, why: py.why || 'Pay veto. Path cannot cover fees.' };
  }
  if (found?.action === 'pending' || found?.action === 'wait-confirm') {
    return { enter: false, why: 'Waiting next bar confirm.' };
  }
  if (found?.action !== 'enter' || !sc?.dir) {
    return { enter: false, why: found?.message || 'No 5m path. Hunt the next close.' };
  }
  return { enter: true, why: `Confirm ${ruleLabel(sc.rule)} ${sideWord(sc.dir)}.` };
}

function debate(args) {
  const path = pathAgent(args);
  const sc = scout(args.found);
  const sk = skeptic({ ...args, scout: sc, path });
  const py = payAgent({ ...args, scout: sc, path });
  const jd = judge({ ...args, scout: sc, skeptic: sk, pay: py });
  return { phase: 'entry', path, scout: sc, skeptic: sk, pay: py, judge: jd, improve: improveLine(args.learn) };
}

function ptsOf(fill, lastPx, futLast) {
  const futEntry = Number(fill?.futEntry);
  const futPx = Number(futLast);
  if (futEntry > 0 && futPx > 0) {
    const dir = fill?.side === 'S' ? -1 : 1;
    return Math.round(dir * (futPx - futEntry) * 100) / 100;
  }
  const entry = Number(fill?.entry);
  const last = Number(lastPx);
  if (!(entry > 0) || !(last > 0)) return 0;
  return Math.round((last - entry) * 100) / 100;
}

function scoutExit({ fill, lastPx, decision, futLast }) {
  const pts = ptsOf(fill, lastPx, futLast);
  const signed = pts > 0 ? `+${pts}` : `${pts}`;
  const reason = decision?.reason || 'HOLD';
  if (decision?.action === 'flatten') {
    const why =
      reason === 'EOD'
        ? 'Flatten 23:10. No overnight.'
        : reason === 'SL'
          ? `SL hit (${signed}). Sell 1 lot.`
          : reason === 'TARGET'
            ? `TP ${signed}. Take it.`
            : reason === 'SCRATCH'
              ? `Adverse ${signed}. Scratch to protect cash.`
              : reason === 'SMELL'
                ? 'First bar against us. Cut.'
                : `Flatten (${reason}).`;
    return { dir: -1, rule: reason, why, flatten: true };
  }
  const futEntry = Number(fill?.futEntry);
  const futPx = Number(futLast);
  let toTp = DNA.targetPts;
  let toSl = DNA.stopPts;
  if (futEntry > 0 && futPx > 0) {
    toTp = Math.round(DNA.targetPts - pts);
    toSl = Math.round(pts + DNA.stopPts);
  } else {
    const last = Number(lastPx);
    const target = Number(fill?.target);
    const stop = Number(fill?.stop);
    if (Number.isFinite(target) && Number.isFinite(last)) toTp = Math.round(target - last);
    if (Number.isFinite(stop) && Number.isFinite(last)) toSl = Math.round(last - stop);
  }
  return {
    dir: 0,
    rule: 'HOLD',
    why: `Hold 1 lot. ${futEntry > 0 && futPx > 0 ? 'FUT ' : ''}${signed} · ${toTp} to TP · ${toSl} to SL.`,
    flatten: false,
  };
}

function skepticExit({ scout: sc, fill, lastPx, futLast }) {
  const pts = ptsOf(fill, lastPx, futLast);
  const why = [];
  if (sc?.rule === 'EOD' || sc?.rule === 'SL') {
    return { veto: false, why: ['Hard floor. Do not hold overnight or past SL.'] };
  }
  if (sc?.rule === 'SMELL') why.push('First bar can be noise. Wait for scratch or SL.');
  if (sc?.rule === 'SCRATCH' && pts > -DNA.scratchPts) why.push('Not −10 yet. Hold.');
  const prem = Number(lastPx) - Number(fill?.entry);
  if (sc?.rule === 'TARGET' && prem >= DNA.targetPts) {
    return { veto: false, why: ['Option at TP. Take the premium.'] };
  }
  if (sc?.rule === 'TARGET' && pts < DNA.targetPts) why.push('Not +25 yet. Hold.');
  if (sc?.rule === 'HOLD' && pts > 0 && pts < DNA.targetPts) {
    why.push(`Green +${pts} but TP is +25. Don't early-take.`);
  }
  if (sc?.flatten && why.length) return { veto: true, why };
  return { veto: false, why: why.length ? why : [sc?.flatten ? 'No veto. Flatten.' : 'No veto. Hold.'] };
}

function judgeExit({ scout: sc, skeptic: sk }) {
  const hard = sc?.rule === 'EOD' || sc?.rule === 'SL';
  if (hard) return { enter: false, flatten: true, why: sc.why };
  if (sc?.flatten && sk?.veto) return { enter: false, flatten: false, why: sk.why[0] || 'Skeptic hold.' };
  if (sc?.flatten) return { enter: false, flatten: true, why: `Confirm flatten (${sc.rule}).` };
  return { enter: false, flatten: false, why: 'Hold. SL / scratch / TP / 23:10 still live.' };
}

function debateExit(args) {
  const sc = scoutExit(args);
  const sk = skepticExit({ ...args, scout: sc });
  const jd = judgeExit({ ...args, scout: sc, skeptic: sk });
  const path = {
    dir: 0,
    mode: 'hold',
    net: 0,
    why: 'In trade. Path waits until this lot is flat.',
  };
  const py = { ok: true, why: 'Protect the open lot. Flatten on TP / scratch / SL / 23:10.' };
  return { phase: 'exit', path, scout: sc, skeptic: sk, pay: py, judge: jd, improve: improveLine(args.learn) };
}

function debateAfterExit({ learn, lastExit }) {
  const pts = Number(lastExit?.pts);
  const signed = Number.isFinite(pts) ? (pts > 0 ? `+${pts}` : `${pts}`) : '';
  const reason = String(lastExit?.reason || 'FLAT');
  const when = lastExit?.signalT ? ` at ${lastExit.signalT}` : '';
  const L = normalizeLearn(learn);
  return {
    phase: 'exit',
    scout: {
      dir: -1,
      rule: reason,
      flatten: true,
      why: `${ruleLabel(lastExit?.rule)} ${reason} ${signed}${when}. 1 lot is out.`,
    },
    path: {
      dir: L.skipLong ? -1 : L.skipShort ? 1 : 0,
      mode: 'book',
      net: 0,
      why: L.skipLong ? 'CE lost. Next path is PE if the tape pays it.' : L.skipShort ? 'PE lost. Next path is CE if the tape pays it.' : 'Flat. Next 5m close picks CE or PE.',
    },
    skeptic: {
      veto: true,
      why: ['Flat. Hunt the next 5m close for a path that can pay.'],
    },
    pay: {
      ok: false,
      why: 'Flat. Do not spend cash until Path and Scout agree.',
    },
    judge: {
      enter: false,
      flatten: true,
      why: `Flatten done (${reason}). Stay flat.`,
    },
    improve: improveLine(L),
  };
}

function rollLearn(learn, prevDate, today) {
  const next = normalizeLearn(learn);
  if (!prevDate || prevDate === today) return next;
  next.sitToday = false;
  next.skipLong = false;
  next.skipShort = false;
  next.consecutiveLosses = 0;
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
  const side = fillSide(fill);
  if (n < 0) {
    next.sitToday = false;
    next.consecutiveLosses = (Number(next.consecutiveLosses) || 0) + 1;
    if (side === 'L') {
      next.skipLong = true;
      next.skipShort = false;
    } else if (side === 'S') {
      next.skipShort = true;
      next.skipLong = false;
    }
    next.lastChange = `Loss ${ptsLabel(n)}. Hunt ${side === 'L' ? 'PE' : side === 'S' ? 'CE' : 'the other side'}.`;
    if (rule) {
      next.losses[rule] = (Number(next.losses[rule]) || 0) + 1;
      next.book[rule].losses += 1;
      next.book[rule].netPts = Math.round((next.book[rule].netPts + n) * 100) / 100;
      setSkip(next, rule, true);
      next.lastChange = `${ruleLabel(rule)} ${sideWord(side || 'L')} lost ${ptsLabel(n)}. Hunt ${side === 'L' ? 'PE' : 'CE'}.`;
    }
  } else if (rule) {
    next.consecutiveLosses = 0;
    next.sitToday = false;
    if (side === 'L') next.skipLong = false;
    if (side === 'S') next.skipShort = false;
    next.wins[rule] = (Number(next.wins[rule]) || 0) + 1;
    next.book[rule].wins += 1;
    next.book[rule].netPts = Math.round((next.book[rule].netPts + n) * 100) / 100;
    if (next.book[rule].netPts >= 0) setSkip(next, rule, false);
    next.lastChange = `${ruleLabel(rule)} won ${ptsLabel(n)}. Prefer it.`;
  } else {
    next.consecutiveLosses = 0;
    next.sitToday = false;
    if (side === 'L') next.skipLong = false;
    if (side === 'S') next.skipShort = false;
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
    sitToday: false,
    skipLong: L.skipLong,
    skipShort: L.skipShort,
    consecutiveLosses: L.consecutiveLosses,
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
  pathAgent,
  payAgent,
  scout,
  skeptic,
  judge,
  debate,
  scoutExit,
  skepticExit,
  judgeExit,
  debateExit,
  debateAfterExit,
  learnFromFill,
  improveLine,
  publicLearn,
  ruleLabel,
  fillSide,
};
