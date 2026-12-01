'use strict';

const store = require('./store');
const client = require('./client');
const { fillKey, isFilled, roboFromFill, marketFromFill, gttOcoFromFill } = require('./copy');

const TICK_MS = 2_000;
let timer = null;
let busy = false;

async function ensureSession(role) {
  const state = store.load();
  const account = state[role];
  if (!account?.apiKey || !account?.clientcode || !account?.totpSecret) return null;
  const ageMs = account.loggedAt ? Date.now() - Date.parse(account.loggedAt) : Infinity;
  if (account.jwtToken && ageMs < 10 * 60 * 1000) return account;
  try {
    const next = account.refreshToken && account.jwtToken ? await client.refresh(account) : await client.login(account);
    state[role] = { ...account, ...next };
    store.save(state);
    return state[role];
  } catch (err) {
    if (account.refreshToken) {
      const next = await client.login(account);
      state[role] = { ...account, ...next };
      store.save(state);
      return state[role];
    }
    throw err;
  }
}

async function placeCopy(wife, row, opts) {
  const robo = roboFromFill(row, opts);
  if (!robo.tradingsymbol || !robo.symboltoken) throw new Error('Fill missing symbol');
  try {
    const placed = await client.placeOrder(wife, robo);
    return { how: 'ROBO', id: placed?.orderid || placed?.uniqueorderid || '', note: `ROBO ${robo.tradingsymbol}` };
  } catch (err) {
    if (!/AB2002|ROBO|bracket/i.test(err.message || err.code || '')) throw err;
  }
  const market = marketFromFill(row, opts);
  const placed = await client.placeOrder(wife, market);
  const fillPx = Number(row.fillprice || row.averageprice || 0);
  const gtt = gttOcoFromFill(row, fillPx, opts);
  let gttId = '';
  if (gtt) {
    try {
      const rule = await client.createGtt(wife, gtt);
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

async function seedExisting(mine, state) {
  const trades = await client.tradeBook(mine);
  let n = 0;
  for (const row of trades) {
    const key = fillKey(row);
    if (!key || state.copied[key]) continue;
    state.copied[key] = { at: new Date().toISOString(), how: 'seed', note: 'already on book before copy on' };
    n += 1;
  }
  return n;
}

async function tickOnce() {
  if (busy) return;
  const state = store.load();
  if (!state.copyOn) return;
  busy = true;
  try {
    const mine = await ensureSession('mine');
    const wife = await ensureSession('wife');
    if (!mine) throw new Error('Your Angel login is missing. Open Get Token.');
    if (!wife) throw new Error("Wife's Angel login is missing. Open Get Token.");
    if (!state.copied.__seeded) {
      const n = await seedExisting(mine, state);
      state.copied.__seeded = { at: new Date().toISOString(), n };
      state.lastMessage = `Copy on — skipping ${n} existing fill(s)`;
      state.lastError = null;
      state.lastTick = new Date().toISOString();
      store.save(state);
      return;
    }
    const trades = await client.tradeBook(mine);
    const opts = { qtyMult: state.qtyMult, stopRs: state.stopRs, targetRs: state.targetRs };
    let copied = 0;
    for (const row of trades) {
      if (!isFilled(row)) continue;
      const key = fillKey(row);
      if (!key || state.copied[key]) continue;
      const result = await placeCopy(wife, row, opts);
      state.copied[key] = { at: new Date().toISOString(), ...result };
      state.lastCopy = { key, symbol: row.tradingsymbol, ...result };
      copied += 1;
    }
    state.lastError = null;
    state.lastTick = new Date().toISOString();
    state.lastMessage = copied
      ? `Copied ${copied} fill(s) to wife`
      : 'Watching your Angel trades';
    store.save(state);
  } catch (err) {
    const next = store.load();
    next.lastError = err.message || String(err);
    next.lastTick = new Date().toISOString();
    store.save(next);
  } finally {
    busy = false;
  }
}

function start() {
  if (timer) return;
  timer = setInterval(() => {
    void tickOnce();
  }, TICK_MS);
  console.log('[angel-copy] watching your Angel fills every', TICK_MS, 'ms');
  void tickOnce();
}

function kick() {
  void tickOnce();
}

module.exports = { start, kick, tickOnce, ensureSession };
