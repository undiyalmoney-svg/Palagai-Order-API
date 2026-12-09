'use strict';

const fs = require('fs');
const path = require('path');
const { BOOKS } = require('./books');
const { STRATEGIES } = require('./strategies');
const { stakeCapital, tradePnl, nextPlan } = require('./simulate');

function filePath() {
  return process.env.EOD_EARN_FILE || path.join(__dirname, '..', 'data', 'eod-desk', 'earn.json');
}

function roundRs(n) {
  return Math.round(n * 100) / 100;
}

function empty() {
  return {
    liveOrders: false,
    startedRs: 0,
    equityRs: 0,
    angelSeedRs: null,
    seeded: false,
    lastDay: null,
    pending: null,
    fills: [],
    lastMessage: 'Palagai earnings book is idle until the first EOD run.',
  };
}

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath(), 'utf8'));
    return { ...empty(), ...raw, liveOrders: false };
  } catch {
    return empty();
  }
}

function save(state) {
  const FILE = filePath();
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, FILE);
}

function bookMeta(id) {
  return BOOKS.find((b) => b.id === id) || null;
}

function barsFor(reportBook, barsByBook) {
  if (reportBook.id === 'stocks') {
    const names = barsByBook.stocks?.names || [];
    const hit = names.find((n) => n.name === reportBook.symbol) || names[0];
    return { bars: hit?.bars || [], book: { ...bookMeta('stocks'), name: reportBook.name }, symbol: hit?.name };
  }
  return { bars: barsByBook[reportBook.id]?.bars || [], book: bookMeta(reportBook.id), symbol: reportBook.symbol };
}

function pickEarnTrade(report, equity, angelCash) {
  const stake = stakeCapital(equity, angelCash);
  const ranked = (report.books || [])
    .filter((b) => b.profitableBoth && b.pick)
    .map((b) => {
      const packed = barsFor(b, report._bars || {});
      const strategy = STRATEGIES.find((s) => s.id === b.pick.id);
      if (!strategy || !packed.bars.length) return null;
      const plan = nextPlan(packed.bars, strategy, packed.book, stake, angelCash);
      return {
        bookId: b.id,
        bookName: b.name,
        symbol: b.symbol || packed.symbol,
        strategyId: b.pick.id,
        strategyName: b.pick.name,
        score: Math.min(b.pick.v10Net, b.pick.v20Net),
        plan,
        bars: packed.bars,
        book: packed.book,
      };
    })
    .filter((row) => row && row.plan.dir && row.plan.qty > 0)
    .sort((a, b) => b.score - a.score);
  return ranked[0] || null;
}

function realizePending(state, barsByBook) {
  const p = state.pending;
  if (!p) return state;
  const book = bookMeta(p.bookId);
  if (!book) {
    state.pending = null;
    return state;
  }
  let bars = [];
  if (p.bookId === 'stocks') {
    const names = barsByBook.stocks?.names || [];
    bars = (names.find((n) => n.name === p.symbol) || names[0])?.bars || [];
  } else {
    bars = barsByBook[p.bookId]?.bars || [];
  }
  const next = bars.find((b) => b.d > p.signalDay);
  if (!next) return state;
  const sized = { qty: p.qty, notional: p.notional || 0 };
  const fakeNext = next;
  const gross = tradePnl(book, p.dir, fakeNext, sized);
  const fee = Math.max(8, Math.abs(sized.notional || 0) * 0.00045);
  const pnl = roundRs(gross - fee);
  state.equityRs = roundRs(Math.max(0, state.equityRs + pnl));
  state.fills.push({
    tradeDay: next.d,
    bookId: p.bookId,
    bookName: p.bookName,
    symbol: p.symbol,
    strategyName: p.strategyName,
    instrument: p.instrument,
    qty: p.qty,
    dir: p.dir,
    pnl,
    equityRs: state.equityRs,
  });
  if (state.fills.length > 80) state.fills = state.fills.slice(-80);
  state.pending = null;
  state.lastMessage = `Filled ${p.instrument} on ${p.bookName}: ${pnl >= 0 ? '+' : ''}₹${Math.round(pnl)}. Book is ₹${Math.round(state.equityRs)}.`;
  return state;
}

function seedIfNeeded(state, report, startRs) {
  if (state.seeded && state.equityRs > 0) return state;
  state.startedRs = startRs;
  state.equityRs = startRs;
  state.angelSeedRs = report.angel?.usableCashRs ?? null;
  state.seeded = true;
  state.fills = [];
  state.lastMessage = `Palagai book started at ₹${Math.round(startRs)}. After each cash close it reinvests whatever it has. Simulated fills only — no live broker orders.`;
  return state;
}

function stepEarn(report, barsByBook, now = new Date()) {
  const day = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  let state = load();
  report._bars = barsByBook;
  const angel = report.angel?.usableCashRs ?? null;
  const startRs = stakeCapital(0, angel);

  state = seedIfNeeded(state, report, state.startedRs || startRs);
  state = realizePending(state, barsByBook);

  if (!state.pending) {
    const pick = pickEarnTrade(report, state.equityRs, angel);
    if (pick) {
      const lot = pick.book.product === 'equity' ? 1 : pick.book.lot || 1;
      state.pending = {
        signalDay: pick.plan.signalDay,
        bookId: pick.bookId,
        bookName: pick.bookName,
        symbol: pick.symbol,
        strategyId: pick.strategyId,
        strategyName: pick.strategyName,
        dir: pick.plan.dir,
        qty: pick.plan.qty,
        instrument: pick.plan.instrument,
        notional: pick.plan.qty * (pick.plan.premium || 0) * lot,
        workingCapital: pick.plan.workingCapital,
      };
      if (!/Filled /.test(state.lastMessage || '')) {
        state.lastMessage = `Next session: ${pick.plan.instrument} × ${pick.plan.qty} on ${pick.bookName}. Stake ₹${Math.round(pick.plan.workingCapital)}.`;
      }
    } else {
      state.lastMessage = state.lastMessage || `No next-day signal. Book stays at ₹${Math.round(state.equityRs)}.`;
    }
  }

  state.lastDay = day;
  delete report._bars;
  save(state);
  return publicEarn(state);
}

function publicEarn(state) {
  const s = state || load();
  const net = roundRs((s.equityRs || 0) - (s.startedRs || 0));
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const todayFill = (s.fills || []).find((f) => f.tradeDay === today && !f.seed);
  return {
    liveOrders: false,
    startedRs: s.startedRs,
    equityRs: s.equityRs,
    netRs: net,
    todayRs: todayFill ? todayFill.pnl : 0,
    angelSeedRs: s.angelSeedRs,
    seeded: !!s.seeded,
    pending: s.pending,
    fills: (s.fills || []).slice(-12).reverse(),
    lastMessage: s.lastMessage,
    lastDay: s.lastDay,
  };
}

module.exports = { filePath, load, save, empty, stepEarn, publicEarn, pickEarnTrade, stakeCapital };
