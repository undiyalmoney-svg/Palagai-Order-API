/**
 * Crude Mini CE/PE on Angel One. Lots default to 1. No Kite.
 * Scan CRUDEOILM FUT 5m with the daily-min DNA, buy cheap CE (long) or PE (short).
 */
'use strict';

const angelStore = require('../angel/store');
const client = require('../angel/client');
const scrip = require('../angel/scrip');
const scan = require('../crude-live/scan');
const { DNA, dayStandDown } = require('../crude-live/dna');
const { minutesOfDay, sessionDate } = require('../research/time');
const store = require('./store');
const orders = require('./orders');
const agents = require('./agents');

const TICK_MS = 8_000;
const SL_PTS = 20;
const TP_PTS = 25;
const SCRIP_TTL_MS = 30 * 60_000;
let timer = null;
let busy = false;
let api = client;
let pauseUntil = 0;
let flattenCoolUntil = 0;
let ticketAt = 0;
let scripCache = { at: 0, found: null, fut: null };
let candleCache = { bucket: -1, token: '', candles: [] };

function resetCaches() {
  pauseUntil = 0;
  flattenCoolUntil = 0;
  ticketAt = 0;
  scripCache = { at: 0, found: null, fut: null };
  candleCache = { bucket: -1, token: '', candles: [] };
}

