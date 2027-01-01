/**
 * Unlimited-cash paper book for Angel research. Deducts F&O charges on close.
 */
'use strict';

const { twoLegRoundTripCharges, optionRoundTripCharges } = require('./option-charges');
const { emptyPaper, emptyStats, START_CASH_RS } = require('./research-store');

const HORIZON_MS = 60 * 60 * 1000;
const MAX_OPEN = 10_000;
const MAX_FILLS = 4_000;

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function nowIso(now) {
  return new Date(now || Date.now()).toISOString();
}

function hasStrategy(paper, strategyId) {
  const id = String(strategyId || '');
  if (!id) return false;
  return (paper.positions || []).some((p) => p.strategyId === id);
}

function alreadyTested(paper, strategyId) {
  const id = String(strategyId || '');
  if (!id) return false;
  if (hasStrategy(paper, id)) return true;
  return (paper.fills || []).some((f) => f.strategyId === id && f.side === 'SELL');
}

function buyLeg(paper, leg, extra = {}, now) {
  const symbol = String(leg.symbol || '')
    .toUpperCase()
    .trim();
  const qty = Math.floor(Number(leg.qty) || 0);
  const px = Number(leg.px);
  if (!symbol || qty < 1 || !(px > 0)) return paper;
  const cost = qty * px;
  if (cost > Number(paper.cashRs || 0) + 1e-9) return paper;
  const positions = [...(paper.positions || [])];
  const hit = positions.findIndex((p) => p.symbol === symbol);
  const kind = extra.kind || leg.kind || 'option';
  const meta = {
    kind,
    name: leg.name,
    lots: leg.lots,
    lotSize: leg.lotSize,
    right: leg.right === 'CE' || leg.right === 'PE' ? leg.right : undefined,
    strike: leg.strike,
    expiry: leg.expiry,
    under: extra.under || leg.under,
    token: leg.token,
    exchange: leg.exchange || 'NFO',
    strategyId: extra.strategyId || null,
    strategyKind: extra.strategyKind || null,
    openedAt: nowIso(now),
  };
  if (hit >= 0) {
    const p = positions[hit];
    positions[hit] = { ...p, ...meta, qty: p.qty + qty, avg: (p.avg * p.qty + cost) / (p.qty + qty) };
  } else {
    positions.push({ symbol, qty, avg: px, ...meta });
  }
  const fill = {
    id: `${Date.now()}-${symbol}`,
    time: nowIso(now),
    side: 'BUY',
    symbol,
    qty,
    px,
    kind,
    realizedRs: 0,
    chargesRs: 0,
    note: `Paper bought ${qty} ${leg.name || symbol} @ ${px}`,
    strategyId: extra.strategyId || null,
  };
  return {
    ...paper,
    cashRs: round2((Number(paper.cashRs) || START_CASH_RS) - cost),
    positions,
    fills: [...(paper.fills || []), fill].slice(-MAX_FILLS),
  };
}

function applyIntent(paper, intent, now) {
  if (!intent) return paper;
  if (alreadyTested(paper, intent.strategyId)) return paper;
  if ((paper.positions || []).length >= MAX_OPEN) return paper;
  if (intent.action === 'buy') {
    return buyLeg(
      paper,
      intent,
      {
        strategyId: intent.strategyId,
        strategyKind: intent.kind || 'stock',
        under: intent.under,
        kind: intent.kind || 'stock',
      },
      now,
    );
  }
  if (intent.action !== 'straddle') return paper;
  const extra = {
    strategyId: intent.strategyId,
    strategyKind: intent.right === 'STRANGLE' ? 'strangle' : 'straddle',
    under: intent.under,
    kind: 'option',
  };
  let next = paper;
  for (const leg of intent.legs || []) {
    if (leg.action === 'buy') next = buyLeg(next, leg, extra, now);
  }
  return next;
}

function groupByStrategy(positions) {
  const map = new Map();
  for (const p of positions || []) {
    const id = p.strategyId || p.symbol;
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(p);
  }
  return map;
}

function chargesForGroup(group, quotes) {
  const lotish = group.map((p) => Number(p.qty) || 0);
  const qty = lotish[0] || 0;
  const ce = group.find((p) => p.right === 'CE');
  const pe = group.find((p) => p.right === 'PE');
  const sellCe = ce ? Number(quotes[ce.symbol] ?? ce.avg) : 0;
  const sellPe = pe ? Number(quotes[pe.symbol] ?? pe.avg) : 0;
  if (ce && pe) return twoLegRoundTripCharges(ce.avg, sellCe, pe.avg, sellPe, qty);
  if (ce) return optionRoundTripCharges(ce.avg, sellCe, qty);
  if (pe) return optionRoundTripCharges(pe.avg, sellPe, qty);
  return 0;
}

