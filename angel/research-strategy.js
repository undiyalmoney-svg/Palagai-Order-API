/**
 * Discover sleeves, paper-test them, confirm the one that pays after brokerage.
 * Teach that result. Never sit dump. Never live-trade.
 */
'use strict';

const DISCOVER_RULE =
  'Analyze every second. Discover a sleeve, paper-test every name that still pays after brokerage, confirm the winner. Skip call+put in chop. Do not sit dump. Not a guaranteed live profit.';

function skipBothSidesInChop(lab) {
  return lab?.marketMove?.side === 'chop' && !(lab.pass || []).length;
}

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

const LABELS = {
  stock: 'NSE stock longs',
  option: 'single options',
  straddle: 'ATM straddles',
  strangle: 'OTM strangles',
  buy: 'buyer-side entries',
  sell: 'seller-side entries',
};

function kindOf(id, row = {}) {
  const k = String(row.kind || row.strategyKind || '').toLowerCase();
  if (k === 'stock' || k === 'option' || k === 'straddle' || k === 'strangle' || k === 'buy' || k === 'sell') {
    return k;
  }
  const s = String(id || '');
  if (/strangle/i.test(s)) return 'strangle';
  if (/straddle/i.test(s)) return 'straddle';
  if (/trap-buyers|-sell-/i.test(s) && /exit-/i.test(s)) return 'sell';
  if (/trap-sellers|-buy-/i.test(s) && /exit-/i.test(s)) return 'buy';
  if (/stock/i.test(s)) return 'stock';
  return 'option';
}

function kindFromIntent(intent) {
  if (!intent) return '';
  if (intent.right === 'STRANGLE') return 'strangle';
  if (intent.action === 'straddle' || intent.right === 'STRADDLE') return 'straddle';
  return intent.kind === 'stock' ? 'stock' : 'option';
}

function sleevesFromStats(stats) {
  const by = {};
  for (const [id, row] of Object.entries(stats || {})) {
    if (!row || !(Number(row.trades) > 0)) continue;
    const kind = kindOf(id, row);
    const b = by[kind] || {
      kind,
      label: LABELS[kind] || kind,
      trades: 0,
      wins: 0,
      losses: 0,
      netRs: 0,
      chargesRs: 0,
      bestName: '',
      bestNet: -Infinity,
    };
    b.trades += Number(row.trades) || 0;
    b.wins += Number(row.wins) || 0;
    b.losses += Number(row.losses) || 0;
    b.netRs = round2(b.netRs + (Number(row.netRs) || 0));
    b.chargesRs = round2(b.chargesRs + (Number(row.chargesRs) || 0));
    const net = Number(row.netRs) || 0;
    if (net > b.bestNet) {
      b.bestNet = net;
      b.bestName = String(row.title || id.split('-')[0] || '');
    }
    by[kind] = b;
  }
  return Object.values(by);
}

function skipMap(sleeves, lab) {
  const skip = { stock: false, option: false, straddle: false, strangle: false, buy: false, sell: false };
  for (const s of sleeves) {
    if (s.trades >= 2 && s.netRs <= 0) skip[s.kind] = true;
  }
  if (skipBothSidesInChop(lab)) {
    skip.straddle = true;
    skip.strangle = true;
  }
  return skip;
}

function slim(s) {
  return {
    kind: s.kind,
    label: s.label,
    netRs: s.netRs,
    wins: s.wins,
    trades: s.trades,
    bestName: s.bestName || '',
  };
}

function learnLesson(stats, paper, lab, now) {
  const sleeves = sleevesFromStats(stats);
  const skip = skipMap(sleeves, lab);
  const confirmedList = sleeves.filter((s) => s.trades >= 1 && s.netRs > 0).sort((a, b) => b.netRs - a.netRs);
  const ruledOut = sleeves.filter((s) => s.trades >= 2 && s.netRs <= 0).map(slim);
  const testing = [
    ...new Set(
      (paper?.positions || [])
        .map((p) => p.strategyKind || kindOf(p.strategyId, p))
        .filter(Boolean),
    ),
  ];
  const top = confirmedList[0] || null;
  let rule;
  if (top) {
    const name = top.bestName ? ` (${top.bestName})` : '';
    const out = ruledOut.length
      ? ` Ruled out: ${ruledOut.map((r) => `${r.label} ₹${r.netRs}`).join(', ')}.`
      : '';
    rule = `Confirmed on paper: ${top.label}${name} paid ₹${top.netRs} after brokerage (${top.wins} of ${top.trades} tests).${out} Keep testing this sleeve. Not a guaranteed live profit.`;
  } else if (testing.length) {
    rule = `Testing ${testing.join(', ')}. No sleeve confirmed yet after brokerage. Discover, paper-test, then confirm. Do not sit dump. Not a guaranteed live profit.`;
  } else if (ruledOut.length) {
    rule = `Ruled out: ${ruledOut.map((r) => `${r.label} ₹${r.netRs}`).join(', ')}. Still discovering a sleeve that pays after brokerage. Do not sit dump. Not a guaranteed live profit.`;
  } else {
    rule = DISCOVER_RULE;
  }
  return {
    id: top ? `confirmed-${top.kind}` : testing.length ? 'testing' : 'discover-test-confirm',
    rule,
    why: top
      ? `Paper closed ${top.wins} of ${top.trades} in ${top.label}. Live trade is not allowed.`
      : 'No paper confirmation yet. Keep discovering. Live trade is not allowed.',
    learnedAt: new Date(now || Date.now()).toISOString(),
    confirmed: top ? slim(top) : null,
    ruledOut,
    testing,
    skip,
  };
}

function describeStrategy(strategy) {
  if (strategy?.rule) return `Strategy: ${strategy.rule}`;
  return '';
}

module.exports = {
  DISCOVER_RULE,
  HUNT_RULE: DISCOVER_RULE,
  CHOP_RULE: DISCOVER_RULE,
  skipBothSidesInChop,
  isChopStandDown: skipBothSidesInChop,
  kindOf,
  kindFromIntent,
  learnLesson,
  learnHuntStrategy: (lab, mtm, now) => learnLesson({}, { positions: [] }, lab, now),
  describeStrategy,
  sleevesFromStats,
};
