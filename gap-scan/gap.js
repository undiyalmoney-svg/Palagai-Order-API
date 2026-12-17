'use strict';

const MIN_GAP_PCT = 0.5;

/** One pick per theme so TCS+INFY+TECHM+WIPRO is one IT bet, not four. */
const THEMES = {
  IT: ['TCS', 'INFY', 'WIPRO', 'TECHM', 'HCLTECH'],
  BANK: ['HDFCBANK', 'ICICIBANK', 'KOTAKBANK', 'SBIN', 'AXISBANK'],
  AUTO: ['BAJAJ-AUTO', 'M&M', 'MARUTI', 'EICHERMOT', 'TATAMOTORS'],
  NBFC: ['BAJFINANCE', 'BAJAJFINSV', 'SHRIRAMFIN'],
  METAL: ['TATASTEEL', 'JSWSTEEL', 'HINDALCO'],
  ENERGY: ['RELIANCE', 'ONGC', 'NTPC', 'POWERGRID', 'COALINDIA'],
  FMCG: ['HINDUNILVR', 'ITC', 'NESTLEIND', 'BRITANNIA', 'TATACONSUM'],
  PHARMA: ['SUNPHARMA', 'CIPLA', 'DRREDDY', 'APOLLOHOSP'],
};

const THEME_OF = Object.fromEntries(
  Object.entries(THEMES).flatMap(([theme, names]) => names.map((n) => [n, theme])),
);

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function tokenOf(quote) {
  return String(quote?.symbolToken || quote?.symboltoken || quote?.token || '').trim();
}

function symbolOf(quote) {
  return String(quote?.tradingSymbol || quote?.tradingsymbol || quote?.symbol || '')
    .toUpperCase()
    .trim();
}

function themeOf(symbol) {
  const key = String(symbol || '')
    .toUpperCase()
    .trim();
  return THEME_OF[key] || key;
}

function optionSideOf(side) {
  if (side === 'up') return 'CE';
  if (side === 'down') return 'PE';
  return null;
}

/**
 * Continuation is last vs today's open, not vs previous close.
 * Extending = last still on the gap side of the open (including last == open).
 */
function continuationOf(open, prevClose, last, side) {
  if (!(open > 0 && prevClose > 0 && last > 0)) {
    return { state: 'wait', vsOpenPct: null, remain: null };
  }
  const vsOpenPct = round2(((last - open) / open) * 100);
  const gap = open - prevClose;
  const remain = gap !== 0 ? round2((last - prevClose) / gap) : null;
  let state = 'flat';
  if (side === 'up') {
    if (last >= open) state = 'extending';
    else if (last > prevClose) state = 'fading';
    else state = 'filled';
  } else if (side === 'down') {
    if (last <= open) state = 'extending';
    else if (last < prevClose) state = 'fading';
    else state = 'filled';
  }
  return { state, vsOpenPct, remain };
}

function emptyPicks() {
  return { up: [], down: [], minGapPct: MIN_GAP_PCT };
}

/**
 * Correct stocks: gap at least 0.5%, last still holds the open, one name per sector.
 * Rank by how far last has run past the open, not by overnight gap size.
 */
function pickStocks(rows, opts = {}) {
  const minGapPct = Number.isFinite(Number(opts.minGapPct)) ? Number(opts.minGapPct) : MIN_GAP_PCT;
  const list = Array.isArray(rows) ? rows : [];
  const ready = list.filter((r) => {
    if (r?.kind === 'index') return false;
    if (r?.side !== 'up' && r?.side !== 'down') return false;
    if (Math.abs(r.gapPct || 0) < minGapPct) return false;
    return r.state === 'extending';
  });
  const best = new Map();
  for (const row of ready) {
    const key = `${row.side}:${row.theme || themeOf(row.symbol || row.id)}`;
    const cur = best.get(key);
    if (!cur || Math.abs(row.vsOpenPct || 0) > Math.abs(cur.vsOpenPct || 0)) {
      best.set(key, row);
    }
  }
  const picks = [...best.values()];
  const byRun = (a, b) => Math.abs(b.vsOpenPct || 0) - Math.abs(a.vsOpenPct || 0);
  return {
    up: picks.filter((r) => r.side === 'up').sort(byRun),
    down: picks.filter((r) => r.side === 'down').sort(byRun),
    minGapPct,
  };
}

/**
 * Gap is today's open vs previous close — not last vs previous close.
 * Angel FULL quote `close` is the previous close while the session is live.
 */
function rowFromQuote(inst, quote) {
  const open = num(quote?.open);
  const prevClose = num(
    quote?.close ?? quote?.previousclose ?? quote?.closeprevious ?? quote?.prevclose,
  );
  const last = num(quote?.ltp ?? quote?.lasttradedprice ?? quote?.last_traded_price ?? quote?.lastPrice);
  const ready = open > 0 && prevClose > 0;
  const gapPts = ready ? round2(open - prevClose) : null;
  const gapPct = ready ? round2(((open - prevClose) / prevClose) * 100) : null;
  let side = 'wait';
  if (ready) {
    if (gapPts > 0) side = 'up';
    else if (gapPts < 0) side = 'down';
    else side = 'flat';
  }
  const filled =
    ready &&
    last > 0 &&
    ((side === 'up' && last <= prevClose) || (side === 'down' && last >= prevClose));
  const cont = continuationOf(ready ? open : 0, prevClose, last, side);
  const symbol = inst.symbol;
  return {
    id: inst.id,
    symbol,
    label: inst.label,
    kind: inst.kind,
    exchange: inst.exchange,
    open: ready ? open : null,
    prevClose: prevClose > 0 ? prevClose : null,
    last: last > 0 ? last : null,
    gapPts,
    gapPct,
    side,
    filled: !!filled,
    state: cont.state,
    vsOpenPct: cont.vsOpenPct,
    remain: cont.remain,
    theme: themeOf(symbol || inst.id),
    optionSide: optionSideOf(side),
  };
}

function splitSides(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const up = list.filter((r) => r.side === 'up').sort((a, b) => (b.gapPct || 0) - (a.gapPct || 0));
  const down = list.filter((r) => r.side === 'down').sort((a, b) => (a.gapPct || 0) - (b.gapPct || 0));
  const rest = list.filter((r) => r.side !== 'up' && r.side !== 'down');
  return { up, down, rest };
}

function matchQuote(inst, quote) {
  if (!quote) return false;
  if (inst.token && tokenOf(quote) === String(inst.token)) return true;
  const got = symbolOf(quote);
  const aliases = (inst.aliases || [inst.symbol]).map((s) => String(s).toUpperCase());
  return aliases.includes(got) || aliases.includes(got.replace(/-EQ$/, ''));
}

module.exports = {
  MIN_GAP_PCT,
  THEMES,
  num,
  round2,
  tokenOf,
  symbolOf,
  themeOf,
  optionSideOf,
  continuationOf,
  emptyPicks,
  pickStocks,
  rowFromQuote,
  splitSides,
  matchQuote,
};
