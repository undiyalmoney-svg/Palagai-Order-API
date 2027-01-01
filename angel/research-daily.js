/**
 * Pick one entry+exit, then slice by IST time, impulse, volume, candle body.
 * Rank daily profit makers (green days). Never live-trades.
 */
'use strict';

const { barsFromAngel, paperQtyForStock } = require('./research-lab');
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
      const gross = ev.side === 'buy' ? (fill.exit - fill.entry) * qty : (fill.entry - fill.exit) * qty;
      fills.push({
        symbol,
        side: ev.side,
        setup: ev.type,
        exit: exitMode,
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

module.exports = {
  SLICES,
  istParts,
  collectSymbol,
  collectAll,
  dailyOf,
  pickMaker,
  learnFromLossDays,
  labelSetup,
  textOf,
};
