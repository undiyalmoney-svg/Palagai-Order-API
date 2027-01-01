/**
 * Replay last sessions of 5-minute NSE candles into paper sleeve stats.
 * When the live tape is empty, discover a sleeve from candles.
 * Once paper identifies a sleeve, check that same sleeve against history.
 * Never places an Angel order.
 */
'use strict';

const { hourStats, paperQtyForStock, barsFromAngel } = require('./research-lab');
const { optionRoundTripCharges, twoLegRoundTripCharges } = require('./option-charges');
const { learnLesson, sleevesFromStats } = require('./research-strategy');
const tape = require('./research-tape');
const daily = require('./research-daily');

const UNIVERSE = [
  'RELIANCE',
  'TCS',
  'INFY',
  'HDFCBANK',
  'ICICIBANK',
  'SBIN',
  'BHARTIARTL',
  'ITC',
  'HINDUNILVR',
  'LT',
  'BAJFINANCE',
  'AXISBANK',
  'MARUTI',
  'SUNPHARMA',
  'TITAN',
  'ASIANPAINT',
  'WIPRO',
  'ONGC',
  'NTPC',
  'POWERGRID',
  'TATAMOTORS',
  'TATASTEEL',
  'EICHERMOT',
  'NESTLEIND',
  'TRENT',
  'SBILIFE',
  'HDFCLIFE',
];

const TOKEN_FALLBACK = {
  RELIANCE: '2885',
  TCS: '11536',
  INFY: '1594',
  HDFCBANK: '1333',
  ICICIBANK: '4963',
  SBIN: '3045',
  ITC: '1660',
  LT: '11483',
  AXISBANK: '5900',
  MARUTI: '10999',
  WIPRO: '3787',
  TATAMOTORS: '3456',
  TATASTEEL: '3499',
  SUNPHARMA: '3351',
  TITAN: '3506',
  ASIANPAINT: '604',
  ONGC: '2475',
  NTPC: '11630',
  POWERGRID: '14977',
  BHARTIARTL: '10604',
  HINDUNILVR: '1394',
  BAJFINANCE: '317',
  EICHERMOT: '910',
  NESTLEIND: '17963',
};

const HIST_DAYS = 20;
const HIST_EVERY_MS = 30 * 60 * 1000;
const HORIZON_BARS = 12;
function delayMs() {
  return Number(process.env.ANGEL_RESEARCH_HIST_DELAY || 50);
}

let lastHistAt = 0;

function resetClock() {
  lastHistAt = 0;
}

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function tapeEmpty(market) {
  return !(market?.nse || []).some((row) => Number(row.last) > 0);
}

function asCandles(bars) {
  return (bars || []).map((b) => ({ open: b.o, high: b.h, low: b.l, close: b.c }));
}

function addTrade(stats, id, kind, title, gross, charges) {
  const net = round2(gross - charges);
  const prev = stats[id] || { trades: 0, wins: 0, losses: 0, grossRs: 0, chargesRs: 0, netRs: 0 };
  stats[id] = {
    trades: prev.trades + 1,
    wins: prev.wins + (net > 0 ? 1 : 0),
    losses: prev.losses + (net > 0 ? 0 : 1),
    grossRs: round2(prev.grossRs + gross),
    chargesRs: round2(prev.chargesRs + charges),
    netRs: round2(prev.netRs + net),
    kind,
    title,
  };
}

