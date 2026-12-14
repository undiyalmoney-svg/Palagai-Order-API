'use strict';

const fs = require('fs');
const path = require('path');
const { DNA, weekMonday } = require('../crude-live/dna');
const orders = require('./orders');
const agents = require('./agents');

const FILE = path.join(__dirname, '..', 'data', 'angel-live', 'state.json');

function filePath() {
  return process.env.ANGEL_LIVE_STATE || FILE;
}

function empty(date) {
  return {
    enabled: false,
    liveOrders: false,
    broker: 'angel',
    accountId: 'mine',
    date,
    weekMonday: weekMonday(date),
    weekNetPts: 0,
    dayNetPts: 0,
    tradesToday: 0,
    pending: null,
    fills: [],
    fut: null,
    option: null,
    lastTick: null,
    lastError: null,
    lastMessage: 'Idle until Live Angel One is armed. No Kite.',
    sessionOk: false,
    cashRs: null,
    lots: 1,
    buy: '1 lot CE/PE',
    debate: null,
    lastExit: null,
    tickets: [],
    learn: agents.emptyLearn(),
  };
}

function lastExitOf(state) {
  if (state?.lastExit && typeof state.lastExit === 'object') return state.lastExit;
  const h = (state?.learn?.history || []).slice(-1)[0];
  if (!h || !Number.isFinite(Number(h.pts))) return null;
  const pts = Number(h.pts);
  return {
    reason: pts < 0 ? (Math.abs(pts) <= DNA.scratchPts ? 'SCRATCH' : 'SL') : 'TARGET',
    pts,
    rule: h.rule || null,
    signalT: h.signalT || null,
  };
}

function todayIst(now = new Date()) {
  return now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

function load(now = new Date()) {
  const today = todayIst(now);
  const monday = weekMonday(today);
  try {
    const raw = JSON.parse(fs.readFileSync(filePath(), 'utf8'));
    if (!raw || typeof raw !== 'object') return empty(today);
    const sameWeek = raw.weekMonday === monday;
    if (raw.date !== today) {
      return {
        ...empty(today),
        enabled: raw.enabled === true,
        accountId: raw.accountId === 'wife' ? 'wife' : 'mine',
        weekMonday: monday,
        weekNetPts: sameWeek ? Number(raw.weekNetPts) || 0 : 0,
        lots: orders.lotsOf(raw.lots),
        learn: agents.rollLearn(raw.learn, raw.date, today),
      };
    }
    return {
      ...empty(today),
      ...raw,
      date: today,
      weekMonday: monday,
      enabled: raw.enabled === true,
      liveOrders: raw.enabled === true,
      broker: 'angel',
      accountId: raw.accountId === 'wife' ? 'wife' : 'mine',
      fills: Array.isArray(raw.fills) ? raw.fills : [],
      learn: agents.normalizeLearn(raw.learn),
      debate: raw.debate && typeof raw.debate === 'object' ? raw.debate : null,
      lots: orders.lotsOf(raw.lots),
      tickets: Array.isArray(raw.tickets) ? raw.tickets : [],
      lastExit: lastExitOf({
        lastExit: raw.lastExit && typeof raw.lastExit === 'object' ? raw.lastExit : null,
        learn: agents.normalizeLearn(raw.learn),
      }),
    };
  } catch {
    return empty(today);
  }
}

function save(state) {
  const dest = filePath();
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, dest);
}

function dayRsOf(s) {
  const closed = (s.tickets || []).filter((t) => t && t.open !== true && t.net != null);
  if (closed.length) return Math.round(orders.ticketsNetRs(s.tickets));
  return Math.round((Number(s.dayNetPts) || 0) * DNA.rupeesPerPoint);
}

function publicView(state) {
  const s = state || load();
  return {
    enabled: s.enabled === true,
    liveOrders: s.enabled === true,
    broker: 'angel',
    accountId: s.accountId,
    date: s.date,
    weekNetPts: s.weekNetPts,
    dayNetPts: s.dayNetPts,
    tradesToday: s.tradesToday,
    pending: s.pending,
    fills: s.fills,
    fut: s.fut,
    option: s.option,
    lastTick: s.lastTick,
    lastError: s.lastError,
    lastMessage: s.lastMessage,
    dayRs: dayRsOf(s),
    dayNetRs: orders.ticketsNetRs(s.tickets),
    weekRs: Math.round((Number(s.weekNetPts) || 0) * DNA.rupeesPerPoint),
    sessionOk: s.sessionOk === true,
    cashRs: Number.isFinite(Number(s.cashRs)) ? Number(s.cashRs) : null,
    lots: orders.lotsOf(s.lots),
    buy: orders.buyLabel(s.lots),
    cashOk: s.cashRs == null || s.cashRs === '' ? null : orders.cashCovers(s.cashRs, orders.TYPICAL_PREM, s.lots),
    guaranteed: false,
    debate: s.debate || null,
    lastExit: lastExitOf(s),
    tickets: Array.isArray(s.tickets) ? s.tickets : [],
    exitPlan: {
      slPts: DNA.stopPts,
      scratchPts: DNA.scratchPts,
      targetPts: DNA.targetPts,
      flatten: DNA.flatten,
    },
    learn: agents.publicLearn(s.learn),
  };
}

module.exports = { FILE, filePath, empty, load, save, publicView, todayIst, lastExitOf };
