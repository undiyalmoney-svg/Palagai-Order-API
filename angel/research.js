'use strict';

const { connectedAccount } = require('../gap-scan/scan');
const { scanMarket, rankStrategies, emptyMarket } = require('./research-market');

const MONTHS = 'JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC';

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

function fillPx(row) {
  return num(row.fillprice || row.fillPrice || row.averageprice || row.averagePrice || row.avgprice || row.price);
}

function fillQty(row) {
  return num(row.fillsize || row.fillSize || row.filledshares || row.quantity || row.qty);
}

function symbolOf(row) {
  return String(row.tradingsymbol || row.tradingSymbol || row.symbol || '')
    .toUpperCase()
    .trim();
}

function sideOf(row) {
  return String(row.transactiontype || row.transactionType || '')
    .toUpperCase()
    .trim();
}

function rightOf(symbol) {
  const s = String(symbol || '').toUpperCase();
  if (s.endsWith('CE')) return 'CE';
  if (s.endsWith('PE')) return 'PE';
  return 'EQ';
}

function prettyName(symbol) {
  const s = String(symbol || '')
    .toUpperCase()
    .replace(/\s+/g, '');
  const re = new RegExp(`^([A-Z]+)(\\d{2})?(${MONTHS})(\\d{2})(\\d+)(CE|PE)$`);
  const m = re.exec(s);
  if (!m) return String(symbol || '').toUpperCase();
  return [m[1], `${m[3]}${m[4]}`, m[5], m[6]].join(' ');
}

function emptyView(extra = {}) {
  return {
    paperOnly: true,
    liveTrading: false,
    connected: false,
    needTotp: false,
    message: null,
    disclaimer: 'Research only. This bot cannot place, modify, or cancel Angel One orders.',
    fills: [],
    closed: [],
    open: [],
    notes: [],
    summary: {
      fillCount: 0,
      closedCount: 0,
      openCount: 0,
      wins: 0,
      losses: 0,
      winPct: 0,
      realizedRs: 0,
      unrealisedRs: 0,
      netRs: 0,
    },
    market: emptyMarket(),
    strategies: [],
    best: null,
    breadth: { up: 0, down: 0, pct: 0 },
    ...extra,
  };
}

function mapFill(row) {
  const symbol = symbolOf(row);
  const side = sideOf(row);
  const px = fillPx(row);
  const qty = fillQty(row);
  if (!symbol || !(px > 0) || !(qty > 0) || (side !== 'BUY' && side !== 'SELL')) return null;
  return {
    symbol,
    name: prettyName(symbol),
    side,
    qty,
    px: round2(px),
    right: rightOf(symbol),
    time: String(row.filltime || row.fillTime || row.updatetime || row.orderTime || ''),
    orderId: String(row.orderid || row.orderId || row.fillid || ''),
    exchange: String(row.exchange || '').toUpperCase(),
    product: String(row.producttype || row.productType || ''),
  };
}

function pairClosed(fills) {
  const events = [...fills].sort((a, b) => String(a.time).localeCompare(String(b.time)));
  const books = new Map();
  for (const ev of events) {
    const cur = books.get(ev.symbol) || { queue: [], closed: [] };
    if (ev.side === 'BUY') {
      cur.queue.push({ px: ev.px, q: ev.qty });
    } else {
      let left = ev.qty;
      while (left > 0 && cur.queue.length) {
        const front = cur.queue[0];
        const take = Math.min(front.q, left);
        cur.closed.push({
          symbol: ev.symbol,
          name: ev.name,
          qty: take,
          buy: front.px,
          sell: ev.px,
          pnl: round2((ev.px - front.px) * take),
          right: ev.right,
        });
        front.q = round2(front.q - take);
        left = round2(left - take);
        if (front.q <= 0) cur.queue.shift();
      }
    }
    books.set(ev.symbol, cur);
  }
  return [...books.values()].flatMap((b) => b.closed);
}

function mapOpen(row, quotes) {
  const symbol = symbolOf(row);
  const qty = num(row.netqty || row.netQty || row.quantity);
  if (!symbol || !qty) return null;
  const avg = num(row.avgnetprice || row.avgNetPrice || row.averageprice || row.avgprice || row.avgPrice);
  const quoted = quotes[symbol];
  const ltp = num(quoted ?? row.ltp ?? row.lasttradedprice) || null;
  const pnl = ltp != null && avg > 0 ? round2((ltp - avg) * qty) : round2(num(row.pnl || row.unrealisedpnl));
  const cost = avg * Math.abs(qty);
  return {
    symbol,
    name: prettyName(symbol),
    qty,
    avg: round2(avg),
    ltp: ltp != null && ltp > 0 ? round2(ltp) : null,
    pnl,
    pnlPct: cost > 0 ? round2((pnl / cost) * 100) : 0,
    right: rightOf(symbol),
    exchange: String(row.exchange || '').toUpperCase(),
    product: String(row.producttype || row.productType || ''),
  };
}