function setClient(next) {
  api = next || client;
  resetCaches();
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

function totpDebate() {
  return {
    scout: { dir: 0, rule: null, why: 'Cannot scan Crude Mini — Angel session expired.' },
    skeptic: { veto: true, why: ['No live session. Stay flat.'] },
    judge: { enter: false, why: 'Enter TOTP on Angel Connection. No confirm.' },
  };
}

function barsFromAngel(rows) {
  return (rows || [])
    .map((row) => {
      const ts = Array.isArray(row) ? row[0] : row.timestamp;
      const o = Number(Array.isArray(row) ? row[1] : row.open);
      const h = Number(Array.isArray(row) ? row[2] : row.high);
      const l = Number(Array.isArray(row) ? row[3] : row.low);
      const c = Number(Array.isArray(row) ? row[4] : row.close);
      if (!(o > 0 && c > 0)) return null;
      const raw = typeof ts === 'number' ? new Date(ts > 1e12 ? ts : ts * 1000) : new Date(String(ts).replace(' ', 'T'));
      if (Number.isNaN(raw.getTime())) return null;
      const day = sessionDate(raw);
      const clock = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(raw);
      return { t: clock, day, o, h, l, c, v: 1 };
    })
    .filter(Boolean);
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

function istRange(now = new Date()) {
  return {
    fromdate: istStamp(new Date(now.getTime() - 2 * 86400000)),
    todate: istStamp(now),
  };
}

function fiveMinBucket(now) {
  return Math.floor(new Date(now).getTime() / 300_000);
}

async function loadTape(account, now) {
  if (!scripCache.found || Date.now() - scripCache.at > SCRIP_TTL_MS) {
    const found = await api.searchScrip(account, 'MCX', 'CRUDEOILM');
    const fut = scrip.pickCrudeFut(found, now);
    if (!fut) throw new Error('No live CRUDEOILM future on Angel One.');
    scripCache = { at: Date.now(), found, fut };
  }
  const { found, fut } = scripCache;
  const bucket = fiveMinBucket(now);
  if (candleCache.bucket !== bucket || candleCache.token !== String(fut.symboltoken)) {
    const range = istRange(now);
    try {
      const candles = await api.getCandleData(account, {
        exchange: 'MCX',
        symboltoken: fut.symboltoken,
        interval: 'FIVE_MINUTE',
        fromdate: range.fromdate,
        todate: range.todate,
      });
      candleCache = { bucket, token: String(fut.symboltoken), candles };
    } catch (err) {
      const mapped = client.fromAxios ? client.fromAxios(err) : err;
      const cached = (candleCache.candles || []).length && candleCache.token === String(fut.symboltoken);
      if (!cached) {
        const spot = (await api.getLtp(account, 'MCX', fut.symboltoken)) || null;
        return { found, fut, bars: [], spot };
      }
      if (!(mapped.code === 'RATE' || mapped.code === 'HTTP403' || /rate limit|HTTP 403/i.test(mapped.message || ''))) {
        throw mapped;
      }
    }
  }
  const spot = (await api.getLtp(account, 'MCX', fut.symboltoken)) || null;
  return { found, fut, bars: barsFromAngel(candleCache.candles), spot };
}

async function readCash(account) {
  if (typeof api.getRms !== 'function') return null;
  try {
    return orders.cashFromRms(await api.getRms(account));
  } catch {
    return null;
  }
}

async function placeEntry(account, state, picked, tape, now) {
  const spot = tape.spot || picked.fillPx;
  const option = scrip.pickCheapOption(tape.found, picked.side, spot, now);
  if (!option) {
    state.lastError = 'No live Crude Mini CE/PE on Angel One.';
    return state;
  }
  if (/FUT$/i.test(String(option.tradingSymbol))) {
    state.lastError = 'Refusing Crude Mini future. Cash buys CE/PE only.';
    return state;
  }
  const lots = orders.lotsOf(state.lots);
  const prem = (await api.getLtp(account, 'MCX', option.symboltoken)) || 150;
  const cost = orders.optionCostRs(prem, lots);
  const cash = state.cashRs != null ? state.cashRs : await readCash(account);
  if (cash != null) state.cashRs = cash;
  if (!orders.cashCovers(cash, prem, lots)) {
    state.lastError = `Cash ₹${Math.round(cash)} · ${orders.buyLabel(lots)} needs ₹${cost}. Not buying the future.`;
    state.option = option;
    return state;
  }
  const fields = orders.entryFields(option, lots);
  const placed = await api.placeOrder(account, fields);
  const orderId = orders.orderIdOf(placed);
  if (!orderId) {
    state.lastError = 'Angel One did not return an order id.';
    return state;
  }
  const fill = {
    instrument: option.tradingSymbol,
    symboltoken: option.symboltoken,
    exchange: 'MCX',
    side: picked.side,
    qty: lots,
    entry: prem,
    stop: Math.max(1, prem - SL_PTS),
    target: prem + TP_PTS,
    signalT: picked.signalT,
    confirmT: picked.confirmT,
    rule: picked.rule || null,
    futEntry: Number(tape.spot) || Number(picked.fillPx) || null,
    orderId,
    broker: 'angel',
  };
  try {
    const sl = orders.slFields(option, fill.stop, lots);
    const slPlaced = await api.placeOrder(account, sl);
    fill.slOrderId = orders.orderIdOf(slPlaced);
  } catch (err) {
    state.lastError = err.message || 'Angel SL failed';
  }
  state.fills = [fill];
  state.fut = tape.fut;
  state.option = option;
  state.pending = null;
  state.tradesToday = (state.tradesToday || 0) + 1;
  state.lastMessage = `Angel One LIVE BUY ${fill.instrument} ×${lots} @ ₹${Math.round(prem)} · SL ${fill.stop} · TP ${fill.target}. No Kite.`;
  return state;
}

function repairFill(fill, state, tapeSpot) {
  if (!fill) return fill;
  if (/PE$/i.test(fill.instrument)) fill.side = 'S';
  else if (/CE$/i.test(fill.instrument)) fill.side = 'L';
  if (!(Number(fill.futEntry) > 0)) {
    const hint = Number(state.pending?.sig);
    if (hint > 1000) fill.futEntry = hint;
    else if (Number(tapeSpot) > 1000) fill.futEntry = Number(tapeSpot);
  }
  if (!fill.rule) fill.rule = state.pending?.rule || state.lastExit?.rule || null;
  return fill;
}

async function readPositions(account) {
  if (typeof api.getPositions !== 'function') return [];
  return api.getPositions(account);
}

function unfinishedExit(fill, state) {
  return (
    fill?.adopted === true &&
    state.lastExit?.instrument === fill.instrument &&
    /^(TARGET|SCRATCH|SL|EOD)$/.test(String(state.lastExit?.reason || ''))
  );
}

function capOf(state) {
  return dayStandDown({
    dayNetPts: state.dayNetPts,
    tradesToday: state.tradesToday,
    dayNetRs: orders.ticketsNetRs(state.tickets),
    sitToday: state.learn?.sitToday === true,
    consecutiveLosses: Number(state.learn?.consecutiveLosses) || 0,
  });
}

function applySit(state) {
  const cap = capOf(state);
  if (!cap.sit) return state;
  state.pending = null;
  state.learn = agents.normalizeLearn({ ...(state.learn || {}), sitToday: true });
  return state;
}

function alreadyBooked(state, fill) {
  return fill?.adopted === true && state.lastExit?.instrument === fill.instrument;
}

function bookFlatFill(state, fill, lastPx, reason, now) {
  if (!fill || alreadyBooked(state, fill)) return state;
  const entry = Number(fill.entry);
  const last = Number(lastPx);
  const pts = entry > 0 && last > 0 ? Math.round((last - entry) * 100) / 100 : 0;
  if (Number.isFinite(pts) && pts !== 0) {
    state.dayNetPts = Math.round(((Number(state.dayNetPts) || 0) + pts) * 100) / 100;
    state.weekNetPts = Math.round(((Number(state.weekNetPts) || 0) + pts) * 100) / 100;
    state.learn = agents.learnFromFill(state.learn, fill, pts);
  }
  state.lastExit = {
    reason: reason || 'FLAT',
    pts,
    rule: fill.rule || null,
    instrument: fill.instrument,
    signalT: fill.signalT || null,
    entry: entry > 0 ? entry : null,
    exit: last > 0 ? last : null,
    qty: orders.lotsOf(fill.qty || state.lots),
    at: new Date(now || Date.now()).toISOString(),
  };
  return state;
}

async function refreshTickets(account, state) {
  if (typeof api.getTradeBook !== 'function') return applySit(state);
  if (Date.now() - ticketAt < 30_000) return applySit(state);
  try {
    state.tickets = orders.ticketsFromTrades(await api.getTradeBook(account));
  } catch {
    /* keep the last blotter; hunt can continue */
  }
  ticketAt = Date.now();
  return applySit(state);
}

async function tickExits(account, state, now) {
  const fill = (state.fills || [])[0];
  if (!fill) return state;
  let posKnown = true;
  let positions = [];
  try {
    positions = await readPositions(account);
  } catch {
    posKnown = false;
  }
  const qty = posKnown ? orders.signedQty(positions, fill.instrument) : 1;
  if (posKnown && !qty) {
    let last = Number(fill.entry) || 0;
    try {
      last = (await api.getLtp(account, 'MCX', fill.symboltoken)) || last;
    } catch {
      /* entry is enough to drop the ghost hold */
    }
    state = bookFlatFill(state, fill, last, 'FLAT', now);
    state.fills = [];
    ticketAt = 0;
    state = await refreshTickets(account, state);
    const cap = capOf(state);
    state.lastMessage = cap.sit
      ? cap.why
      : `Angel One is flat on ${fill.instrument}. No live lot.`;
    return state;
  }
  const last = (await api.getLtp(account, 'MCX', fill.symboltoken)) || fill.entry;
  let smellBar = null;
  let futLast = null;
  try {
    const tape = await loadTape(account, now);
    state.fut = tape.fut;
    futLast = tape.spot || null;
    smellBar = scan.firstBarAfter(tape.bars, sessionDate(now), fill.confirmT);
  } catch {
    smellBar = null;
  }
  repairFill(fill, state, futLast);
  state.fills[0] = fill;
  const decision = scan.decideExit({
    fill,
    lastPx: last,
    now,
    smellBar,
    futLast,
  });
  const debate = agents.debateExit({
    fill,
    lastPx: last,
    decision,
    now,
    learn: state.learn,
    futLast,
  });
  state.debate = debate;
  const optionFloor = last > 0 && last <= Math.max(1, Number(fill.entry) - SL_PTS);
  const optionTp = last > 0 && Number(fill.target) > 0 && last >= Number(fill.target);
  const hardFloor = optionFloor || optionTp || decision.reason === 'EOD' || decision.reason === 'SL';
  const flatten = debate.judge.flatten === true || hardFloor || unfinishedExit(fill, state);
  if (!flatten) {
    state.lastMessage = `${debate.scout.why} Skeptic: ${(debate.skeptic.why || []).join(' ')} Judge: ${debate.judge.why}`;
    return state;
  }
  if (flatten) {
    try {
      if (posKnown && !qty) {
        state.fills = [];
        state.lastMessage = `Angel flat on ${fill.instrument}.`;
        return state;
      }
      if (Date.now() < flattenCoolUntil) {
        state.lastMessage = state.lastError || `Angel still open ${fill.instrument}. Flatten wait.`;
        return state;
      }
      if (fill.slOrderId) await api.cancelOrder(account, fill.slOrderId, 'STOPLOSS').catch(() => null);
      if (typeof api.getOrderBook === 'function') {
        const book = await api.getOrderBook(account).catch(() => []);
        const want = String(fill.instrument).toUpperCase();
        for (const row of book || []) {
          const sym = String(row.tradingsymbol || row.tradingSymbol || '').toUpperCase();
          if (sym !== want) continue;
          const st = String(row.status || '').toLowerCase();
          if (/complete|rejected|cancelled|canceled/.test(st)) continue;
          const oid = row.orderid || row.orderId;
          if (!oid) continue;
          await api.cancelOrder(account, oid, row.variety || 'NORMAL').catch(() => null);
        }
      }
      await api.placeOrder(
        account,
        orders.exitFields(
          { tradingSymbol: fill.instrument, symboltoken: fill.symboltoken },
          last,
          orders.lotsOf(fill.qty || state.lots),
        ),
      );
      let still = qty;
      try {
        still = orders.signedQty(await readPositions(account), fill.instrument);
      } catch {
        still = qty || 1;
      }
      if (still) {
        flattenCoolUntil = Date.now() + 20_000;
        state.lastError = `Angel still open ${fill.instrument}. Square-off retry.`;
        state.lastMessage = state.lastError;
        return state;
      }
      const pts = last - fill.entry;
      const already = fill.adopted === true && state.lastExit?.instrument === fill.instrument;
      if (!already) {
        state.dayNetPts = Math.round((state.dayNetPts + pts) * 100) / 100;
        state.weekNetPts = Math.round((state.weekNetPts + pts) * 100) / 100;
        state.learn = agents.learnFromFill(state.learn, fill, pts);
      }
      state.lastExit = {
        reason: decision.reason || 'TP/SL',
        pts,
        rule: fill.rule || (already ? state.lastExit?.rule : null),
        instrument: fill.instrument,
        signalT: fill.signalT || null,
        entry: Number(fill.entry) || null,
        exit: Number(last) || null,
        qty: orders.lotsOf(fill.qty || state.lots),
        at: new Date(now).toISOString(),
      };
      state.fills = [];
      ticketAt = 0;
      state = await refreshTickets(account, state);
      state.lastMessage = already
        ? `Exit retry ${fill.instrument}. Not double-counting.`
        : `${agents.improveLine(state.learn)} Flattened ${fill.instrument} (${decision.reason || 'TP/SL'}).`;
    } catch (err) {
      state.lastError = err.message || 'Angel exit failed';
    }
  }
  return state;
}

async function tick(now = new Date()) {
  if (busy) return;
  let state = store.load(now);
  if (!state.enabled && !(state.fills || []).length) return;
  busy = true;
  const hunting = Date.now() >= pauseUntil;
  try {
    const account = lookupAccount(state.accountId);
    state.sessionOk = !!account;
    if (!account) {
      state.lastError = 'Angel One session missing. Open Angel Connection and enter TOTP.';
      state.lastMessage = state.lastError;
      state.debate = totpDebate();
      state.lastTick = new Date(now).toISOString();
      store.save(state);
      return;
    }
    state = await refreshTickets(account, state);
    if (!(state.fills || []).length && typeof api.getPositions === 'function') {
      const positions = await api.getPositions(account).catch(() => []);
      const hint = Number(state.pending?.sig);
      const open = orders.openCrudeOptions(positions, {
        futEntry: hint,
        rule: state.pending?.rule || state.lastExit?.rule,
      });
      if (open[0]) {
        if (!(Number(open[0].futEntry) > 0) && typeof api.getLtp === 'function') {
          try {
            const tape = await loadTape(account, now);
            state.fut = tape.fut;
            if (tape.spot > 0) open[0].futEntry = tape.spot;
          } catch {
            /* hunt tape can wait; hold the option */
          }
        }
        open[0].signalT = state.pending?.signalT || state.lastExit?.signalT || null;
        state.fills = [open[0]];
        state.pending = null;
      }
    }
    if ((state.fills || []).length) {
      state = await tickExits(account, state, now);
      state.lastTick = new Date(now).toISOString();
      store.save(state);
      if ((state.fills || []).length || !state.enabled) return;
    }
    if (!hunting) {
      state.lastTick = new Date(now).toISOString();
      store.save(state);
      return;
    }
    const cash = await readCash(account);
    if (cash != null) state.cashRs = cash;
    const tape = await loadTape(account, now);
    state.fut = tape.fut;
    state.lastError = null;
    const scanArgs = {
      bars: tape.bars,
      now,
      pending: state.pending,
      tradesToday: state.tradesToday,
      dayNetPts: state.dayNetPts,
      dayNetRs: orders.ticketsNetRs(state.tickets),
      weekNetPts: state.weekNetPts,
      fill: (state.fills || [])[0] || null,
      learn: state.learn,
      sitToday: state.learn?.sitToday === true,
      consecutiveLosses: Number(state.learn?.consecutiveLosses) || 0,
    };
    const cap = capOf(state);
    if (cap.sit) {
      state.pending = null;
      state.lastError = null;
      state.lastMessage = cap.why;
      state.debate = agents.debate({
        found: { action: 'day-cap', message: cap.why },
        learn: state.learn,
        barMin: minutesOfDay(now),
        cashOk: orders.cashCovers(state.cashRs, orders.TYPICAL_PREM, state.lots),
        dayNetPts: state.dayNetPts,
        dayNetRs: orders.ticketsNetRs(state.tickets),
        tradesToday: state.tradesToday,
        consecutiveLosses: scanArgs.consecutiveLosses,
      });
      state.lastTick = new Date(now).toISOString();
      store.save(state);
      return;
    }
    let found = scan.nextAction(scanArgs);
    if (found.action === 'reject-confirm') {
      state.pending = null;
      found = scan.nextAction({ ...scanArgs, pending: null, fill: null });
    }
    const lastExit = store.lastExitOf(state);
    if (lastExit) state.lastExit = lastExit;
    let debate = agents.debate({
      found,
      learn: state.learn,
      barMin: minutesOfDay(now),
      cashOk: orders.cashCovers(state.cashRs, orders.TYPICAL_PREM, state.lots),
      dayNetPts: state.dayNetPts,
      dayNetRs: scanArgs.dayNetRs,
      tradesToday: state.tradesToday,
      consecutiveLosses: scanArgs.consecutiveLosses,
    });
    state.debate = debate;
    if ((found.action === 'pending' || found.action === 'wait-confirm') && debate.skeptic.veto) {
      state.pending = null;
      state.lastError = null;
      state.lastMessage = `Skeptic: ${debate.judge.why}`;
    } else if (found.action === 'pending' || found.action === 'wait-confirm') {
      state.pending = found.pending;
      state.lastError = null;
      state.lastMessage = `${debate.scout.why} Judge: ${debate.judge.why}`;
    } else if (found.action === 'enter' && debate.judge.enter) {
      state.pending = null;
      state = await placeEntry(account, state, found, tape, now);
    } else if (found.action === 'enter') {
      state.pending = null;
      if (orders.cashCovers(state.cashRs, orders.TYPICAL_PREM, state.lots) === false) {
        const cost = orders.optionCostRs(orders.TYPICAL_PREM, state.lots);
        state.lastError = `Cash ₹${Math.round(Number(state.cashRs))} · ${orders.buyLabel(state.lots)} needs ₹${cost}. Not buying the future.`;
      } else {
        state.lastError = null;
      }
      state.lastMessage = `Skeptic: ${debate.judge.why}`;
    } else {
      state.lastMessage = found.message || debate.judge.why || state.lastMessage;
    }
    state.lastTick = new Date(now).toISOString();
    store.save(state);
  } catch (err) {
    const next = store.load(now);
    const mapped = client.fromAxios ? client.fromAxios(err) : err;
    const dead = client.isSessionDead(mapped) || mapped.dead === true;
    next.lastError = dead ? 'Angel One session expired. Enter TOTP.' : mapped.message || err.message || String(err);
    next.lastMessage = dead ? 'Angel One session expired. Enter TOTP on Angel Connection.' : next.lastError;
    if (dead) {
      next.sessionOk = false;
      next.debate = totpDebate();
    }
    const wait = Number(mapped.backoffMs) || (/rate limit|HTTP 403|too many requests|exceeding access rate/i.test(next.lastError) ? 60_000 : 0);
    if (wait > 0) pauseUntil = Date.now() + wait;
    next.lastTick = new Date(now).toISOString();
    store.save(next);
    console.error('[angel-live]', next.lastError);
  } finally {
    busy = false;
  }
}

function start() {
  if (timer) return;
  timer = setInterval(() => void tick(), TICK_MS);
  const state = store.load();
  if (state.enabled || (state.fills || []).length) void tick();
  console.log('[angel-live] idle until Live Angel One; then every', TICK_MS, 'ms. No Kite.');
}

async function kick() {
  pauseUntil = 0;
  await tick();
}

async function stopLive() {
  let state = store.load();
  const account = lookupAccount(state.accountId);
  if (account && (state.fills || []).length) {
    try {
      state = await tickExits(account, { ...state, fills: state.fills }, new Date());
    } catch (err) {
      state.lastError = err.message;
    }
  }
  state.enabled = false;
  state.liveOrders = false;
  state.pending = null;
  state.lastMessage = 'Live Angel One stopped. No Kite.';
  store.save(state);
  return store.publicView(state);
}

module.exports = {
  start,
  tick,
  kick,
  stopLive,
  setClient,
  setAccountLookup,
  barsFromAngel,
  SL_PTS,
  TP_PTS,
  DNA,
};
