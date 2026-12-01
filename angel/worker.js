'use strict';

const store = require('./store');
const client = require('./client');
const {
  fillKey,
  orderKey,
  isFilled,
  isTriggerEntry,
  isPendingEntry,
  isCancelled,
  roboFromFill,
  marketFromFill,
  triggerFromOrder,
  posKey,
  netOf,
  destNetFor,
  isExitVsNet,
  destExitToMatch,
  exitTicket,
  isWorkingOrder,
  gttOcoFromFill,
} = require('./copy');
const se = require('./secure-exit');

const TICK_MS = 2_000;
let timer = null;
let busy = false;

function canPasswordLogin(account) {
  return !!(account?.apiKey && account?.clientcode && account?.pin && account?.totpSecret);
}

async function ensureSession(account) {
  if (!account?.apiKey) return null;
  const ageMs = account.loggedAt ? Date.now() - Date.parse(account.loggedAt) : Infinity;
  if (account.jwtToken && ageMs < 10 * 60 * 1000) return account;
  if (account.refreshToken && account.jwtToken) {
    try {
      return { ...account, ...(await client.refresh(account)) };
    } catch (err) {
      if (!canPasswordLogin(account)) throw err;
    }
  }
  if (canPasswordLogin(account)) return { ...account, ...(await client.login(account)) };
  if (account.jwtToken) return account;
  return null;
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
    if (canPasswordLogin(account)) {
      const next = { ...account, ...(await client.login(account)) };
      state.accounts[id] = next;
      store.save(state);
      return next;
    }
    throw err;
  }
}

async function placeMarketCopy(dest, row, opts) {
  const ticket = marketFromFill(row, opts);
  if (!ticket.tradingsymbol || !ticket.symboltoken) throw new Error('Fill missing symbol');
  const placed = await client.placeOrder(dest, ticket);
  return {
    how: ticket.ordertype === 'LIMIT' ? 'LIMIT' : 'MARKET',
    variety: 'NORMAL',
    needGtt: true,
    side: ticket.transactiontype,
    followKey: posKey(row),
    id: placed?.orderid || placed?.uniqueorderid || '',
    note: `${ticket.ordertype} ${ticket.tradingsymbol}`,
  };
}

async function placeExitCopy(dest, row, opts) {
  const ticket = exitTicket(row, opts);
  if (!ticket.tradingsymbol || !ticket.symboltoken) throw new Error('Exit missing symbol');
  const placed = await client.placeOrder(dest, ticket);
  return {
    how: isTriggerEntry(row) ? 'EXIT_TRIGGER' : 'EXIT',
    variety: ticket.variety,
    id: placed?.orderid || placed?.uniqueorderid || '',
    note: `EXIT ${ticket.transactiontype} ${ticket.tradingsymbol}${
      ticket.triggerprice ? ` trigger ${ticket.triggerprice}` : ' mkt'
    }`,
    exit: true,
  };
}

async function placeEntryOrExit(dest, row, opts, destRows) {
  const destNet = destNetFor(row, destRows);
  if (isExitVsNet(row, destNet)) return placeExitCopy(dest, row, opts);
  const result = isTriggerEntry(row)
    ? await placeTriggerCopy(dest, row, opts)
    : await placeMarketCopy(dest, row, opts);
  const key = posKey(row);
  if (key) result.followKey = key;
  return result;
}

function markFollow(state, result) {
  if (!result?.followKey || result.exit) return;
  if (!state.follow) state.follow = {};
  state.follow[result.followKey] = true;
}

async function placeTriggerCopy(dest, row, opts) {
  const ticket = triggerFromOrder(row, opts);
  if (!ticket.tradingsymbol || !ticket.symboltoken || !(Number(ticket.triggerprice) > 0)) {
    throw new Error('Trigger order missing symbol or trigger price');
  }
  const placed = await client.placeOrder(dest, ticket);
  return {
    how: 'TRIGGER',
    variety: 'STOPLOSS',
    needGtt: true,
    side: ticket.transactiontype,
    id: placed?.orderid || placed?.uniqueorderid || '',
    note: `TRIGGER ${ticket.tradingsymbol} @ ${ticket.triggerprice}`,
  };
}

async function seedExisting(src, state) {
  const at = new Date().toISOString();
  let n = 0;
  try {
    for (const row of await client.orderBook(src)) {
      const key = orderKey(row);
      if (!key || state.copied[key]) continue;
      state.copied[key] = { at, how: 'seed', note: 'already on order book' };
      n += 1;
    }
  } catch {
    /* trade-book seed still runs */
  }
  const trades = await client.tradeBook(src);
  for (const row of trades) {
    const key = fillKey(row);
    const ok = orderKey(row);
    if (key && !state.copied[key]) {
      state.copied[key] = { at, how: 'seed', note: 'already on book before copy on' };
      n += 1;
    }
    if (ok && !state.copied[ok]) {
      state.copied[ok] = { at, how: 'seed', note: 'already on book before copy on' };
    }
  }
  return n;
}

async function cancelCopiedIfSourceCancelled(dest, row, rec) {
  if (!rec?.id || rec.cancelled || rec.how === 'seed') return false;
  try {
    await client.cancelOrder(dest, { variety: rec.variety || 'STOPLOSS', orderid: rec.id });
  } catch {
    try {
      await client.cancelOrder(dest, { variety: 'NORMAL', orderid: rec.id });
    } catch {
      /* dest may already be filled */
    }
  }
  rec.cancelled = true;
  rec.note = `${rec.note || ''} · source cancelled`;
  return true;
}

