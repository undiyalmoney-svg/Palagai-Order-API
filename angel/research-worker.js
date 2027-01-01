/**
 * Angel research on the droplet. Paper-only. Chrome close does not stop it.
 * Never places or cancels Angel orders.
 */
'use strict';

const angelStore = require('./store');
const client = require('./client');
const research = require('./research');
const researchStore = require('./research-store');
const { rankLab, paperIntentFromIdea, paperIntentFromTape } = require('./research-lab');
const { rankStrategies } = require('./research-market');
const { learnLesson, kindFromIntent, kindOf } = require('./research-strategy');
const hist = require('./research-hist');
const book = require('./research-paper-book');

const TICK_MS = 1_000;
const CANDLE_LIMIT = 8;
const CANDLE_EVERY_MS = 30_000;

let timer = null;
let busy = false;
let api = client;
let runScan = research.runResearch;
let lastCandles = {};
let lastCandleAt = 0;

function setClient(next) {
  api = next || client;
}

function setRunResearch(fn) {
  runScan = fn || research.runResearch;
}

function connectedAccount(id) {
  const state = angelStore.load();
  const acc = state.accounts[id === 'wife' ? 'wife' : 'mine'];
  if (acc?.jwtToken && acc?.apiKey) return acc;
  const other = Object.values(state.accounts).find((a) => a?.jwtToken && a?.apiKey);
  return other || null;
}

let lookupAccount = connectedAccount;