function replaySymbol(symbol, candles) {
  const bars = barsFromAngel(candles);
  const stats = {};
  if (bars.length < HORIZON_BARS * 2) return { stats, hours: 0 };
  let hours = 0;
  for (let i = HORIZON_BARS; i + HORIZON_BARS <= bars.length; i += HORIZON_BARS) {
    const prior = hourStats(asCandles(bars.slice(i - HORIZON_BARS, i)));
    if (!prior) continue;
    const hold = bars.slice(i, i + HORIZON_BARS);
    const entry = hold[0].o;
    const exit = hold[hold.length - 1].c;
    if (!(entry > 0 && exit > 0)) continue;
    hours += 1;
    const holdRange = Math.max(
      0.05,
      Math.max(...hold.map((b) => b.h)) - Math.min(...hold.map((b) => b.l)),
    );
    const qty = paperQtyForStock(entry);
    const slot = `${symbol}-h${i}`;

    if (prior.side === 'up') {
      addTrade(stats, `${slot}-stock`, 'stock', `${symbol} EQ`, (exit - entry) * qty, 0);
    }

    if (prior.side === 'up' || prior.side === 'down') {
      const prem = Math.max(1, (Math.abs(prior.dirPct) / 100) * entry * 0.5);
      const signed = prior.side === 'up' ? exit - entry : entry - exit;
      const sell = Math.max(0.05, prem + 0.5 * signed);
      const charges = optionRoundTripCharges(prem, sell, qty);
      addTrade(
        stats,
        `${slot}-option`,
        'option',
        `${symbol} ${prior.side === 'up' ? 'CE' : 'PE'}`,
        (sell - prem) * qty,
        charges,
      );
    }

    if (prior.side !== 'chop') {
      const combined = Math.max(1, (prior.rangePct / 100) * entry);
      const ce = combined / 2;
      const exitComb = holdRange;
      const charges = twoLegRoundTripCharges(ce, exitComb / 2, ce, exitComb / 2, qty);
      addTrade(stats, `${slot}-straddle`, 'straddle', `${symbol} ATM`, (exitComb - combined) * qty, charges);

      const sting = Math.max(1, combined * 0.55);
      const exitSting = holdRange * 0.55;
      const charges2 = twoLegRoundTripCharges(sting / 2, exitSting / 2, sting / 2, exitSting / 2, qty);
      addTrade(stats, `${slot}-strangle`, 'strangle', `${symbol} OTM`, (exitSting - sting) * qty, charges2);
    }
  }
  return { stats, hours };
}

function replayAll(candlesByUnder) {
  const stats = {};
  let hours = 0;
  const names = [];
  for (const [symbol, candles] of Object.entries(candlesByUnder || {})) {
    const row = replaySymbol(symbol, candles);
    Object.assign(stats, row.stats);
    hours += row.hours;
    if (row.hours) names.push(symbol);
  }
  const tapeRun = tape.replayAll(candlesByUnder);
  const finding = tape.bestSetup(tapeRun.setups);
  const makerPack = daily.pickMaker(daily.collectAll(candlesByUnder));
  makerPack.calc = daily.auditLossCalc(candlesByUnder, makerPack);
  makerPack.tenK = daily.playTenK(candlesByUnder);
  const strategy = learnLesson(stats, { positions: [] }, { marketMove: { side: 'hist' }, pass: [] }, new Date());
  if (finding) strategy.tapeFinding = finding;
  if (makerPack.calc) strategy.lossCalc = makerPack.calc;
  if (makerPack.tenK) strategy.tenK = makerPack.tenK;
  if (makerPack.maker) {
    strategy.dailyMaker = makerPack.maker;
    strategy.tapeFinding = { ...(strategy.tapeFinding || {}), dailyMaker: makerPack.maker };
    if (makerPack.maker.netRs > 0 && makerPack.maker.greenPct >= 60 && makerPack.maker.days >= 3) {
      strategy.rule = makerPack.maker.text;
      strategy.confirmed = {
        kind: (makerPack.locked?.id || '').startsWith('buy') ? 'buy' : 'sell',
        label: makerPack.maker.label,
        netRs: makerPack.maker.netRs,
        wins: makerPack.maker.wins,
        trades: makerPack.maker.trades,
        bestName: `${makerPack.maker.greenDays}/${makerPack.maker.days} green days`,
      };
    }
  }
  if (makerPack.learner) {
    strategy.lossLearner = makerPack.learner;
    const book = makerPack.learner.learned;
    if (book && book.netRs > 0 && book.days >= 3 && book.greenPct >= (makerPack.maker?.greenPct || 0)) {
      strategy.rule = makerPack.learner.text;
    }
  }
  if (makerPack.calc?.missed && Number(makerPack.calc.missed.recovered || 0) > 0) {
    strategy.rule = makerPack.calc.text;
  }
  if (makerPack.tenK && makerPack.tenK.trades > 0) {
    strategy.rule = makerPack.tenK.text;
  }
  return { stats, hours, names, strategy, finding, tape: tapeRun, maker: makerPack };
}

