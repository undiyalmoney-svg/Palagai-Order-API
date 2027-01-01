/**
 * Angel research worker state — survives pm2 restart and Chrome close.
 * Paper-only. Never live-trades.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'angel-research', 'state.json');
const START_CASH_RS = 10_000_000;

function filePath() {
  return process.env.ANGEL_RESEARCH_STATE || FILE;
}

function todayIst(now = new Date()) {
  return now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

function emptyPaper(cashRs = START_CASH_RS) {
  return {
    cashRs,
    startRs: cashRs,
    positions: [],
    fills: [],
    realizedRs: 0,
    chargesRs: 0,
  };
}

function emptyStats() {
  return { trades: 0, wins: 0, losses: 0, grossRs: 0, chargesRs: 0, netRs: 0 };
}

function empty(date) {
  return {
    enabled: false,
    dropletPlacing: false,
    paperOnly: true,
    liveTrading: false,
    accountId: 'mine',
    date,
    ticks: 0,
    lastTick: null,
    lastError: null,
    lastMessage: 'Idle. Press Start on Research — the droplet keeps going if Chrome closes.',
    snapshot: null,
    lab: null,
    strategy: null,
    paper: emptyPaper(),
    stats: {},
    sessionOk: false,
  };
}

function load(now = new Date()) {
  const today = todayIst(now);
  try {
    const raw = JSON.parse(fs.readFileSync(filePath(), 'utf8'));
    if (!raw || typeof raw !== 'object') return empty(today);
    const paper = raw.paper && typeof raw.paper === 'object' ? raw.paper : emptyPaper();
    const carry =
      raw.date !== today
        ? {
            ...empty(today),
            enabled: raw.enabled === true,
            dropletPlacing: raw.enabled === true,
            accountId: raw.accountId || 'mine',
            paper: {
              ...emptyPaper(Number(paper.startRs) || START_CASH_RS),
              cashRs: Number(paper.cashRs) || START_CASH_RS,
              startRs: Number(paper.startRs) || START_CASH_RS,
              realizedRs: Number(paper.realizedRs) || 0,
              chargesRs: Number(paper.chargesRs) || 0,
            },
            stats: raw.stats && typeof raw.stats === 'object' ? raw.stats : {},
            strategy: raw.strategy && typeof raw.strategy === 'object' ? raw.strategy : null,
          }
        : {
            ...empty(today),
            ...raw,
            date: today,
            enabled: raw.enabled === true,
            dropletPlacing: raw.enabled === true,
            paperOnly: true,
            liveTrading: false,
            paper: {
              ...emptyPaper(),
              ...paper,
              positions: Array.isArray(paper.positions) ? paper.positions : [],
              fills: Array.isArray(paper.fills) ? paper.fills.slice(-4000) : [],
            },
            stats: raw.stats && typeof raw.stats === 'object' ? raw.stats : {},
            strategy: raw.strategy && typeof raw.strategy === 'object' ? raw.strategy : null,
          };
    return carry;
  } catch {
    return empty(today);
  }
}

function save(state) {
  const file = filePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const next = {
    ...state,
    paperOnly: true,
    liveTrading: false,
    dropletPlacing: state.enabled === true,
  };
  fs.writeFileSync(tmp, JSON.stringify(next));
  fs.renameSync(tmp, file);
}

function publicLab(state) {
  const lab = state.lab || { ranked: [], pass: [], best: null, marketMove: null, disclaimer: '' };
  const stats = state.stats || {};
  const ranked = (lab.ranked || []).map((row) => {
    const s = stats[row.id] || emptyStats();
    return {
      ...row,
      paperTrades: s.trades,
      paperWins: s.wins,
      paperLosses: s.losses,
      paperNetRs: s.netRs,
      paperGrossRs: s.grossRs,
      paperChargesRs: s.chargesRs,
    };
  });
  const closed = Object.values(stats).reduce((n, s) => n + (Number(s.trades) || 0), 0);
  const wins = Object.values(stats).reduce((n, s) => n + (Number(s.wins) || 0), 0);
  return {
    ...lab,
    ranked,
    closedTrades: closed,
    profitableTrades: wins,
    disclaimer:
      lab.disclaimer ||
      'Paper rank after Zerodha-style F&O charges. Not a guaranteed live profit. Live trade is not allowed.',
  };
}

function publicView(state) {
  const paper = state.paper || emptyPaper();
  const invested = (paper.positions || []).reduce((sum, p) => sum + Number(p.qty || 0) * Number(p.avg || 0), 0);
  return {
    paperOnly: true,
    liveTrading: false,
    dropletPlacing: state.enabled === true,
    enabled: state.enabled === true,
    ticks: Number(state.ticks) || 0,
    lastTick: state.lastTick || null,
    lastError: state.lastError || null,
    lastMessage: state.lastMessage || null,
    strategy: state.strategy || null,
    accountId: state.accountId || 'mine',
    paper: {
      cashRs: Number(paper.cashRs) || 0,
      startRs: Number(paper.startRs) || START_CASH_RS,
      positions: paper.positions || [],
      fills: (paper.fills || []).slice(-40),
      realizedRs: Number(paper.realizedRs) || 0,
      chargesRs: Number(paper.chargesRs) || 0,
      marginRs: Math.round(invested * 100) / 100,
    },
    lab: publicLab(state),
  };
}

module.exports = {
  FILE,
  START_CASH_RS,
  filePath,
  empty,
  emptyPaper,
  emptyStats,
  load,
  save,
  publicView,
  publicLab,
  todayIst,
};
