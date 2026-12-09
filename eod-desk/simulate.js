'use strict';

const ENGINE_VERSION = '1.0.0-eod-dual-cap';

function roundRs(n) {
  return Math.round(n * 100) / 100;
}

function workingCapital(assumed, angelCash) {
  const cap = Number(assumed);
  if (!(cap > 0)) return 0;
  const cash = Number(angelCash);
  if (cash > 0) return Math.min(cap, cash);
  return cap;
}

function charges(notional) {
  return Math.max(8, Math.abs(notional) * 0.00045);
}

function sizeTrade(book, capital, refPx) {
  const px = Number(refPx);
  if (!(px > 0) || !(capital > 0)) return { qty: 0, premium: 0, notional: 0 };
  if (book.product === 'equity') {
    const qty = Math.floor(capital / px);
    return { qty, premium: px, notional: qty * px };
  }
  const premium = px * Number(book.premiumPct || 0.004);
  const lot = Number(book.lot || 1);
  const perLot = premium * lot;
  if (!(perLot > 0) || perLot > capital) return { qty: 0, premium, notional: 0 };
  const lots = Math.floor(capital / perLot);
  return { qty: lots, premium, notional: lots * perLot };
}

function tradePnl(book, dir, next, sized) {
  if (!(sized.qty > 0) || !dir) return 0;
  if (book.product === 'equity') {
    return dir * sized.qty * (next.c - next.o);
  }
  const delta = 0.5;
  const move = dir * delta * (next.c - next.o);
  const lot = Number(book.lot || 1);
  return sized.qty * lot * move;
}

function simulate(bars, strategy, book, capital, angelCash) {
  const cap = workingCapital(capital, angelCash);
  const trades = [];
  let net = 0;
  let wins = 0;
  const start = Math.max(strategy.lookback || 0, 1);
  for (let i = start; i < bars.length - 1; i++) {
    const sig = strategy.signal(bars, i);
    if (!sig || !sig.dir) continue;
    const next = bars[i + 1];
    const sized = sizeTrade(book, cap, bars[i].c);
    if (!(sized.qty > 0)) continue;
    const gross = tradePnl(book, sig.dir, next, sized);
    const fee = charges(sized.notional);
    const pnl = roundRs(gross - fee);
    net = roundRs(net + pnl);
    if (pnl > 0) wins += 1;
    trades.push({
      signalDay: bars[i].d,
      tradeDay: next.d,
      dir: sig.dir,
      reason: sig.reason,
      qty: sized.qty,
      pnl,
    });
  }
  const n = trades.length;
  return {
    strategyId: strategy.id,
    strategyName: strategy.name,
    capital,
    workingCapital: cap,
    trades: n,
    wins,
    winPct: n ? roundRs((100 * wins) / n) : 0,
    net,
    dayPct: n ? roundRs(net / n) : 0,
    skippedNoSize: cap > 0 && n === 0,
  };
}

function nextPlan(bars, strategy, book, capital, angelCash) {
  if (!bars.length) {
    return { dir: 0, reason: 'no bars', instrument: 'NO TRADE', qty: 0, workingCapital: 0 };
  }
  const i = bars.length - 1;
  const sig = i >= (strategy.lookback || 0) ? strategy.signal(bars, i) : { dir: 0, reason: 'need history' };
  const cap = workingCapital(capital, angelCash);
  const last = bars[i];
  const sized = sizeTrade(book, cap, last.c);
  const dir = sig?.dir || 0;
  let instrument = 'NO TRADE';
  if (dir && sized.qty > 0) {
    if (book.product === 'equity') instrument = dir > 0 ? 'BUY shares' : 'SELL shares';
    else instrument = dir > 0 ? 'BUY CE' : 'BUY PE';
  } else if (dir && !(sized.qty > 0)) {
    instrument = 'SKIP — capital cannot size 1 lot / 1 share';
  }
  return {
    dir,
    reason: sig?.reason || 'no signal',
    instrument,
    qty: dir ? sized.qty : 0,
    premium: sized.premium || null,
    workingCapital: cap,
    signalDay: last.d,
  };
}

module.exports = {
  ENGINE_VERSION,
  workingCapital,
  sizeTrade,
  tradePnl,
  simulate,
  nextPlan,
};
