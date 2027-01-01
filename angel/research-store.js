/**
 * Angel research worker state — survives pm2 restart and Chrome close.
 * Paper-only. Never live-trades.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'angel-research', 'state.json');
const START_CASH_RS = 10_000;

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

function rebasePaper(paper) {
  const start = Number(paper?.startRs);
  if (!(start > 0) || start === 10_000_000) return emptyPaper(START_CASH_RS);
  return paper;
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
    carry.paper = rebasePaper(carry.paper);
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

function backfillStats(stats) {
  const { kindOf } = require('./research-strategy');
  const next = { ...(stats || {}) };
  for (const [id, row] of Object.entries(next)) {
    if (!row || typeof row !== 'object') continue;
    next[id] = {
      ...row,
      kind: kindOf(id, row),
      title: String(row.title || id.split('-')[0] || id),
    };
  }
  return next;
}

function testedRows(stats) {
  return Object.entries(backfillStats(stats))
    .filter(([, row]) => row && Number(row.trades) > 0)
    .map(([id, row]) => ({
      id,
      title: String(row.title || id.split('-')[0] || id),
      kind: String(row.kind || ''),
      trades: Number(row.trades) || 0,
      wins: Number(row.wins) || 0,
      losses: Number(row.losses) || 0,
      netRs: Number(row.netRs) || 0,
      chargesRs: Number(row.chargesRs) || 0,
    }))
    .sort((a, b) => b.netRs - a.netRs);
}

function planRows(lab, stats, paper, tapeIdeas) {
  const seen = new Set(Object.keys(stats || {}));
  for (const p of paper?.positions || []) {
    const id = String(p.strategyId || '').trim();
    if (id) seen.add(id);
  }
  const { kindOf } = require('./research-strategy');
  return [...(lab?.ranked || []), ...(tapeIdeas || [])]
    .filter((row) => row && row.id && !seen.has(row.id) && row.chargesEat !== true && row.long !== false)
    .slice(0, 12)
    .map((row) => ({
      id: row.id,
      title: row.title || row.instrument || row.id.split('-')[0],
      kind: row.kind || kindOf(row.id, row),
      expectedNetRs: row.expectedNetRs ?? null,
      chargesRs: row.chargesRs ?? null,
      hourMovePct: row.hourMovePct ?? null,
      hourSide: row.hourSide || '',
    }));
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
  const hist = require('./research-hist');
  const histOn = hist.histActive(state);
  const stats = histOn ? state.hist.stats : state.stats;
  const strategy = histOn && state.hist.strategy ? state.hist.strategy : state.strategy;
  const lastMessage = histOn && state.hist.message ? state.hist.message : state.lastMessage;
  const plans = histOn
    ? hist.histPlans(state.hist)
    : planRows(state.lab, state.stats, paper, state.tapeIdeas);
  return {
    paperOnly: true,
    liveTrading: false,
    dropletPlacing: state.enabled === true,
    enabled: state.enabled === true,
    ticks: Number(state.ticks) || 0,
    lastTick: state.lastTick || null,
    lastError: state.lastError || null,
    lastMessage: lastMessage || null,
    strategy: strategy || null,
    histCheck: (strategy && strategy.histCheck) || state.hist?.check || null,
    tapeFinding: (strategy && strategy.tapeFinding) || state.hist?.finding || null,
    dailyMaker: (strategy && strategy.dailyMaker) || state.hist?.maker?.maker || null,
    lossLearner: (strategy && strategy.lossLearner) || state.hist?.maker?.learner || null,
    lossCalc: (strategy && strategy.lossCalc) || state.hist?.maker?.calc || null,
    tenK: (strategy && strategy.tenK) || state.hist?.maker?.tenK || null,
    tested: testedRows(stats),
    plans,
    histActive: histOn,
    hist: histOn
      ? { names: state.hist.names || [], hours: Number(state.hist.hours) || 0, at: state.hist.at || null }
      : null,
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
  testedRows,
  planRows,
  backfillStats,
  todayIst,
};
