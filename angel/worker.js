'use strict';

const store = require('./store');
const client = require('./client');
const { fillKey, isFilled, roboFromFill, marketFromFill, gttOcoFromFill } = require('./copy');
const se = require('./secure-exit');

const TICK_MS = 2_000;
let timer = null;
let busy = false;

async function ensureSession(account) {
  if (!account?.apiKey || !account?.clientcode || !account?.totpSecret) return null;
  const ageMs = account.loggedAt ? Date.now() - Date.parse(account.loggedAt) : Infinity;
  if (account.jwtToken && ageMs < 10 * 60 * 1000) return account;
  const next =
    account.refreshToken && account.jwtToken ? await client.refresh(account) : await client.login(account);
  return { ...account, ...next };
}

async function refreshAccount(state, id) {
  const account = state.accounts[id];
  if (!account) return null;
  try {
    const next = await ensureSession(account);
    if (!next) return null;
    state.accounts[id] = next;
    store.save(state);
    return next;
  } catch (err) {
    if (account.refreshToken) {
      const next = { ...account, ...(await client.login(account)) };
      state.accounts[id] = next;
      store.save(state);
      return next;
    }
    throw err;
  }
}

async function placeCopy(dest, row, opts) {
  const robo = roboFromFill(row, opts);
  if (!robo.tradingsymbol || !robo.symboltoken) throw new Error('Fill missing symbol');
  try {
    const placed = await client.placeOrder(dest, robo);
    return { how: 'ROBO', id: placed?.orderid || placed?.uniqueorderid || '', note: `ROBO ${robo.tradingsymbol}` };
  } catch (err) {
    if (!/AB2002|ROBO|bracket/i.test(err.message || err.code || '')) throw err;
  }
  const market = marketFromFill(row, opts);
  const placed = await client.placeOrder(dest, market);
  const fillPx = Number(row.fillprice || row.averageprice || 0);
  const gtt = gttOcoFromFill(row, fillPx, opts);
  let gttId = '';
  if (gtt) {
    try {
      const rule = await client.createGtt(dest, gtt);
      gttId = rule?.id || rule?.ruleid || '';
    } catch {
      /* ROBO blocked; market is in. GTT may fail on MIS. */
    }
  }
  return {
    how: gttId ? 'MARKET+GTT' : 'MARKET',
    id: placed?.orderid || placed?.uniqueorderid || '',
    note: `${market.tradingsymbol} ${gttId ? `GTT ${gttId}` : 'no GTT'}`,
  };
}

async function seedExisting(src, state) {
  const trades = await client.tradeBook(src);
  let n = 0;
  for (const row of trades) {
    const key = fillKey(row);
    if (!key || state.copied[key]) continue;
    state.copied[key] = { at: new Date().toISOString(), how: 'seed', note: 'already on book before copy on' };
    n += 1;
  }
  return n;
}

async function runCopy(state) {
  if (!state.copyOn) return;
  const fromId = state.copyFrom;
  const toId = state.copyTo;
  if (!fromId || !toId || fromId === toId) throw new Error('Pick two different Angel accounts to copy.');
  const src = await refreshAccount(state, fromId);
  const dest = await refreshAccount(state, toId);
  if (!src) throw new Error('Copy-from account is not logged in. Open Get Token.');
  if (!dest) throw new Error('Copy-to account is not logged in. Open Get Token.');
  if (!state.copied.__seeded) {
    const n = await seedExisting(src, state);
    state.copied.__seeded = { at: new Date().toISOString(), n, from: fromId, to: toId };
    state.lastMessage = `Copy on — skipping ${n} existing fill(s)`;
    state.lastError = null;
    state.lastTick = new Date().toISOString();
    store.save(state);
    return;
  }
  const trades = await client.tradeBook(src);
  const opts = { qtyMult: state.qtyMult, stopRs: state.stopRs, targetRs: state.targetRs };
  let copied = 0;
  for (const row of trades) {
    if (!isFilled(row)) continue;
    const key = fillKey(row);
    if (!key || state.copied[key]) continue;
    const result = await placeCopy(dest, row, opts);
    state.copied[key] = { at: new Date().toISOString(), ...result };
    state.lastCopy = { key, symbol: row.tradingsymbol, ...result };
    copied += 1;
  }
  state.lastError = null;
  state.lastTick = new Date().toISOString();
  state.lastMessage = copied ? `Copied ${copied} fill(s)` : 'Watching copy source trades';
  store.save(state);
}

async function runSecureExit(state, id) {
  const acc = state.accounts[id];
  if (!acc?.secureExitOn) return;
  if (!(Number(acc.lossRs) > 0 || Number(acc.gainRs) > 0)) return;
  const live = await refreshAccount(state, id);
  if (!live) return;
  const rows = se.positionRows(await client.getPosition(live));
  const pnl = Math.round(se.bookPnl(rows) * 100) / 100;
  live.lastPnl = pnl;
  const why = se.shouldFire(pnl, live.lossRs, live.gainRs);
  if (!why) {
    state.accounts[id] = live;
    store.save(state);
    return;
  }
  const open = rows.filter(se.openPosition);
  if (!open.length) {
    live.secureExitOn = false;
    live.lastSecureExit = { at: new Date().toISOString(), why, pnl, n: 0, note: 'no open Intraday/F&O' };
    state.accounts[id] = live;
    store.save(state);
    return;
  }
  let orders = [];
  try {
    orders = await client.orderBook(live);
  } catch {
    orders = [];
  }
  for (const spec of se.cancelsForPositions(orders, open)) {
    try {
      await client.cancelOrder(live, spec);
    } catch {
      /* keep flattening */
    }
  }
  let n = 0;
  for (const row of open) {
    const exit = se.exitFromPosition(row);
    if (!exit?.tradingsymbol || !exit.symboltoken) continue;
    await client.placeOrder(live, exit);
    n += 1;
  }
  live.secureExitOn = false;
  live.lastSecureExit = {
    at: new Date().toISOString(),
    why,
    pnl,
    n,
    note: `Secure Exit ${why} at ₹${pnl} — flattened ${n}`,
  };
  state.accounts[id] = live;
  state.lastMessage = `${live.label || id}: ${live.lastSecureExit.note}`;
  store.save(state);
}

async function tickOnce() {
  if (busy) return;
  const state = store.load();
  const anyExit = Object.values(state.accounts || {}).some((a) => a.secureExitOn);
  if (!state.copyOn && !anyExit) return;
  busy = true;
  try {
    try {
      await runCopy(state);
    } catch (err) {
      const next = store.load();
      next.lastError = err.message || String(err);
      next.lastTick = new Date().toISOString();
      store.save(next);
    }
    const latest = store.load();
    for (const id of Object.keys(latest.accounts || {})) {
      try {
        await runSecureExit(latest, id);
      } catch (err) {
        const cur = store.load();
        if (cur.accounts[id]) cur.accounts[id].lastSecureExit = { at: new Date().toISOString(), error: err.message };
        cur.lastError = `${cur.accounts[id]?.label || id}: ${err.message || err}`;
        cur.lastTick = new Date().toISOString();
        store.save(cur);
      }
    }
  } finally {
    busy = false;
  }
}

function start() {
  if (timer) return;
  store.save(store.load());
  timer = setInterval(() => {
    void tickOnce();
  }, TICK_MS);
  console.log('[angel-copy] watching Angel fills / Secure Exit every', TICK_MS, 'ms');
  void tickOnce();
}

function kick() {
  void tickOnce();
}

module.exports = { start, kick, tickOnce, ensureSession };
