/**
 * Rank paper straddle / strangle / 5m-mix ideas after F&O charges.
 * A small gross win is a loss once brokerage, STT and GST hit. Not a guaranteed live profit.
 */
'use strict';

const { twoLegRoundTripCharges, optionRoundTripCharges } = require('./option-charges');

const HORIZON_MIN = 60;
const CAPTURE = 0.55;

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function clamp(n, lo = 0, hi = 100) {
  return Math.max(lo, Math.min(hi, n));
}

function timeMs(raw) {
  if (raw == null || raw === '') return 0;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw > 1e12) return raw;
    if (raw > 1e9) return raw * 1000;
    return 0;
  }
  const s = String(raw).trim();
  const n = Number(s);
  if (n > 1e9) return n > 1e12 ? n : n * 1000;
  if (/^\d{4}-\d{2}-\d{2}/.test(s) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) {
    const iso = s.includes('T') ? s : s.replace(' ', 'T');
    const d = Date.parse(/^\d{4}-\d{2}-\d{2}T/.test(iso) ? `${iso}+05:30` : `${iso}T00:00:00+05:30`);
    if (Number.isFinite(d)) return d;
  }
  const d = Date.parse(s);
  return Number.isFinite(d) ? d : 0;
}

function barsFromAngel(rows) {
  return (rows || [])
    .map((row) => {
      const o = Number(Array.isArray(row) ? row[1] : row.open);
      const h = Number(Array.isArray(row) ? row[2] : row.high);
      const l = Number(Array.isArray(row) ? row[3] : row.low);
      const c = Number(Array.isArray(row) ? row[4] : row.close);
      if (!(o > 0 && c > 0 && h > 0 && l > 0)) return null;
      const t = timeMs(Array.isArray(row) ? row[0] : row.time || row.timestamp);
      const v = Number(Array.isArray(row) ? row[5] : row.volume);
      return { o, h, l, c, range: h - l, t, v: v > 0 ? v : 0 };
    })
    .filter(Boolean);
}

function hourStats(candles) {
  const bars = barsFromAngel(candles);
  if (bars.length < 3) return null;
  const last12 = bars.slice(-12);
  const hi = Math.max(...last12.map((b) => b.h));
  const lo = Math.min(...last12.map((b) => b.l));
  const close = last12[last12.length - 1].c;
  const first = last12[0].o;
  const rangePct = close > 0 ? ((hi - lo) / close) * 100 : 0;
  const dirPct = first > 0 ? ((close - first) / first) * 100 : 0;
  const ranges = bars.slice(-20).map((b) => b.range);
  const sorted = [...ranges].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] || 0;
  const last = bars[bars.length - 1];
  const impulse = median > 0 && last.range >= median * 1.2;
  const bull = last.c > last.o;
  return {
    rangePct: round2(rangePct),
    dirPct: round2(dirPct),
    impulse,
    side: dirPct > 0.15 ? 'up' : dirPct < -0.15 ? 'down' : 'chop',
    bull,
  };
}

function fallbackHour(pack) {
  const day = Math.max(
    Math.abs(Number(pack.movePct) || 0),
    Math.abs(Number(pack.changePct) || 0),
    Math.abs(Number(pack.gapPct) || 0),
  );
  return {
    rangePct: round2(Math.min(day, 4) * 0.45 || 0.4),
    dirPct: round2((Number(pack.changePct) || 0) * 0.35),
    impulse: pack.state === 'extending',
    side: (Number(pack.changePct) || 0) > 0.4 ? 'up' : (Number(pack.changePct) || 0) < -0.4 ? 'down' : 'chop',
    bull: (Number(pack.changePct) || 0) >= 0,
  };
}

function expectedGross(pack, hour, kind) {
  const lot = Math.max(1, Math.floor(Number(pack.lotSize) || 1));
  const spot = Number(pack.spot) || 0;
  const combined = Number(pack.combined) || Number(pack.ce?.ltp || 0) + Number(pack.pe?.ltp || 0);
  if (!(spot > 0) || !(combined > 0)) return { grossRs: 0, rangeRs: 0, lot, combined };
  const rangeRs = spot * ((Number(hour.rangePct) || 0) / 100);
  const wing = kind.includes('strangle') ? 0.35 : 0.15;
  let capture = CAPTURE;
  if (kind.startsWith('impulse')) capture = hour.impulse ? 0.7 : 0.25;
  const grossPer = rangeRs * capture - combined * (0.25 + wing);
  return { grossRs: round2(grossPer * lot), rangeRs: round2(rangeRs), lot, combined: round2(combined) };
}

