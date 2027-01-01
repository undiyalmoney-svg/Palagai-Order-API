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
const { skipBothSidesInChop, learnHuntStrategy } = require('./research-strategy');
const book = require('./research-paper-book');

const TICK_MS = 30_000;
const CANDLE_LIMIT = 8;

let timer = null;
let busy = false;
let api = client;
let runScan = research.runResearch;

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

function openPass(paper, lab, tapeIdeas, now) {
  let next = paper;
  const skipBoth = skipBothSidesInChop(lab);
  const labIntents = skipBoth ? [] : (lab.pass || []).map((idea) => paperIntentFromIdea(idea)).filter(Boolean);
  const tapeIntents = (tapeIdeas || [])
    .map((idea) => paperIntentFromTape(idea))
    .filter(Boolean)
    .slice(0, skipBoth ? 3 : 2);
  for (const intent of [...labIntents, ...tapeIntents]) {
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
    const candlesByUnder = await fetchCandles(account, market, now);
    const lab = rankLab({ market, candlesByUnder });
    const tape = rankStrategies({ market, book: snapshot });
    const quotes = book.quotesFromMarket(market);
    const skipBoth = skipBothSidesInChop(lab);
    const closed = book.closeExpired(state.paper, quotes, state.stats || {}, now);
    const paper = openPass(closed.paper, lab, tape.ideas, now);
    const mtm = book.markToMarket(paper, quotes);
    const strategy = learnHuntStrategy(lab, mtm, now) || state.strategy || null;
    state.snapshot = snapshot;
    state.lab = lab;
    state.paper = paper;
    state.stats = closed.stats;
    state.strategy = strategy;
    state.ticks = (Number(state.ticks) || 0) + 1;
    state.lastTick = now.toISOString();
    state.lastError = null;
    state.sessionOk = true;
    const kinds = [...new Set((paper.positions || []).map((p) => p.kind || p.strategyKind).filter(Boolean))];
    const action = skipBoth
      ? kinds.length
        ? `Hunting directional (${kinds.join(', ')}). Skipped both-sides — charges eat them in chop.`
        : 'Hunting a directional name. Both-sides fail after brokerage. Do not sit dump.'
      : `Paper-tested stocks, options and straddles${kinds.length ? ` (${kinds.join(', ')})` : ''}`;
    state.lastMessage = `${lab.marketMove?.text || 'Tape read.'} ${action} ${
      mtm.profitRs >= 0 ? 'Paper net' : 'Paper loss'
    } ₹${mtm.profitRs}. Chrome can close — this droplet keeps going. Not a guaranteed live profit.`;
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
    'Research armed on the droplet. Paper-tests stocks, options, straddles and strangles after brokerage. Closing Chrome does not stop it. Live trade is not allowed.';
  researchStore.save(state);
  startTimer();
  return researchStore.publicView(state);
}

function halt() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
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
