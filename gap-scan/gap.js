'use strict';

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function tokenOf(quote) {
  return String(quote?.symbolToken || quote?.symboltoken || quote?.token || '').trim();
}

function symbolOf(quote) {
  return String(quote?.tradingSymbol || quote?.tradingsymbol || quote?.symbol || '')
    .toUpperCase()
    .trim();
}

/**
 * Gap is today's open vs previous close — not last vs previous close.
 * Angel FULL quote `close` is the previous close while the session is live.
 */
function rowFromQuote(inst, quote) {
  const open = num(quote?.open);
  const prevClose = num(
    quote?.close ?? quote?.previousclose ?? quote?.closeprevious ?? quote?.prevclose,
  );
  const last = num(quote?.ltp ?? quote?.lasttradedprice ?? quote?.last_traded_price ?? quote?.lastPrice);
  const ready = open > 0 && prevClose > 0;
  const gapPts = ready ? round2(open - prevClose) : null;
  const gapPct = ready ? round2(((open - prevClose) / prevClose) * 100) : null;
  let side = 'wait';
  if (ready) {
    if (gapPts > 0) side = 'up';
    else if (gapPts < 0) side = 'down';
    else side = 'flat';
  }
  const filled =
    ready &&
    last > 0 &&
    ((side === 'up' && last <= prevClose) || (side === 'down' && last >= prevClose));
  return {
    id: inst.id,
    symbol: inst.symbol,
    label: inst.label,
    kind: inst.kind,
    exchange: inst.exchange,
    open: ready ? open : null,
    prevClose: prevClose > 0 ? prevClose : null,
    last: last > 0 ? last : null,
    gapPts,
    gapPct,
    side,
    filled: !!filled,
  };
}

function splitSides(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const up = list.filter((r) => r.side === 'up').sort((a, b) => (b.gapPct || 0) - (a.gapPct || 0));
  const down = list.filter((r) => r.side === 'down').sort((a, b) => (a.gapPct || 0) - (b.gapPct || 0));
  const rest = list.filter((r) => r.side !== 'up' && r.side !== 'down');
  return { up, down, rest };
}

function matchQuote(inst, quote) {
  if (!quote) return false;
  if (inst.token && tokenOf(quote) === String(inst.token)) return true;
  const got = symbolOf(quote);
  const aliases = (inst.aliases || [inst.symbol]).map((s) => String(s).toUpperCase());
  return aliases.includes(got) || aliases.includes(got.replace(/-EQ$/, ''));
}

module.exports = { num, round2, tokenOf, symbolOf, rowFromQuote, splitSides, matchQuote };