function notesOf({ closed, open, summary, best }) {
  const notes = ['Research only — live trade is not allowed. No live or real-time order will be sent from this bot.'];
  if (best?.title) {
    notes.push(`Tape pick: ${best.title} (score ${best.score}). Paper-test only.`);
  }
  if (!closed.length && !open.length) {
    notes.push('Angel One has no fills or open positions to study right now.');
    return notes;
  }
  if (closed.length) {
    notes.push(
      `Closed ${closed.length} round trip${closed.length === 1 ? '' : 's'}: ${summary.wins} green, ${summary.losses} red, realized ₹${summary.realizedRs.toLocaleString('en-IN')}.`,
    );
  }
  const pe = open.filter((p) => p.right === 'PE');
  const ce = open.filter((p) => p.right === 'CE');
  const pePnl = pe.reduce((s, p) => s + p.pnl, 0);
  const cePnl = ce.reduce((s, p) => s + p.pnl, 0);
  if (pe.length && ce.length) {
    if (pePnl > 0 && cePnl < 0) {
      notes.push('Open PE is paying while open CE is red. Do not add to the losing CE — this desk is research only.');
    } else if (cePnl > 0 && pePnl < 0) {
      notes.push('Open CE is paying while open PE is red. Do not add to the losing PE — this desk is research only.');
    }
  }
  const worst = [...open].sort((a, b) => a.pnl - b.pnl)[0];
  const bestOpen = [...open].sort((a, b) => b.pnl - a.pnl)[0];
  if (worst && worst.pnl < 0) notes.push(`Largest open leak: ${worst.name} ₹${worst.pnl.toLocaleString('en-IN')} (${worst.pnlPct}%).`);
  if (bestOpen && bestOpen.pnl > 0) notes.push(`Largest open cushion: ${bestOpen.name} ₹${bestOpen.pnl.toLocaleString('en-IN')} (${bestOpen.pnlPct}%).`);
  return notes;
}

function analyze({ trades, positions, quotes }) {
  const fills = (trades || []).map(mapFill).filter(Boolean);
  const closed = pairClosed(fills);
  const open = (positions || []).map((row) => mapOpen(row, quotes || {})).filter(Boolean);
  const wins = closed.filter((t) => t.pnl > 0).length;
  const losses = closed.filter((t) => t.pnl < 0).length;
  const realizedRs = round2(closed.reduce((s, t) => s + t.pnl, 0));
  const unrealisedRs = round2(open.reduce((s, t) => s + t.pnl, 0));
  const summary = {
    fillCount: fills.length,
    closedCount: closed.length,
    openCount: open.length,
    wins,
    losses,
    winPct: closed.length ? round2((wins / closed.length) * 100) : 0,
    realizedRs,
    unrealisedRs,
    netRs: round2(realizedRs + unrealisedRs),
  };
  return {
    paperOnly: true,
    liveTrading: false,
    fills,
    closed,
    open,
    summary,
    notes: notesOf({ closed, open, summary }),
  };
}

function withMarket(book, market) {
  const ranked = rankStrategies({ market, book });
  const notes = notesOf({
    closed: book.closed,
    open: book.open,
    summary: book.summary,
    best: ranked.best,
  });
  return {
    ...book,
    paperOnly: true,
    liveTrading: false,
    market,
    strategies: ranked.ideas,
    best: ranked.best,
    breadth: ranked.breadth,
    notes,
    disclaimer: 'Research only. Live trade is not allowed. This bot cannot place, modify, or cancel Angel One orders.',
  };
}

async function quotesFor(client, account, positions) {
  const byEx = {};
  const symbols = {};
  for (const row of positions || []) {
    const exch = String(row.exchange || '').toUpperCase();
    const token = String(row.symboltoken || row.symbolToken || '').trim();
    const symbol = symbolOf(row);
    if (!exch || !token || !symbol) continue;
    byEx[exch] = byEx[exch] || [];
    byEx[exch].push(token);
    symbols[`${exch}:${token}`] = symbol;
  }
  if (!Object.keys(byEx).length || typeof client.getQuotes !== 'function') return {};
  const fetched = await client.getQuotes(account, byEx, 'LTP').catch(() => []);
  const out = {};
  for (const row of fetched || []) {
    const exch = String(row.exchange || '').toUpperCase();
    const token = String(row.symbolToken || row.symboltoken || '').trim();
    const symbol = symbols[`${exch}:${token}`] || symbolOf(row);
    const ltp = num(row.ltp || row.last_traded_price || row.lastPrice);
    if (symbol && ltp > 0) out[symbol] = ltp;
  }
  return out;
}

async function runResearch(opts = {}) {
  const store = opts.store;
  const api = opts.client;
  const state = store?.load?.() || {};
  const account = connectedAccount(state, opts.accountId);
  if (!account) {
    return emptyView({
      needTotp: true,
      message: 'Connect Angel One first. Research reads the trade book only.',
    });
  }
  try {
    const [trades, positions] = await Promise.all([
      api.getTradeBook(account),
      api.getPositions(account),
    ]);
    const quotes = await quotesFor(api, account, positions);
    const view = analyze({ trades, positions, quotes });
    let market = emptyMarket({ connected: true });
    try {
      market = await (opts.scanMarket || scanMarket)({
        store,
        client: api,
        account,
        accountId: opts.accountId,
        loadMaster: opts.loadMaster,
        now: opts.now,
      });
    } catch (scanErr) {
      if (scanErr.dead || scanErr.code === 'AG8001') throw scanErr;
      market = emptyMarket({
        connected: true,
        message: scanErr.message || 'Market scan failed.',
      });
    }
    return {
      ...withMarket(view, market),
      connected: true,
      needTotp: false,
      message: null,
    };
  } catch (err) {
    if (err.dead || err.code === 'AG8001') throw err;
    return emptyView({
      connected: true,
      message: err.message || 'Could not read Angel One trade book.',
    });
  }
}

module.exports = {
  runResearch,
  analyze,
  prettyName,
  pairClosed,
  mapFill,
  emptyView,
  withMarket,
  notesOf,
};