function chargesOf(pack, lot) {
  const ce = Number(pack.ce?.ltp) || 0;
  const pe = Number(pack.pe?.ltp) || 0;
  if (ce > 0 && pe > 0) return twoLegRoundTripCharges(ce, ce, pe, pe, lot);
  if (ce > 0) return optionRoundTripCharges(ce, ce, lot);
  return 0;
}

function scoreIdea(pack, hour, kind) {
  const long = pack.kind !== 'short';
  const { grossRs, rangeRs, lot, combined } = expectedGross(pack, hour, kind);
  const chargesRs = chargesOf(pack, lot);
  const netRs = round2(grossRs - chargesRs);
  const chargesEat = netRs <= 0;
  let score = Number(pack.score) || 40;
  score += Math.min(20, Math.max(-20, netRs / 200));
  if (kind.startsWith('impulse') && hour.impulse) score += 8;
  if (!long) score -= 25;
  if (chargesEat) score -= 18;
  const label = pack.label || pack.under;
  const mix = kind.startsWith('impulse') ? '5m impulse + ' : '';
  const sleeve = kind.includes('strangle') ? 'Strangle' : 'Straddle';
  const cePx = Number(pack.ce?.ltp);
  const pePx = Number(pack.pe?.ltp);
  return {
    id: `${pack.under || pack.id}-${kind}`,
    kind,
    sleeve,
    mix: mix.trim(),
    title: `${mix}${label} ${sleeve.toLowerCase()}`,
    under: pack.under || pack.id,
    label,
    strike: pack.strike || null,
    ceStrike: pack.ceStrike || pack.strike || null,
    peStrike: pack.peStrike || pack.strike || null,
    expiry: pack.expiry || '',
    lotSize: lot,
    spot: pack.spot || null,
    combined,
    ce: pack.ce || null,
    pe: pack.pe || null,
    hourMovePct: hour.rangePct,
    hourSide: hour.side,
    impulse: hour.impulse === true,
    expectedGrossRs: grossRs,
    chargesRs,
    expectedNetRs: netRs,
    chargesEat,
    rangeRs,
    amountRs: round2(lot * ((cePx || 0) + (pePx || 0))),
    score: clamp(Math.round(score)),
    long,
    paperOnly: true,
    liveTrading: false,
    why: [
      `${label} 1h range ~${hour.rangePct}% (${hour.side}${hour.impulse ? ', 5m impulse' : ''}).`,
      `Premium ₹${combined} · expected gross ₹${grossRs} · Zerodha-style F&O charges ₹${chargesRs} · net ₹${netRs}.`,
      chargesEat
        ? 'Charges eat this idea — a small gross win would still be a paper loss. Not a paper test.'
        : 'Paper rank after charges. Not a guaranteed live profit.',
      'Research only. Live trade is not allowed.',
    ],
  };
}

function marketMoveOf({ market, candlesByUnder } = {}) {
  const nifty = (market?.indices || []).find((i) => /nifty/i.test(`${i.label || ''} ${i.symbol || ''}`));
  const hour = hourStats(candlesByUnder?.NIFTY) || fallbackHour(nifty || {});
  const nse = (market?.nse || []).filter((r) => (r.last || 0) > 0);
  const up = nse.filter((r) => (r.changePct || 0) > 0).length;
  const down = nse.filter((r) => (r.changePct || 0) < 0).length;
  const side = hour.side;
  const text =
    side === 'up'
      ? `Next hour looks up (${hour.rangePct}% recent range, Nifty ${nifty?.changePct ?? '—'}%).`
      : side === 'down'
        ? `Next hour looks down (${hour.rangePct}% recent range, Nifty ${nifty?.changePct ?? '—'}%).`
        : `Next hour looks choppy (${hour.rangePct}% recent range). Direction is not clean.`;
  return {
    side,
    hourMovePct: hour.rangePct,
    niftyPct: nifty?.changePct ?? null,
    breadthUp: up,
    breadthDown: down,
    text,
  };
}

