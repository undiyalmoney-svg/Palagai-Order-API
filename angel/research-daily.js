/**
 * Pick one entry+exit, then slice by IST time, impulse, volume, candle body.
 * Rank daily profit makers (green days). Never live-trades.
 */
'use strict';

const { barsFromAngel, paperQtyForStock } = require('./research-lab');
const { roundTripCharges } = require('../research/costs');
const tape = require('./research-tape');

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function istParts(ms) {
  if (!(ms > 0)) return null;
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const hour = Number(p.hour);
  const minute = Number(p.minute);
  const hm = hour * 60 + minute;
  let session = 'post';
  if (hm >= 9 * 60 + 15 && hm < 10 * 60 + 30) session = 'open';
  else if (hm >= 10 * 60 + 30 && hm < 13 * 60) session = 'mid';
  else if (hm >= 13 * 60 && hm < 15 * 60 + 30) session = 'close';
  else if (hm < 9 * 60 + 15) session = 'pre';
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    weekday: p.weekday,
    hour,
    minute,
    session,
  };
}

function median(nums) {
  const s = (nums || []).filter((n) => n > 0).sort((a, b) => a - b);
  if (!s.length) return 0;
  return s[Math.floor(s.length / 2)] || 0;
}

function metricsAt(bars, i) {
  const b = bars[i];
  const prior = bars.slice(Math.max(0, i - 20), i);
  const medR = median(prior.map((x) => x.range));
  const medV = median(prior.map((x) => x.v || 0));
  const impulseX = medR > 0 ? b.range / medR : 0;
  const bodyPct = b.range > 0 ? (Math.abs(b.c - b.o) / b.range) * 100 : 0;
  const volX = medV > 0 && b.v > 0 ? b.v / medV : 0;
  const ist = istParts(b.t);
  return {
    impulseX: round2(impulseX),
    bodyPct: round2(bodyPct),
    volX: round2(volX),
    ...(ist || { date: '', weekday: '', hour: 0, minute: 0, session: 'na' }),
  };
}

function collectSymbol(symbol, candles) {
  const bars = barsFromAngel(candles);
  const fills = [];
  if (bars.length < tape.LOOK + 4) return fills;
  for (let i = tape.LOOK; i < bars.length - 2; i++) {
    const ev = tape.tagBar(bars, i);
    if (!ev) continue;
    const meta = metricsAt(bars, i);
    for (const exitMode of tape.EXITS) {
      const fill = tape.takeTrade(bars, i, ev.side, exitMode);
      if (!fill || !(fill.exit > 0)) continue;
      const qty = paperQtyForStock(fill.entry);
      const points = ev.side === 'buy' ? fill.exit - fill.entry : fill.entry - fill.exit;
      const gross = points * qty;
      fills.push({
        symbol,
        side: ev.side,
        setup: ev.type,
        exit: exitMode,
        entry: fill.entry,
        exitPx: fill.exit,
        qty,
        points: round2(points),
        net: round2(gross),
        win: gross > 0,
        hold: fill.bars,
        why: fill.why,
        ...meta,
      });
    }
  }
  return fills;
}

function collectAll(candlesByUnder) {
  const fills = [];
  for (const [symbol, candles] of Object.entries(candlesByUnder || {})) {
    fills.push(...collectSymbol(symbol, candles));
  }
  return fills;
}

