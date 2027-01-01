/**
 * 5m tape: buyer entry, seller entry, trap, money lost.
 * Only buy or sell. Exit is the edge. Never live-trades.
 */
'use strict';

const { barsFromAngel, paperQtyForStock } = require('./research-lab');

const SETUPS = ['buyer-entry', 'seller-entry', 'trap-buyers', 'trap-sellers'];
const EXITS = ['opposite', '3bar'];
const LOOK = 12;
const IMPULSE = 1.2;
const BLOW = 1.5;

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function medianRange(bars, i) {
  const slice = bars
    .slice(Math.max(0, i - 20), i)
    .map((b) => b.range)
    .filter((r) => r > 0)
    .sort((a, b) => a - b);
  if (!slice.length) return 0;
  return slice[Math.floor(slice.length / 2)] || 0;
}

function tagBar(bars, i) {
  if (!bars || i < 3 || i >= bars.length) return null;
  const b = bars[i];
  const med = medianRange(bars, i);
  if (!(b.range > 0)) return null;
  const prior = bars.slice(Math.max(0, i - LOOK), i);
  if (prior.length < 3) return null;
  const priorHi = Math.max(...prior.map((x) => x.h));
  const priorLo = Math.min(...prior.map((x) => x.l));
  const impulse = med > 0 && b.range >= med * IMPULSE;
  const sweepHigh = b.h > priorHi && b.c < priorHi && b.c <= b.o;
  const sweepLow = b.l < priorLo && b.c > priorLo && b.c >= b.o;
  const run = bars.slice(Math.max(0, i - 6), i);
  const runDir = run.length ? run[run.length - 1].c - run[0].o : 0;
  const sellerClose = b.c < b.o && b.h - b.c >= 0.55 * b.range;
  const buyerClose = b.c > b.o && b.c - b.l >= 0.55 * b.range;
  const blowBuyers = impulse && sellerClose && runDir > 0 && b.range >= med * BLOW;
  const blowSellers = impulse && buyerClose && runDir < 0 && b.range >= med * BLOW;
  if (sweepHigh || blowBuyers) return { type: 'trap-buyers', side: 'sell', i };
  if (sweepLow || blowSellers) return { type: 'trap-sellers', side: 'buy', i };
  if (impulse && buyerClose) return { type: 'buyer-entry', side: 'buy', i };
  if (impulse && sellerClose) return { type: 'seller-entry', side: 'sell', i };
  return null;
}

function against(side, ev) {
  if (!ev) return false;
  if (side === 'buy') return ev.side === 'sell' || ev.type === 'trap-buyers';
  return ev.side === 'buy' || ev.type === 'trap-sellers';
}

function takeTrade(bars, signalI, side, exitMode, opts = {}) {
  const start = signalI + 1;
  if (!bars[start] || !(bars[start].o > 0)) return null;
  const entry = Number(opts.entry) > 0 ? Number(opts.entry) : bars[start].o;
  const defaultHold = exitMode === '3bar' ? 2 : 12;
  const maxHold = Number(opts.maxHold) > 0 ? Math.floor(Number(opts.maxHold)) : defaultHold;
  const lastI = Math.min(bars.length - 1, start + maxHold);
  for (let j = start; j <= lastI; j++) {
    if (j === start) continue;
    const ev = tagBar(bars, j);
    if (against(side, ev)) {
      let px = bars[j].c;
      if (opts.exitAt === 'prior' && j > 0 && bars[j - 1]?.c > 0) px = bars[j - 1].c;
      else if (opts.exitAt === 'open' && bars[j].o > 0) px = bars[j].o;
      return { entry, exit: px, bars: j - start, why: ev.type };
    }
    if (exitMode === '3bar' && j - start >= maxHold) return { entry, exit: bars[j].c, bars: j - start, why: '3bar' };
  }
  if (lastI <= start) return null;
  return { entry, exit: bars[lastI].c, bars: lastI - start, why: 'time' };
}

function addTrade(stats, id, kind, title, setup, exitMode, gross) {
  const net = round2(gross);
  const prev = stats[id] || { trades: 0, wins: 0, losses: 0, grossRs: 0, chargesRs: 0, netRs: 0 };
  stats[id] = {
    trades: prev.trades + 1,
    wins: prev.wins + (net > 0 ? 1 : 0),
    losses: prev.losses + (net > 0 ? 0 : 1),
    grossRs: round2(prev.grossRs + gross),
    chargesRs: 0,
    netRs: round2(prev.netRs + net),
    kind,
    title,
    setup,
    exit: exitMode,
    side: kind,
  };
}