function rankLab({ market, candlesByUnder } = {}) {
  const ideas = [];
  const hourOf = (pack) => hourStats(candlesByUnder?.[pack.under]) || fallbackHour(pack);
  for (const pack of market?.straddles || []) {
    const hour = hourOf(pack);
    ideas.push(scoreIdea(pack, hour, 'straddle'));
    if (hour.impulse) ideas.push(scoreIdea(pack, hour, 'impulse-straddle'));
  }
  for (const pack of market?.strangles || []) {
    const hour = hourOf(pack);
    ideas.push(scoreIdea(pack, hour, 'strangle'));
    if (hour.impulse) ideas.push(scoreIdea(pack, hour, 'impulse-strangle'));
  }
  ideas.sort(
    (a, b) =>
      Number(b.expectedNetRs) - Number(a.expectedNetRs) ||
      Number(b.score) - Number(a.score) ||
      String(a.under).localeCompare(String(b.under)),
  );
  const ranked = ideas.slice(0, 16);
  const pass = ranked.filter((r) => r.long && !r.chargesEat);
  return {
    ranked,
    pass,
    best: pass[0] || ranked[0] || null,
    marketMove: marketMoveOf({ market, candlesByUnder }),
    disclaimer:
      'Paper rank after Zerodha-style F&O charges. A small gross win can still be a loss. Not a guaranteed live profit. Live trade is not allowed.',
  };
}

function paperQtyForStock(px) {
  const n = Number(px);
  if (!(n > 0)) return 1;
  return Math.max(1, Math.floor(10_000 / n));
}

/** Stocks or a single option. Straddles go through rankLab after charges. Never a live sell. */
function paperIntentFromTape(idea) {
  if (!idea || idea.id === 'stand-down' || idea.liveTrading) return null;
  if (idea.right === 'STRADDLE' || idea.right === 'STRANGLE') return null;
  const px = Number(idea.ltp);
  const symbol = String(idea.symbol || '')
    .toUpperCase()
    .trim();
  if (!symbol || !(px > 0)) return null;
  const isOpt = idea.sleeve === 'Options' || idea.sleeve === 'Commodity';
  const strike = Number(idea.strike);
  if (isOpt && strike > 0 && px >= strike) return null;
  if (!isOpt && idea.right === 'PE') return null;
  const lot = Math.max(1, Math.floor(Number(idea.lotSize) || 1));
  const qty = isOpt ? lot : paperQtyForStock(px);
  return {
    action: 'buy',
    strategyId: idea.id,
    kind: isOpt ? 'option' : 'stock',
    symbol,
    name: idea.instrument || idea.title,
    qty,
    lots: isOpt ? 1 : undefined,
    lotSize: isOpt ? lot : 1,
    px,
    right: isOpt && (idea.right === 'CE' || idea.right === 'PE') ? idea.right : undefined,
    strike: idea.strike || undefined,
    expiry: idea.expiry || undefined,
    under: idea.under,
    token: idea.token,
    exchange: idea.exchange || (isOpt ? 'NFO' : 'NSE'),
  };
}

function paperIntentFromIdea(row) {
  if (!row || !row.long || row.chargesEat) return null;
  const ce = row.ce;
  const pe = row.pe;
  const lot = Math.max(1, Math.floor(Number(row.lotSize) || 1));
  const cePx = Number(ce?.ltp);
  const pePx = Number(pe?.ltp);
  const ceSym = String(ce?.symbol || '')
    .toUpperCase()
    .trim();
  const peSym = String(pe?.symbol || '')
    .toUpperCase()
    .trim();
  if (!ceSym || !peSym || !(cePx > 0) || !(pePx > 0)) return null;
  const right = row.kind.includes('strangle') ? 'STRANGLE' : 'STRADDLE';
  const leg = (symbol, px, side, token, strike) => ({
    action: 'buy',
    symbol,
    name: `${row.under || ''} ${strike ?? ''} ${side}`.trim(),
    kind: 'option',
    qty: lot,
    lots: 1,
    lotSize: lot,
    px,
    right: side,
    strike: strike ?? undefined,
    expiry: row.expiry,
    under: row.under,
    token,
    exchange: ce?.exchange || 'NFO',
  });
  return {
    action: 'straddle',
    strategyId: row.id,
    kind: 'option',
    right,
    symbol: ceSym,
    name: row.title,
    qty: lot,
    lots: 1,
    lotSize: lot,
    px: round2(cePx + pePx),
    under: row.under,
    strike: row.strike,
    expiry: row.expiry,
    exchange: ce?.exchange || 'NFO',
    legs: [
      leg(ceSym, cePx, 'CE', ce?.token, row.ceStrike || row.strike),
      leg(peSym, pePx, 'PE', pe?.token, row.peStrike || row.strike),
    ],
  };
}

module.exports = {
  HORIZON_MIN,
  barsFromAngel,
  timeMs,
  hourStats,
  fallbackHour,
  rankLab,
  scoreIdea,
  paperIntentFromIdea,
  paperIntentFromTape,
  paperQtyForStock,
  marketMoveOf,
};