async function attachProtect(account, trades, key, side, opts) {
  const fills = (trades || []).filter((t) => isFilled(t) && posKey(t) === key);
  const t = fills[fills.length - 1];
  if (!t) return false;
  const gtt = gttOcoFromFill(
    { ...t, transactiontype: side || t.transactiontype, lotsize: t.lotsize || t.boardlotsize },
    Number(t.fillprice || t.averageprice || 0),
    opts,
  );
  if (!gtt) return false;
  await client.createGtt(account, gtt);
  return true;
}

async function protectBoth(src, dest, state, opts) {
  if (!state.protect) state.protect = {};
  let srcTrades = [];
  let destTrades = [];
  try {
    srcTrades = await client.tradeBook(src);
  } catch {
    srcTrades = [];
  }
  try {
    destTrades = await client.tradeBook(dest);
  } catch {
    destTrades = [];
  }
  for (const key of Object.keys(state.follow || {})) {
    if (!state.follow[key]) continue;
    const rec = state.protect[key] || { src: false, dest: false };
    const copied = Object.values(state.copied).find((c) => c && c.followKey === key && c.side);
    const side = copied?.side;
    if (!rec.src) {
      try {
        rec.src = await attachProtect(src, srcTrades, key, side, opts);
      } catch {
        rec.src = true;
        rec.srcFail = true;
      }
    }
    if (!rec.dest) {
      try {
        rec.dest = await attachProtect(dest, destTrades, key, side, opts);
      } catch {
        rec.dest = true;
        rec.destFail = true;
      }
    }
    state.protect[key] = rec;
  }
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
  const opts = { qtyMult: state.qtyMult, stopRs: state.stopRs, targetRs: state.targetRs };
  let destRows = [];
  let srcRows = [];
  try {
    destRows = se.positionRows(await client.getPosition(dest));
  } catch {
    destRows = [];
  }
  try {
    srcRows = se.positionRows(await client.getPosition(src));
  } catch {
    srcRows = [];
  }
  let srcOrders = [];
  try {
    srcOrders = await client.orderBook(src);
  } catch {
    srcOrders = [];
  }
  let copied = 0;
  for (const row of srcOrders) {
    const key = orderKey(row);
    if (!key) continue;
    const rec = state.copied[key];
    if (isCancelled(row) && rec) {
      if (await cancelCopiedIfSourceCancelled(dest, row, rec)) copied += 1;
      continue;
    }
    if (!isPendingEntry(row) || rec) continue;
    const result = await placeEntryOrExit(dest, row, opts, destRows);
    markFollow(state, result);
    state.copied[key] = { at: new Date().toISOString(), ...result };
    state.lastCopy = { key, symbol: row.tradingsymbol, ...result };
    copied += 1;
  }
  const trades = await client.tradeBook(src);
  for (const row of trades) {
    if (!isFilled(row)) continue;
    const ok = orderKey(row);
    if (ok && state.copied[ok]) continue;
    const key = fillKey(row);
    if (!key || state.copied[key]) continue;
    const result = await placeEntryOrExit(dest, row, opts, destRows);
    markFollow(state, result);
    state.copied[key] = { at: new Date().toISOString(), ...result };
    if (ok) state.copied[ok] = state.copied[key];
    state.lastCopy = { key, symbol: row.tradingsymbol, ...result };
    copied += 1;
  }
  copied += await followSourceExits(src, dest, state, srcRows, destRows, srcOrders, opts);
  await protectBoth(src, dest, state, opts);
  state.lastError = null;
  state.lastTick = new Date().toISOString();
  state.lastMessage = copied ? `Copied ${copied}` : 'Watching source: market, trigger, and exits';
  store.save(state);
}

async function followSourceExits(src, dest, state, srcRows, destRows, srcOrders, opts) {
  if (!state.follow) state.follow = {};
  let n = 0;
  let destOrders = [];
  try {
    destOrders = await client.orderBook(dest);
  } catch {
    destOrders = [];
  }
  for (const key of Object.keys(state.follow)) {
    if (!state.follow[key]) continue;
    const destP = destRows.find((p) => posKey(p) === key);
    const srcP = srcRows.find((p) => posKey(p) === key);
    const srcNet = srcP ? netOf(srcP) : 0;
    const destNet = destP ? netOf(destP) : 0;
    if (!destNet) {
      const destPending = destOrders.some((o) => isWorkingOrder(o) && posKey(o) === key);
      if (!destPending && !srcNet) state.follow[key] = false;
      continue;
    }
    const srcStillPending = srcOrders.some((o) => isWorkingOrder(o) && posKey(o) === key);
    if (srcStillPending) continue;
    const plan = destExitToMatch(srcNet, destNet);
    if (!plan || !destP) continue;
    for (const spec of se.cancelsForPositions(destOrders, [destP])) {
      try {
        await client.cancelOrder(dest, spec);
      } catch {
        /* still flatten */
      }
    }
    const ticket = exitTicket(
      {
        ...destP,
        transactiontype: plan.side,
        quantity: plan.qty,
        variety: 'NORMAL',
        ordertype: 'MARKET',
        triggerprice: 0,
      },
      opts,
    );
    ticket.quantity = String(plan.qty);
    ticket.transactiontype = plan.side;
    ticket.ordertype = 'MARKET';
    ticket.variety = 'NORMAL';
    ticket.price = '0';
    delete ticket.triggerprice;
    await client.placeOrder(dest, ticket);
    state.lastCopy = { key, symbol: destP.tradingsymbol, how: 'EXIT', note: `EXIT follow ${plan.side} ${plan.qty}` };
    n += 1;
  }
  return n;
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