function closeGroup(paper, group, quotes, stats, now, reason) {
  const chargesRs = chargesForGroup(group, quotes);
  let gross = 0;
  let proceeds = 0;
  const symbols = new Set(group.map((p) => p.symbol));
  const fills = [...(paper.fills || [])];
  for (const p of group) {
    const px = Number(quotes[p.symbol] ?? p.avg);
    const g = (px - p.avg) * p.qty;
    gross += g;
    proceeds += px * p.qty;
    fills.push({
      id: `${Date.now()}-S-${p.symbol}`,
      time: nowIso(now),
      side: 'SELL',
      symbol: p.symbol,
      qty: p.qty,
      px,
      kind: p.kind || 'option',
      realizedRs: round2(g),
      chargesRs: 0,
      note: `Paper sold ${p.qty} ${p.symbol} @ ${px} · ${reason}`,
      strategyId: p.strategyId || null,
    });
  }
  const share = chargesRs / Math.max(1, group.length);
  if (fills.length) fills[fills.length - 1].chargesRs = round2(chargesRs);
  const net = round2(gross - chargesRs);
  const strategyId = group[0]?.strategyId || group[0]?.symbol;
  const prev = stats[strategyId] || emptyStats();
  const kind =
    group[0]?.strategyKind ||
    (group.some((p) => p.right === 'CE') && group.some((p) => p.right === 'PE')
      ? 'straddle'
      : group[0]?.kind) ||
    'option';
  const title = group[0]?.name || group[0]?.under || group[0]?.symbol || strategyId;
  stats[strategyId] = {
    trades: prev.trades + 1,
    wins: prev.wins + (net > 0 ? 1 : 0),
    losses: prev.losses + (net > 0 ? 0 : 1),
    grossRs: round2(prev.grossRs + gross),
    chargesRs: round2(prev.chargesRs + chargesRs),
    netRs: round2(prev.netRs + net),
    kind,
    title,
  };
  return {
    paper: {
      ...paper,
      cashRs: round2((Number(paper.cashRs) || 0) + proceeds),
      realizedRs: round2((Number(paper.realizedRs) || 0) + net),
      chargesRs: round2((Number(paper.chargesRs) || 0) + chargesRs),
      positions: (paper.positions || []).filter((p) => !symbols.has(p.symbol)),
      fills: fills.slice(-MAX_FILLS),
    },
    stats,
    net,
    chargesRs,
    share,
  };
}

function unsoundOption(p) {
  if ((p.kind || 'option') !== 'option') return false;
  const strike = Number(p.strike);
  const avg = Number(p.avg);
  return strike > 0 && avg >= strike;
}

function closeExpired(paper, quotes, stats, now = new Date(), reason) {
  let next = paper;
  let nextStats = { ...stats };
  const groups = groupByStrategy(next.positions);
  const force = String(reason || '');
  for (const group of groups.values()) {
    const bad = group.some(unsoundOption);
    const opened = Math.min(...group.map((p) => Date.parse(p.openedAt || 0) || 0));
    const aged = opened && now.getTime() - opened >= HORIZON_MS;
    if (!force && !bad && !aged) continue;
    const closed = closeGroup(
      next,
      group,
      quotes,
      nextStats,
      now,
      force || (bad ? 'bad option quote' : '1h paper close'),
    );
    next = closed.paper;
    nextStats = closed.stats;
  }
  return { paper: next, stats: nextStats };
}

function markToMarket(paper, quotes) {
  const positions = paper.positions || [];
  let mtm = 0;
  let invested = 0;
  for (const p of positions) {
    invested += p.qty * p.avg;
    mtm += p.qty * Number(quotes[p.symbol] ?? p.avg);
  }
  return {
    unrealisedRs: round2(mtm - invested),
    marginRs: round2(invested),
    profitRs: round2(mtm - invested + (Number(paper.realizedRs) || 0)),
  };
}

function quotesFromMarket(market) {
  const out = {};
  const put = (symbol, ltp) => {
    const key = String(symbol || '')
      .toUpperCase()
      .trim();
    const px = Number(ltp);
    if (key && px > 0) out[key] = px;
  };
  for (const pack of [...(market?.straddles || []), ...(market?.strangles || []), ...(market?.options || [])]) {
    put(pack.ce?.symbol, pack.ce?.ltp);
    put(pack.pe?.symbol, pack.pe?.ltp);
  }
  for (const row of [
    ...(market?.nse || []),
    ...(market?.bse || []),
    ...(market?.indices || []),
    ...(market?.commodities || []),
  ]) {
    put(row.symbol, row.last);
    put(row.id, row.last);
  }
  return out;
}

module.exports = {
  HORIZON_MS,
  MAX_OPEN,
  emptyPaper,
  hasStrategy,
  alreadyTested,
  applyIntent,
  closeExpired,
  closeGroup,
  markToMarket,
  quotesFromMarket,
  groupByStrategy,
};