function messageOf(result) {
  const n = (result.names || []).length;
  const h = Number(result.hours) || 0;
  const bits = [
    `From last sessions of 5-minute candles (${n} names, ${h} hour windows). Holiday tape empty — not sitting dump.`,
    result.maker?.tenK?.text,
    result.maker?.calc?.text,
    result.maker?.learner?.text,
    result.maker?.maker?.text,
    result.finding?.text,
    result.strategy?.rule,
  ].filter(Boolean);
  const seen = new Set();
  const unique = [];
  for (const bit of bits) {
    if (seen.has(bit)) continue;
    seen.add(bit);
    unique.push(bit);
  }
  let msg = unique.join(' ');
  if (!/Not a guaranteed live profit/i.test(msg)) msg += ' Not a guaranteed live profit.';
  return msg;
}

function checkIdentified(confirmed, histResult) {
  const kind = String(confirmed?.kind || '').toLowerCase();
  if (!kind) return null;
  const sleeve = (sleevesFromStats(histResult?.stats) || []).find((row) => row.kind === kind) || null;
  const hours = Number(histResult?.hours) || 0;
  const names = histResult?.names || [];
  if (!sleeve) {
    return {
      kind,
      label: confirmed.label || kind,
      agree: false,
      netRs: 0,
      trades: 0,
      wins: 0,
      hours,
      names,
      text: `History check: not enough 5m hour windows yet for ${confirmed.label || kind}. Still checking. Not a guaranteed live profit.`,
    };
  }
  const agree = Number(sleeve.netRs) > 0;
  const name = sleeve.bestName ? ` (${sleeve.bestName})` : '';
  return {
    kind: sleeve.kind,
    label: sleeve.label,
    agree,
    netRs: sleeve.netRs,
    trades: sleeve.trades,
    wins: sleeve.wins,
    bestName: sleeve.bestName || '',
    hours,
    names,
    text: agree
      ? `History check: last sessions of 5m candles agree — ${sleeve.label}${name} paid ₹${sleeve.netRs} after brokerage (${sleeve.wins} of ${sleeve.trades} hour windows). Not a guaranteed live profit.`
      : `History check: last sessions of 5m candles do not agree — ${sleeve.label}${name} ₹${sleeve.netRs} after brokerage (${sleeve.wins} of ${sleeve.trades} hour windows). Keep discovering. Not a guaranteed live profit.`,
  };
}

function attachCheck(next, check) {
  if (!check || !next?.strategy) return next;
  next.strategy = { ...next.strategy, histCheck: check };
  const live = String(next.lastMessage || '').trim();
  if (live && !/History check:/i.test(live)) next.lastMessage = `${live} ${check.text}`;
  else if (!live) next.lastMessage = check.text;
  return next;
}