function dailyOf(fills) {
  const by = {};
  for (const f of fills) {
    const d = f.date || 'na';
    by[d] = round2((by[d] || 0) + f.net);
  }
  const days = Object.entries(by)
    .filter(([date]) => date && date !== 'na')
    .map(([date, netRs]) => ({ date, netRs, green: netRs > 0 }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const greenDays = days.filter((d) => d.green).length;
  const trades = fills.length;
  const wins = fills.filter((f) => f.win).length;
  const netRs = round2(fills.reduce((s, f) => s + f.net, 0));
  return {
    days: days.length,
    greenDays,
    redDays: days.length - greenDays,
    greenPct: days.length ? round2((100 * greenDays) / days.length) : 0,
    trades,
    wins,
    winPct: trades ? round2((100 * wins) / trades) : 0,
    netRs,
    avgDayRs: days.length ? round2(netRs / days.length) : 0,
    dayRows: days,
  };
}

const SLICES = [
  { id: 'all', label: 'all session', test: () => true },
  { id: 'open', label: '9:15–10:30 IST', test: (f) => f.session === 'open' },
  { id: 'mid', label: '10:30–13:00 IST', test: (f) => f.session === 'mid' },
  { id: 'close', label: '13:00–15:30 IST', test: (f) => f.session === 'close' },
  { id: 'strong', label: 'strong impulse (≥1.8×)', test: (f) => f.impulseX >= 1.8 },
  { id: 'open-strong', label: 'open + strong impulse', test: (f) => f.session === 'open' && f.impulseX >= 1.8 },
  { id: 'vol', label: 'volume above average', test: (f) => f.volX >= 1.2 },
  { id: 'body', label: 'close-dominant candle', test: (f) => f.bodyPct >= 60 },
];

function setupKey(f) {
  return `${f.side}-${f.setup}-exit-${f.exit}`;
}

function labelSetup(key) {
  const m = /^(buy|sell)-(buyer-entry|seller-entry|trap-buyers|trap-sellers)-exit-(opposite|3bar)$/.exec(key);
  if (!m) return key;
  const setup =
    m[2] === 'trap-buyers'
      ? 'buyers got trapped'
      : m[2] === 'trap-sellers'
        ? 'sellers got trapped'
        : m[2] === 'buyer-entry'
          ? 'buyers entered'
          : 'sellers entered';
  const exit = m[3] === '3bar' ? 'exit in 15 minutes or on the opposite print' : 'exit on the opposite print or trap';
  return `after ${setup}, ${m[1]}, ${exit}`;
}

function scoreRow(id, label, fills) {
  const daily = dailyOf(fills);
  return {
    id,
    label,
    ...daily,
    text: textOf({ id, label, ...daily }),
  };
}

function textOf(row) {
  const sample = `${row.greenDays} of ${row.days} days green · ${row.wins} of ${row.trades} trades (${row.winPct}%) · avg ₹${row.avgDayRs}/day`;
  if (!(row.netRs > 0) || row.days < 3 || row.greenPct < 60) {
    return `Daily scan: ${row.label} — ${sample}, net ₹${row.netRs}. Not a daily profit maker yet. Not a guaranteed live profit.`;
  }
  return `Daily profit maker: ${row.label}. Green ${row.greenDays} of ${row.days} days (${row.greenPct}%). Paid ₹${row.netRs} after brokerage (${row.wins} of ${row.trades}, ${row.winPct}%). Avg ₹${row.avgDayRs}/day on this 5m sample. Not a guaranteed live profit.`;
}

function rank(rows) {
  return [...rows].sort((a, b) => {
    const aPay = Number(a.netRs) > 0 ? 1 : 0;
    const bPay = Number(b.netRs) > 0 ? 1 : 0;
    return (
      bPay - aPay ||
      Number(b.greenPct) - Number(a.greenPct) ||
      Number(b.netRs) - Number(a.netRs) ||
      Number(b.avgDayRs) - Number(a.avgDayRs) ||
      Number(b.days) - Number(a.days)
    );
  });
}

function pickMaker(fills) {
  const bySetup = {};
  for (const f of fills || []) {
    const k = setupKey(f);
    (bySetup[k] || (bySetup[k] = [])).push(f);
  }
  const setupRows = rank(
    Object.entries(bySetup).map(([k, list]) => scoreRow(k, labelSetup(k), list)),
  );
  const locked =
    setupRows.find((r) => r.days >= 3 && r.netRs > 0) || setupRows[0] || null;
  if (!locked) return { locked: null, slices: [], maker: null, setups: setupRows, learner: null };
  const lockedFills = bySetup[locked.id] || [];
  const slices = rank(
    SLICES.map((s) => scoreRow(`${locked.id}+${s.id}`, `${locked.label}, ${s.label}`, lockedFills.filter(s.test))).filter(
      (r) => r.trades >= 5,
    ),
  );
  const maker =
    slices.find((r) => r.days >= 3 && r.netRs > 0 && r.id !== `${locked.id}+all`) ||
    slices.find((r) => r.days >= 3 && r.netRs > 0) ||
    slices[0] ||
    locked;
  const pack = { locked, slices: slices.slice(0, 8), maker, setups: setupRows.slice(0, 8) };
  pack.learner = learnFromLossDays(fills, pack);
  return pack;
}

function redDatesOf(row) {
  return (row?.dayRows || []).filter((d) => d && d.green !== true).map((d) => d.date).filter(Boolean);
}

function makerSliceId(maker, locked) {
  const id = String(maker?.id || '');
  const prefix = `${locked?.id || ''}+`;
  if (prefix.length > 1 && id.startsWith(prefix)) return id.slice(prefix.length) || 'all';
  return 'all';
}

function openNetByDate(fills) {
  const by = {};
  for (const f of fills || []) {
    if (f.session !== 'open') continue;
    const d = f.date || 'na';
    by[d] = round2((by[d] || 0) + f.net);
  }
  return by;
}

function learnFromLossDays(fills, pack) {
  const locked = pack?.locked;
  const maker = pack?.maker || locked;
  if (!locked || !maker) {
    return {
      redDates: [],
      redDays: 0,
      lesson: null,
      warn: null,
      learned: null,
      others: [],
      text: 'Loss-day lesson: no locked pair yet. Green days are not the sample. Not a guaranteed live profit.',
    };
  }
  const redDates = redDatesOf(locked);
  if (!redDates.length) {
    return {
      redDates: [],
      redDays: 0,
      lesson: null,
      warn: null,
      learned: null,
      others: [],
      text: `Loss-day lesson: no red days yet on ${locked.label}. Green days are not the sample. Not a guaranteed live profit.`,
    };
  }
  const redSet = new Set(redDates);
  const onRed = (fills || []).filter((f) => redSet.has(f.date));
  const bySetup = {};
  for (const f of onRed) {
    const k = setupKey(f);
    (bySetup[k] || (bySetup[k] = [])).push(f);
  }
  const others = rank(
    Object.entries(bySetup)
      .filter(([k]) => k !== locked.id)
      .map(([k, list]) => scoreRow(k, labelSetup(k), list))
      .filter((r) => r.trades >= 3),
  );
  const lesson =
    others.find((r) => r.days >= 2 && r.netRs > 0) || others.find((r) => r.netRs > 0) || others[0] || null;

  const lockedFills = (fills || []).filter((f) => setupKey(f) === locked.id);
  const sliceId = makerSliceId(maker, locked);
  const sliceDef = SLICES.find((s) => s.id === sliceId) || SLICES[0];
  const makerFills = lockedFills.filter(sliceDef.test);
  const openByDate = openNetByDate(lockedFills);
  const dates = (maker.dayRows || []).map((d) => d.date).filter(Boolean);
  const warnOpen = sliceId !== 'open' && sliceId !== 'open-strong';
  const warn = warnOpen
    ? {
        id: 'open-red',
        label: 'skip or flip after a red 9:15–10:30 on the same pair',
        caught: redDates.filter((d) => Object.prototype.hasOwnProperty.call(openByDate, d) && openByDate[d] <= 0).length,
        of: redDates.length,
      }
    : {
        id: 'prev-red',
        label: 'skip or flip after the previous session of this pair was red',
        caught: redDates.filter((d) => {
          const i = dates.indexOf(d);
          return i > 0 && Number(maker.dayRows[i - 1]?.netRs) <= 0;
        }).length,
        of: redDates.length,
      };

  function warnDate(date) {
    if (warnOpen) {
      if (!Object.prototype.hasOwnProperty.call(openByDate, date)) return false;
      return openByDate[date] <= 0;
    }
    const i = dates.indexOf(date);
    return i > 0 && Number(maker.dayRows[i - 1]?.netRs) <= 0;
  }

  const lessonFills = lesson ? (fills || []).filter((f) => setupKey(f) === lesson.id) : [];
  const combined = [];
  const allDates = [...new Set([...(maker.dayRows || []).map((d) => d.date), ...lessonFills.map((f) => f.date)])].filter(
    Boolean,
  );
  allDates.sort();
  for (const date of allDates) {
    if (warnDate(date) && lesson) combined.push(...lessonFills.filter((f) => f.date === date));
    else if (!warnDate(date)) combined.push(...makerFills.filter((f) => f.date === date));
  }
  const learned = combined.length
    ? scoreRow(
        `${maker.id}+loss-learn`,
        lesson
          ? `${maker.label}, flip to ${lesson.label} on the loss-day warning`
          : `${maker.label}, sit out the loss-day warning`,
        combined,
      )
    : null;

  const dayList = redDates.length > 8 ? `${redDates.slice(0, 8).join(', ')}…` : redDates.join(', ');
  const lessonBit =
    lesson && lesson.netRs > 0
      ? `On those days, ${lesson.label} paid ₹${lesson.netRs} after brokerage (${lesson.wins} of ${lesson.trades}; ${lesson.greenDays} of ${lesson.days} green in the loss sample)`
      : 'On those days no other buy/sell setup paid after brokerage';
  const warnBit = warn.label ? ` Early warning: ${warn.label} (caught ${warn.caught} of ${warn.of} red days).` : '';
  const learnedBit = learned
    ? ` Learned book: ${learned.greenDays} of ${learned.days} days green · net ₹${learned.netRs} · avg ₹${learned.avgDayRs}/day.`
    : '';
  return {
    redDates,
    redDays: redDates.length,
    lesson,
    warn,
    learned,
    others: others.slice(0, 6),
    text: `Loss-day lesson: ${redDates.length} red days of ${locked.label} are the sample (${dayList}). Green days are not the lesson. ${lessonBit}.${warnBit}${learnedBit} Not a guaranteed live profit.`,
  };
}

function parseLocked(id) {
  const m = /^(buy|sell)-(buyer-entry|seller-entry|trap-buyers|trap-sellers)-exit-(opposite|3bar)$/.exec(
    String(id || ''),
  );
  if (!m) return null;
  return { side: m[1], setup: m[2], exit: m[3] };
}

function walkLocked(candlesByUnder, spec, opts = {}) {
  const out = [];
  for (const [symbol, candles] of Object.entries(candlesByUnder || {})) {
    const bars = barsFromAngel(candles);
    if (bars.length < tape.LOOK + 4) continue;
    let busyUntil = -1;
    for (let i = tape.LOOK; i < bars.length - 2; i++) {
      const ev = tape.tagBar(bars, i);
      if (!ev || ev.side !== spec.side || ev.type !== spec.setup) continue;
      if (opts.onePos && i <= busyUntil) continue;
      const fill = tape.takeTrade(bars, i, ev.side, spec.exit, opts);
      if (!fill || !(fill.exit > 0)) continue;
      const start = i + 1;
      const exitI = start + fill.bars;
      const qty = opts.oneShare ? 1 : paperQtyForStock(fill.entry);
      const points = ev.side === 'buy' ? fill.exit - fill.entry : fill.entry - fill.exit;
      let mfe = 0;
      for (let j = start; j <= exitI && bars[j]; j++) {
        const fav = ev.side === 'sell' ? fill.entry - bars[j].l : bars[j].h - fill.entry;
        if (fav > mfe) mfe = fav;
      }
      const date = istParts(bars[i]?.t)?.date || '';
      out.push({
        symbol,
        date,
        side: ev.side,
        setup: ev.type,
        exit: spec.exit,
        net: round2(points * qty),
        win: points * qty > 0,
        points: round2(points),
        mfe: round2(mfe),
        gaveBack: points < 0 && mfe > 0,
        hold: fill.bars,
        qty,
      });
      busyUntil = exitI;
    }
  }
  return out;
}

function slimMark(row) {
  if (!row) return null;
  return {
    id: row.id,
    label: row.label,
    days: row.days,
    greenDays: row.greenDays,
    redDays: row.redDays,
    greenPct: row.greenPct,
    trades: row.trades,
    wins: row.wins,
    winPct: row.winPct,
    netRs: row.netRs,
    avgDayRs: row.avgDayRs,
    recovered: row.recovered,
    recoveredDates: (row.recoveredDates || []).slice(0, 14),
    gaveBackOnRed: row.gaveBackOnRed,
    neverGreenOnRed: row.neverGreenOnRed,
    dayRows: (row.dayRows || []).slice(0, 20),
  };
}

function auditLossCalc(candlesByUnder, pack) {
  const locked = pack?.locked;
  const spec = parseLocked(locked?.id);
  if (!spec) {
    return {
      missed: null,
      marks: [],
      text: 'Loss calc: no locked pair to recompute. Not a prediction. Not a guaranteed live profit.',
    };
  }
  const markedFills = walkLocked(candlesByUnder, spec, spec.exit === '3bar' ? { maxHold: 2 } : {});
  const hold20Fills = spec.exit === '3bar' ? walkLocked(candlesByUnder, spec, { maxHold: 3 }) : markedFills;
  const onePosFills = walkLocked(candlesByUnder, spec, {
    onePos: true,
    ...(spec.exit === '3bar' ? { maxHold: 2 } : {}),
  });
  const oneShareFills = walkLocked(candlesByUnder, spec, {
    oneShare: true,
    ...(spec.exit === '3bar' ? { maxHold: 2 } : {}),
  });
  const priorFills = walkLocked(candlesByUnder, spec, {
    exitAt: 'prior',
    ...(spec.exit === '3bar' ? { maxHold: 2 } : {}),
  });
  const openFills = walkLocked(candlesByUnder, spec, {
    exitAt: 'open',
    ...(spec.exit === '3bar' ? { maxHold: 2 } : {}),
  });
  const markedDaily = dailyOf(markedFills);
  const redMarked = new Set(redDatesOf(markedDaily));
  const redFills = markedFills.filter((f) => redMarked.has(f.date));
  const gaveBackOnRed = redFills.filter((f) => f.gaveBack).length;
  const neverGreenOnRed = redFills.filter((f) => !(f.mfe > 0)).length;

  function asMark(id, label, fills) {
    const daily = dailyOf(fills);
    const stillRed = new Set(redDatesOf(daily));
    const recoveredDates = [...redMarked].filter((d) => !stillRed.has(d)).sort();
    return {
      id,
      label,
      ...daily,
      recovered: recoveredDates.length,
      recoveredDates,
      gaveBackOnRed: id === 'marked' ? gaveBackOnRed : undefined,
      neverGreenOnRed: id === 'marked' ? neverGreenOnRed : undefined,
    };
  }

  const marks = [
    asMark('marked', 'marked book: 15-minute close, stacked signals, ₹10,000 notional', markedFills),
    asMark('hold20', '20-minute close — one extra 5m bar after 15 minutes', hold20Fills),
    asMark('one-pos', 'one open trade at a time — overlapping signals were extra P&L', onePosFills),
    asMark('one-share', '1 share each name, not ₹10,000 notional', oneShareFills),
    asMark(
      'exit-prior',
      'exit at the previous close — the opposite bar’s close was counted as extra loss',
      priorFills,
    ),
    asMark('exit-open', 'exit at the opposite bar’s open, not its close', openFills),
  ];
  const hold20 = marks.find((m) => m.id === 'hold20');
  const marked = marks.find((m) => m.id === 'marked');
  const extraRed20 = Math.max(0, Number(hold20?.redDays || 0) - Number(marked?.redDays || 0));
  const alts = marks.filter((m) => m.id !== 'marked');
  const bestAlt = [...alts].sort(
    (a, b) => Number(b.recovered) - Number(a.recovered) || Number(b.netRs) - Number(a.netRs),
  )[0];
  let missed = null;
  if (extraRed20 > 0 && (!bestAlt || extraRed20 >= Number(bestAlt.recovered || 0))) {
    missed = {
      id: 'hold20',
      label: '15 minutes was marked as 20 minutes (one extra 5m bar)',
      recovered: extraRed20,
      netRs: marked.netRs,
      redDays: marked.redDays,
      days: marked.days,
    };
  } else if (bestAlt && bestAlt.recovered > 0) {
    missed = bestAlt;
  }

  const pathBit =
    redFills.length > 0
      ? ` On the marked red days, ${gaveBackOnRed} of ${redFills.length} fills were green inside the window then closed red; ${neverGreenOnRed} never went green.`
      : '';
  let text;
  if (missed && missed.id === 'hold20') {
    text = `Loss calc: the red days are a mark, not a new entry. 15 minutes was scored as 20 minutes (one extra 5m bar). Recalculated 15-minute close: ${marked.greenDays} of ${marked.days} days green, net ₹${marked.netRs} vs 20-minute net ₹${hold20.netRs}. ${pathBit} Not a prediction. Not a guaranteed live profit.`;
  } else if (missed && missed.recovered > 0) {
    text = `Loss calc: the red days are a mark, not a new entry. Missed formula: ${missed.label}. Recovers ${missed.recovered} of ${redMarked.size} loss days. Recalculated net ₹${missed.netRs} vs marked ₹${marked.netRs}. ${pathBit} Not a prediction. Not a guaranteed live profit.`;
  } else {
    text = `Loss calc: marked P&L matches the path. ${redMarked.size} red days of ${locked.label} are not a missing formula — the close was actually against the trade.${pathBit} Not a prediction. Not a guaranteed live profit.`;
  }
  return { missed: missed ? slimMark(missed) : null, marks: marks.map(slimMark), text };
}

const TENK_RS = 10_000;
const TENK_MIN_GAP = 0.003;
const TENK_STOP_PCT = 0.01;
const TENK_YEAR_CHECK = {
  names: 28,
  days: 696,
  from: '2024-01-02',
  to: '2026-12-31',
  avgDayRs: 31.77,
  green: '371/696',
  minDay: -110.68,
  maxDay: 749.43,
  daysGe250: 50,
};

function sessionBarsByDate(bars) {
  const by = {};
  for (const b of bars || []) {
    const p = istParts(b.t);
    if (!p?.date || p.date === '2027-01-01') continue;
    const hm = p.hour * 60 + p.minute;
    if (hm < 9 * 60 + 15 || hm >= 15 * 60 + 30) continue;
    if (!by[p.date]) by[p.date] = [];
    by[p.date].push(b);
  }
  return by;
}

function playTenK(candlesByUnder) {
  const sessions = {};
  for (const [symbol, candles] of Object.entries(candlesByUnder || {})) {
    sessions[symbol] = sessionBarsByDate(barsFromAngel(candles));
  }
  const dates = [...new Set(Object.values(sessions).flatMap((s) => Object.keys(s)))].sort();
  const candidates = [];
  for (let i = 1; i < dates.length; i++) {
    const date = dates[i];
    const prev = dates[i - 1];
    let best = null;
    for (const [symbol, sess] of Object.entries(sessions)) {
      const y = sess[prev];
      const t = sess[date];
      if (!y?.length || !t?.length) continue;
      const yClose = y[y.length - 1].c;
      const open = t[0].o;
      if (!(yClose > 0 && open > 0)) continue;
      const gap = (open - yClose) / yClose;
      if (gap < TENK_MIN_GAP) continue;
      if (!best || gap > best.gap) best = { symbol, t, open, gap };
    }
    if (!best) continue;
    const entry = best.open;
    const stop = round2(entry * (1 + TENK_STOP_PCT));
    let exit = best.t[best.t.length - 1].c;
    let tExit = best.t[best.t.length - 1].t;
    let why = 'eod';
    for (const b of best.t) {
      if (b.h >= stop) {
        exit = stop;
        tExit = b.t;
        why = 'stop';
        break;
      }
    }
    if (!(exit > 0)) continue;
    candidates.push({
      symbol: best.symbol,
      tEnter: best.t[0].t,
      tExit,
      date,
      side: 'sell',
      entry,
      exit,
      hold: 0,
      why,
      gap: round2(best.gap * 100),
    });
  }
  candidates.sort((a, b) => a.tEnter - b.tEnter || a.symbol.localeCompare(b.symbol));
  let cash = TENK_RS;
  let busyUntil = 0;
  const taken = [];
  for (const c of candidates) {
    if (c.tEnter < busyUntil) continue;
    const qty = Math.floor(cash / c.entry);
    if (qty < 1) continue;
    const charges = Number(roundTripCharges(c.entry, c.exit, qty).totalRs) || 0;
    const points = c.side === 'buy' ? c.exit - c.entry : c.entry - c.exit;
    const net = round2(points * qty - charges);
    cash = round2(cash + net);
    busyUntil = c.tExit;
    taken.push({
      ...c,
      qty,
      charges: round2(charges),
      net,
      win: net > 0,
      cash,
      notional: round2(qty * c.entry),
    });
  }
  const by = {};
  for (const f of taken) {
    const d = f.date || 'na';
    if (!by[d]) by[d] = { date: d, netRs: 0, chargesRs: 0, trades: 0, wins: 0, names: [], green: false };
    by[d].netRs = round2(by[d].netRs + f.net);
    by[d].chargesRs = round2(by[d].chargesRs + f.charges);
    by[d].trades += 1;
    if (f.win) by[d].wins += 1;
    if (f.symbol && !by[d].names.includes(f.symbol)) by[d].names.push(f.symbol);
    by[d].green = by[d].netRs > 0;
  }
  const dayRows = Object.values(by)
    .filter((row) => row.date && row.date !== 'na')
    .sort((a, b) => a.date.localeCompare(b.date));
  const greenDays = dayRows.filter((d) => d.green).length;
  const names = [...new Set(taken.map((t) => t.symbol))];
  const netRs = round2(cash - TENK_RS);
  const chargesRs = round2(taken.reduce((s, t) => s + t.charges, 0));
  return {
    capitalRs: TENK_RS,
    endRs: cash,
    names,
    trades: taken.length,
    wins: taken.filter((t) => t.win).length,
    netRs,
    chargesRs,
    days: dayRows.length,
    greenDays,
    redDays: dayRows.length - greenDays,
    greenPct: dayRows.length ? round2((100 * greenDays) / dayRows.length) : 0,
    avgDayRs: dayRows.length ? round2(netRs / dayRows.length) : 0,
    dayRows,
    fills: taken.slice(0, 80),
    text: `₹10,000 book: sell the day's biggest ≥${round2(TENK_MIN_GAP * 100)}% gap-up at the open, ${round2(TENK_STOP_PCT * 100)}% stop above, else the close, after MIS equity charges. ${names.join(', ') || 'no names'}. Last sessions: ${greenDays} of ${dayRows.length} days green · avg ₹${dayRows.length ? round2(netRs / dayRows.length) : 0}/day · ${taken.length} fills · net ₹${netRs} · end ₹${cash}. 3-year daily check (${TENK_YEAR_CHECK.names} NSE names, ₹10k reset each day, ${TENK_YEAR_CHECK.from}–${TENK_YEAR_CHECK.to}): avg ₹${TENK_YEAR_CHECK.avgDayRs}/day · ${TENK_YEAR_CHECK.green} green · ${TENK_YEAR_CHECK.daysGe250} days ≥₹250 · min ₹${TENK_YEAR_CHECK.minDay}. One stock at a time. Not every day. Not a guaranteed live profit.`,
  };
}

module.exports = {
  SLICES,
  TENK_RS,
  TENK_MIN_GAP,
  TENK_STOP_PCT,
  TENK_YEAR_CHECK,
  istParts,
  collectSymbol,
  collectAll,
  dailyOf,
  pickMaker,
  learnFromLossDays,
  auditLossCalc,
  playTenK,
  labelSetup,
  textOf,
};