function replaySymbol(symbol, candles) {
  const bars = barsFromAngel(candles);
  const stats = {};
  let events = 0;
  if (bars.length < LOOK + 4) return { stats, events: 0 };
  for (let i = LOOK; i < bars.length - 2; i++) {
    const ev = tagBar(bars, i);
    if (!ev) continue;
    events += 1;
    for (const exitMode of EXITS) {
      const fill = takeTrade(bars, i, ev.side, exitMode);
      if (!fill || !(fill.exit > 0)) continue;
      const qty = paperQtyForStock(fill.entry);
      const gross = ev.side === 'buy' ? (fill.exit - fill.entry) * qty : (fill.entry - fill.exit) * qty;
      addTrade(
        stats,
        `${symbol}-${ev.side}-${ev.type}-exit-${exitMode}-${i}`,
        ev.side,
        `${symbol} ${ev.type}`,
        ev.type,
        exitMode,
        gross,
      );
    }
  }
  return { stats, events };
}

function replayAll(candlesByUnder) {
  const stats = {};
  let events = 0;
  const names = [];
  for (const [symbol, candles] of Object.entries(candlesByUnder || {})) {
    const row = replaySymbol(symbol, candles);
    Object.assign(stats, row.stats);
    events += row.events;
    if (row.events) names.push(symbol);
  }
  return { stats, events, names, setups: scoreSetups(stats) };
}

function scoreSetups(stats) {
  const by = {};
  for (const [id, row] of Object.entries(stats || {})) {
    const m = /-(buy|sell)-(buyer-entry|seller-entry|trap-buyers|trap-sellers)-exit-(opposite|3bar)-/.exec(id);
    if (!m) continue;
    const key = `${m[1]}-${m[2]}-exit-${m[3]}`;
    const b = by[key] || {
      id: key,
      side: m[1],
      setup: m[2],
      exit: m[3],
      trades: 0,
      wins: 0,
      netRs: 0,
      winPct: 0,
      label: m[1] === 'buy' ? 'buyer-side' : 'seller-side',
    };
    b.trades += Number(row.trades) || 0;
    b.wins += Number(row.wins) || 0;
    b.netRs = round2(b.netRs + (Number(row.netRs) || 0));
    by[key] = b;
  }
  return Object.values(by)
    .map((row) => {
      const winPct = row.trades ? round2((100 * row.wins) / row.trades) : 0;
      const next = { ...row, winPct };
      return { ...next, text: textOf(next) };
    })
    .sort((a, b) => b.netRs - a.netRs || b.winPct - a.winPct || b.trades - a.trades);
}

function textOf(row) {
  const setup =
    row.setup === 'trap-buyers'
      ? 'buyers got trapped (stops taken)'
      : row.setup === 'trap-sellers'
        ? 'sellers got trapped (stops taken)'
        : row.setup === 'buyer-entry'
          ? 'buyers entered'
          : 'sellers entered';
  const exit = row.exit === '3bar' ? 'exit in 15 minutes or on the opposite print' : 'exit on the opposite print or trap';
  const p = row.trades ? `${row.wins} of ${row.trades} (${row.winPct}%)` : 'no sample';
  if (!(row.netRs > 0) || row.trades < 8) {
    return `Entry scan: after ${setup}, ${row.side} then ${exit} did not pay after brokerage (${p}, ₹${row.netRs}). Keep discovering. Not a guaranteed live profit.`;
  }
  return `Entry finding: after ${setup}, ${row.side} and ${exit}. Paid ₹${row.netRs} after brokerage (${p}). Probability on this 5m sample only. Not a guaranteed live profit.`;
}

function bestSetup(statsOrSetups) {
  const rows = Array.isArray(statsOrSetups) ? statsOrSetups : scoreSetups(statsOrSetups);
  const paid = rows.filter((r) => r.trades >= 8 && r.netRs > 0 && r.winPct >= 50);
  return paid[0] || rows[0] || null;
}

module.exports = {
  SETUPS,
  EXITS,
  LOOK,
  tagBar,
  takeTrade,
  replaySymbol,
  replayAll,
  scoreSetups,
  bestSetup,
  textOf,
};