function pickEquity(hits, name) {
  const rows = Array.isArray(hits) ? hits : [];
  const want = String(name || '')
    .toUpperCase()
    .trim();
  return (
    rows.find((h) => String(h.tradingsymbol || h.symbol || '').toUpperCase() === want) ||
    rows.find((h) => String(h.tradingsymbol || h.symbol || '').toUpperCase() === `${want}-EQ`) ||
    rows[0] ||
    null
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function istStamp(d) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

async function resolveTokens(account, api, cached = {}) {
  const tokens = [];
  if (!account) return tokens;
  for (const name of UNIVERSE) {
    const cachedTok = cached[name] || TOKEN_FALLBACK[name];
    if (cachedTok && (cached[name] || typeof api?.searchScrip !== 'function')) {
      tokens.push({ symbol: name, token: String(cachedTok) });
      continue;
    }
    if (typeof api?.searchScrip === 'function') {
      try {
        const hits = await api.searchScrip(account, 'NSE', name);
        const hit = pickEquity(hits, name);
        const tok = String(hit?.symboltoken || hit?.token || cachedTok || '').trim();
        if (tok) {
          tokens.push({ symbol: name, token: tok });
          continue;
        }
      } catch {
        // fall through to hardcoded token
      }
    }
    if (cachedTok) tokens.push({ symbol: name, token: String(cachedTok) });
  }
  return tokens;
}

async function fetchCandles(account, api, tokens, now = new Date()) {
  const out = {};
  if (!account || typeof api?.getCandleData !== 'function') return out;
  const fromdate = istStamp(new Date(now.getTime() - HIST_DAYS * 86400000));
  const todate = istStamp(now);
  for (const row of tokens || []) {
    try {
      const candles = await api.getCandleData(account, {
        exchange: 'NSE',
        symboltoken: String(row.token),
        interval: 'FIVE_MINUTE',
        fromdate,
        todate,
      });
      if (Array.isArray(candles) && candles.length >= HORIZON_BARS * 2) out[row.symbol] = candles;
    } catch {
      // Skip this name. Other names still replay.
    }
    const wait = delayMs();
    if (wait > 0) await sleep(wait);
  }
  return out;
}

function stale(now) {
  return lastHistAt > 0 && now.getTime() - lastHistAt < HIST_EVERY_MS;
}

function hasStats(hist) {
  return hist && hist.stats && Object.keys(hist.stats).length > 0;
}

async function fetchReplay(account, api, state, now) {
  const tokens = await resolveTokens(account, api, state?.hist?.tokens || {});
  const candles = await fetchCandles(account, api, tokens, now);
  const result = replayAll(candles);
  lastHistAt = now.getTime();
  return { tokens, result };
}

function applyEmptyTape(next, tokens, result, now) {
  if (!result.names.length) {
    const emptyMsg =
      'Holiday tape empty. Angel 5m candles did not return enough bars yet. Still discovering a sleeve — not sitting dump. Live trade is not allowed.';
    next.hist = {
      ...(next.hist || {}),
      active: true,
      at: now.toISOString(),
      names: [],
      hours: 0,
      tokens: Object.fromEntries(tokens.map((t) => [t.symbol, t.token])),
      message: hasStats(next.hist) ? next.hist.message : emptyMsg,
    };
    next.lastMessage = next.hist.message;
    return next;
  }
  next.hist = {
    active: true,
    at: now.toISOString(),
    names: result.names,
    hours: result.hours,
    stats: result.stats,
    strategy: result.strategy,
    finding: result.finding || null,
    maker: slimMaker(result.maker),
    tape: { setups: result.tape?.setups || [], events: result.tape?.events || 0, names: result.tape?.names || [] },
    tokens: Object.fromEntries(tokens.map((t) => [t.symbol, t.token])),
    message: messageOf(result),
  };
  next.strategy = result.strategy;
  next.lastMessage = next.hist.message;
  return next;
}

function slimScore(row) {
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
    text: row.text,
    dayRows: (row.dayRows || []).slice(0, 20),
  };
}

function slimLearner(row) {
  if (!row) return null;
  return {
    redDates: (row.redDates || []).slice(0, 20),
    redDays: row.redDays || 0,
    lesson: slimScore(row.lesson),
    warn: row.warn || null,
    learned: slimScore(row.learned),
    others: (row.others || []).slice(0, 6).map(slimScore),
    text: row.text || '',
  };
}

function slimMaker(pack) {
  if (!pack) return null;
  return {
    locked: pack.locked || null,
    maker: pack.maker || null,
    learner: slimLearner(pack.learner),
    calc: pack.calc
      ? { missed: pack.calc.missed || null, marks: (pack.calc.marks || []).slice(0, 6), text: pack.calc.text || '' }
      : null,
    tenK: pack.tenK
      ? {
          capitalRs: pack.tenK.capitalRs,
          endRs: pack.tenK.endRs,
          names: pack.tenK.names || [],
          trades: pack.tenK.trades,
          wins: pack.tenK.wins,
          chargesRs: pack.tenK.chargesRs,
          netRs: pack.tenK.netRs,
          days: pack.tenK.days,
          greenDays: pack.tenK.greenDays,
          redDays: pack.tenK.redDays,
          greenPct: pack.tenK.greenPct,
          avgDayRs: pack.tenK.avgDayRs,
          dayRows: (pack.tenK.dayRows || []).slice(0, 20),
          text: pack.tenK.text || '',
        }
      : null,
    slices: (pack.slices || []).slice(0, 8),
    setups: (pack.setups || []).slice(0, 8),
  };
}

function applyMaker(next, pack) {
  const maker = pack?.maker;
  const learner = pack?.learner;
  const calc = pack?.calc;
  const tenK = pack?.tenK;
  if (!next.strategy) return next;
  if (maker) {
    next.strategy = {
      ...next.strategy,
      dailyMaker: maker,
      tapeFinding: { ...(next.strategy.tapeFinding || {}), dailyMaker: maker },
    };
  }
  if (learner) {
    next.strategy = { ...next.strategy, lossLearner: learner };
  }
  if (calc) {
    next.strategy = { ...next.strategy, lossCalc: calc };
  }
  if (tenK) {
    next.strategy = { ...next.strategy, tenK };
  }
  const live = String(next.lastMessage || '');
  const add = tenK?.text || calc?.text || learner?.text || maker?.text;
  if (add && !/₹10,000 book:|Loss calc:|Loss-day lesson:|Daily profit maker:|Daily scan:/i.test(live)) {
    next.lastMessage = `${live} ${add}`.trim();
  }
  return next;
}

function applyIdentifiedCheck(next, tokens, result, now) {
  const check = checkIdentified(next.strategy?.confirmed, result);
  const finding = result.finding || null;
  const makerPack = slimMaker(result.maker);
  next.hist = {
    ...(next.hist || {}),
    active: false,
    at: now.toISOString(),
    names: result.names,
    hours: result.hours,
    stats: result.stats,
    strategy: result.strategy,
    check,
    finding,
    maker: makerPack,
    tape: { setups: result.tape?.setups || [], events: result.tape?.events || 0, names: result.tape?.names || [] },
    tokens: Object.fromEntries(tokens.map((t) => [t.symbol, t.token])),
    message: [check?.text, makerPack?.maker?.text || finding?.text].filter(Boolean).join(' '),
  };
  if (check) attachCheck(next, check);
  if (finding && next.strategy) {
    next.strategy = { ...next.strategy, tapeFinding: finding };
    const live = String(next.lastMessage || '');
    if (finding.text && !/Entry finding:|Entry scan:/i.test(live)) {
      next.lastMessage = `${live} ${finding.text}`.trim();
    }
  }
  return applyMaker(next, makerPack);
}

async function runHistory({ account, api, state, market, now = new Date() } = {}) {
  const next = state || {};
  const empty = tapeEmpty(market);
  const confirmed = next.strategy?.confirmed;
  if (!empty && !confirmed?.kind) {
    if (next.hist) next.hist = { ...next.hist, active: false };
    return next;
  }
  if (stale(now) && hasStats(next.hist)) {
    if (empty) {
      next.hist = { ...next.hist, active: true };
      if (next.hist.strategy) next.strategy = next.hist.strategy;
      if (next.hist.message) next.lastMessage = next.hist.message;
    } else {
      if (next.hist.check) attachCheck(next, next.hist.check);
      if (next.hist.finding && next.strategy) {
        next.strategy = { ...next.strategy, tapeFinding: next.hist.finding };
      }
      if (next.hist.maker) applyMaker(next, next.hist.maker);
      if (next.hist) next.hist = { ...next.hist, active: false };
    }
    return next;
  }
  const { tokens, result } = await fetchReplay(account, api, next, now);
  if (empty) return applyEmptyTape(next, tokens, result, now);
  if (!result.names.length) return next;
  return applyIdentifiedCheck(next, tokens, result, now);
}

async function runIfTapeEmpty(args) {
  return runHistory(args);
}

function histPlans(hist) {
  const seen = new Set(hist?.names || []);
  return UNIVERSE.filter((name) => !seen.has(name))
    .slice(0, 12)
    .map((name) => ({
      id: `${name}-stock-hist`,
      title: `${name} EQ`,
      kind: 'stock',
      expectedNetRs: null,
      chargesRs: null,
      hourMovePct: null,
      hourSide: 'hist',
    }));
}

function histActive(state) {
  return state?.hist?.active === true && hasStats(state.hist);
}

module.exports = {
  UNIVERSE,
  HIST_DAYS,
  HIST_EVERY_MS,
  HORIZON_BARS,
  tapeEmpty,
  replaySymbol,
  replayAll,
  messageOf,
  resolveTokens,
  fetchCandles,
  runIfTapeEmpty,
  runHistory,
  checkIdentified,
  histPlans,
  histActive,
  resetClock,
  pickEquity,
};