function setAccountLookup(fn) {
  lookupAccount = fn || connectedAccount;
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

async function fetchCandles(account, market, now = new Date()) {
  const byUnder = {};
  if (!account || typeof api.getCandleData !== 'function') return byUnder;
  const stocks = [...(market?.nse || []), ...(market?.bse || [])];
  const names = [...(market?.straddles || []), ...(market?.strangles || [])]
    .map((p) => String(p.under || '').toUpperCase())
    .filter(Boolean);
  const unique = [...new Set(names)].slice(0, CANDLE_LIMIT);
  const fromdate = istStamp(new Date(now.getTime() - 1 * 86400000));
  const todate = istStamp(now);
  for (const under of unique) {
    const row = stocks.find((s) => String(s.symbol || '').toUpperCase() === under && s.token);
    if (!row?.token) continue;
    try {
      const candles = await api.getCandleData(account, {
        exchange: row.exchange || 'NSE',
        symboltoken: String(row.token),
        interval: 'FIVE_MINUTE',
        fromdate,
        todate,
      });
      if (Array.isArray(candles) && candles.length) byUnder[under] = candles;
    } catch {
      // Quotes still rank with the day-move fallback. Do not stop the worker.
    }
  }
  const nifty = (market?.indices || []).find((i) => /nifty/i.test(`${i.label || ''} ${i.symbol || ''}`));
  if (nifty?.token && typeof api.getCandleData === 'function') {
    try {
      const candles = await api.getCandleData(account, {
        exchange: nifty.exchange || 'NSE',
        symboltoken: String(nifty.token),
        interval: 'FIVE_MINUTE',
        fromdate,
        todate,
      });
      if (Array.isArray(candles) && candles.length) byUnder.NIFTY = candles;
    } catch {
      // ignore
    }
  }
  return byUnder;
}

function openPass(paper, lab, tapeIdeas, now, lesson) {
  const skip = lesson?.skip || {};
  const labIntents = (lab.pass || [])
    .map((idea) => paperIntentFromIdea(idea))
    .filter(Boolean)
    .filter((intent) => !skip[kindFromIntent(intent)]);
  const tapeIntents = (tapeIdeas || [])
    .map((idea) => paperIntentFromTape(idea))
    .filter(Boolean)
    .filter((intent) => !skip[kindFromIntent(intent)]);
  const confirmed = lesson?.confirmed?.kind;
  const all = [...labIntents, ...tapeIntents].sort((a, b) => {
    const ak = kindFromIntent(a) === confirmed ? 0 : 1;
    const bk = kindFromIntent(b) === confirmed ? 0 : 1;
    return ak - bk;
  });
  let next = paper;
  for (const intent of all) {
    next = book.applyIntent(next, intent, now);
  }
  return next;
}

async function tick() {
  const state = researchStore.load();
  if (!state.enabled || busy) return;
  busy = true;
  const now = new Date();
  try {
    const account = lookupAccount(state.accountId);
    const snapshot = await runScan({
      store: angelStore,
      client: api,
      accountId: state.accountId,
    });
    if (!account && snapshot?.needTotp) {
      state.snapshot = snapshot;
      state.lastError = snapshot.message || 'Connect Angel One first. Research is paper-only.';
      state.lastMessage = state.lastError;
      state.sessionOk = false;
      researchStore.save(state);
      return;
    }
    if (snapshot?.liveTrading) {
      state.enabled = false;
      state.lastError = 'Live trade is not allowed. Research worker stays paper-only.';
      state.lastMessage = state.lastError;
      researchStore.save(state);
      return;
    }
    const market = snapshot?.market || {};
    const emptyTape = hist.tapeEmpty(market);
    let candlesByUnder = lastCandles;
    if (!emptyTape && (!lastCandleAt || now.getTime() - lastCandleAt >= CANDLE_EVERY_MS)) {
      candlesByUnder = await fetchCandles(account, market, now);
      lastCandles = candlesByUnder;
      lastCandleAt = now.getTime();
    }
    const lab = rankLab({ market, candlesByUnder });
    const tape = rankStrategies({ market, book: snapshot });
    const quotes = book.quotesFromMarket(market);
    const closed = book.closeExpired(state.paper, quotes, researchStore.backfillStats(state.stats || {}), now);
    const lesson = learnLesson(closed.stats, closed.paper, lab, now);
    const paper = emptyTape ? closed.paper : openPass(closed.paper, lab, tape.ideas, now, lesson);
    const mtm = book.markToMarket(paper, quotes);
    const strategy = learnLesson(closed.stats, paper, lab, now);
    state.snapshot = snapshot;
    state.lab = lab;
    state.tapeIdeas = (tape.ideas || [])
      .filter((row) => row && row.id && row.id !== 'stand-down' && !strategy.skip[kindOf(row.id, row)])
      .slice(0, 80);
    state.paper = paper;
    state.stats = closed.stats;
    state.strategy = strategy;
    state.ticks = (Number(state.ticks) || 0) + 1;
    state.lastTick = now.toISOString();
    state.lastError = null;
    state.sessionOk = true;
    state.lastMessage = `${lab.marketMove?.text || 'Tape read.'} ${strategy.rule} ${
      mtm.profitRs >= 0 ? 'Paper net' : 'Paper loss'
    } ₹${mtm.profitRs}. Chrome can close — this droplet keeps going.`;
    await hist.runIfTapeEmpty({ account, api, state, market, now });
    researchStore.save(state);
  } catch (err) {
    const next = researchStore.load();
    next.lastError = err.message || String(err);
    next.lastMessage = next.lastError;
    next.lastTick = now.toISOString();
    researchStore.save(next);
  } finally {
    busy = false;
  }
}

function startTimer() {
  if (timer) return;
  timer = setInterval(() => void tick(), TICK_MS);
}

function start() {
  startTimer();
  const state = researchStore.load();
  if (state.enabled) void tick();
  console.log('[angel-research] paper worker every', TICK_MS, 'ms. Chrome close does not stop it. Live trade is not allowed.');
}

async function kick() {
  await tick();
}

function arm({ accountId } = {}) {
  const state = researchStore.load();
  state.enabled = true;
  state.dropletPlacing = true;
  state.paperOnly = true;
  state.liveTrading = false;
  state.accountId = accountId || state.accountId || 'mine';
  state.lastError = null;
  state.lastMessage =
    'Research armed. Analyzing every second. Paper-tests every name that still pays after brokerage. Closing Chrome does not stop it. Live trade is not allowed.';
  researchStore.save(state);
  startTimer();
  return researchStore.publicView(state);
}

function halt() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  lastCandles = {};
  lastCandleAt = 0;
  hist.resetClock();
}

function stop() {
  const state = researchStore.load();
  state.enabled = false;
  state.dropletPlacing = false;
  state.lastMessage = `Research stopped after ${state.ticks || 0} droplet run${state.ticks === 1 ? '' : 's'}. Live trade is not allowed.`;
  researchStore.save(state);
  return researchStore.publicView(state);
}

function status() {
  return researchStore.publicView(researchStore.load());
}

module.exports = {
  TICK_MS,
  start,
  tick,
  kick,
  arm,
  stop,
  halt,
  status,
  setClient,
  setRunResearch,
  setAccountLookup,
};
