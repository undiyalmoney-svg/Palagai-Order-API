'use strict';

const { runResearch } = require('./research');
const { skipBothSidesInChop, describeStrategy, DISCOVER_RULE } = require('./research-strategy');

const LIVE_BAN = 'Live trade is not allowed.';
const LIVE_REFUSE =
  'Live trade is not allowed. This bot only reads Angel One data, answers research questions, and paper-trades.';

function withLiveBan(text) {
  const s = String(text || '').trim();
  if (!s) return LIVE_BAN;
  if (/live trade is not allowed\.?\s*$/i.test(s)) return s;
  return `${s} ${LIVE_BAN}`;
}

function wantsLiveTrade(q) {
  const s = String(q || '').toLowerCase();
  if (!s.trim()) return false;
  if (/\blive trade is not allowed\b/.test(s)) return false;
  const live = /\b(live|real[- ]?time|real money|real order)\b/.test(s);
  const paper = /\bpaper\b/.test(s);
  const place = /\bplace\s+(an?\s+)?(live\s+)?order\b/.test(s);
  const action = /\b(buy|sell|short|long|entry|exit|execute|order|trade)\b/.test(s);
  const readOnly = /\b(position|positions|book|pnl|trade book|fills?|research|analy[sz]e|scan|how is|what is)\b/.test(s);
  if (place && !paper) return true;
  if (live && action && paper) return true;
  if (live && action && !readOnly) return true;
  if (/\b(buy|sell)\s+(it\s+)?live\b/.test(s)) return true;
  return false;
}

function rupee(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return '—';
  return x.toLocaleString('en-IN', { maximumFractionDigits: 2 });
}

function describeBest(best) {
  if (!best || best.id === 'stand-down') {
    return 'I am still discovering. Paper-test a sleeve, then confirm the one that pays after brokerage. Do not sit dump. Live trade is not allowed.';
  }
  return [
    `I found: ${best.title}.`,
    best.instrument && best.instrument !== '—' ? `The paper-test is ${best.instrument}.` : '',
    best.action,
    'Live trade is not allowed.',
  ]
    .filter(Boolean)
    .join(' ');
}

function describeFound(snap, paper) {
  const lesson = describeStrategy(snap?.strategy);
  if (lesson) {
    return `${lesson} Paper only. Live trade is not allowed.`;
  }
  const looking =
    'I am reading live Angel data: Nifty, NSE stocks, BSE, commodities, ATM options, F&O straddles, and your Angel book.';
  const best = snap?.best;
  const found =
    best && best.id !== 'stand-down'
      ? `What I found: ${best.title}. Paper-test ${best.instrument || 'this setup'}.`
      : 'What I found: still discovering. Paper-test, then confirm the sleeve that pays after brokerage.';
  const top = (snap?.market?.straddles || [])[0];
  let straddle = ' No straddle pick yet.';
  if (top) {
    const name = top.label || top.under;
    straddle =
      top.kind === 'short'
        ? ` Best straddle study: ${name} (quiet — do not sell live).`
        : ` Best straddle: ${name} — buy the ${top.strike ?? 'ATM'} call and put.`;
  }
  const idx = (snap?.market?.indices || [])[0];
  const market = idx ? ` Market: ${idx.label || idx.symbol} ${idx.changePct ?? '—'}%.` : '';
  const tests = paper && ((paper.positions || []).length || Number(paper.marginRs) > 0)
    ? ` Paper tests: margin ₹${rupee(paper.marginRs)} · profit ₹${rupee(paper.profitRs)}.`
    : '';
  return `${looking} ${found}${straddle}${market}${tests} Live trade is not allowed.`;
}

function describeStraddle(snap) {
  const list = snap?.market?.straddles || [];
  if (!list.length) {
    return 'I looked at F&O stocks for a straddle (buy a call and a put at the same strike). None have both quotes yet. Live trade is not allowed.';
  }
  const top = list[0];
  const name = top.label || top.under;
  const strike = top.strike ?? 'ATM';
  const ce = top.ce?.ltp ?? '—';
  const pe = top.pe?.ltp ?? '—';
  const moveBit =
    Number(top.movePct) > 0
      ? ` The stock moved ${top.movePct}% today, so buying both sides is the research pick.`
      : ' Buying both the call and the put is the research pick.';
  const lead =
    top.kind === 'short'
      ? `Best quiet name: ${name}. Call ₹${ce}, put ₹${pe}. This is study-only — do not sell a short straddle live.`
      : `Best stock for a straddle: ${name}. Buy the ${strike} call (₹${ce}) and the ${strike} put (₹${pe}).${moveBit}`;
  const others = list
    .slice(1, 6)
    .map((row) => row.label || row.under)
    .filter(Boolean);
  const rest = others.length ? ` Other names: ${others.join(', ')}.` : '';
  return `${lead}${rest} Paper-test only. Live trade is not allowed.`;
}

function describeStrangle(snap) {
  const list = snap?.market?.strangles || [];
  if (!list.length) {
    return 'I looked at F&O stocks for a strangle (buy an OTM call and an OTM put). None have both quotes yet. Live trade is not allowed.';
  }
  const top = list[0];
  const name = top.label || top.under;
  const lead =
    top.kind === 'short'
      ? `Best quiet strangle study: ${name}. This is study-only — do not sell live.`
      : `Best stock for a strangle: ${name}. Buy the ${top.ceStrike ?? 'OTM'} call (₹${top.ce?.ltp ?? '—'}) and the ${top.peStrike ?? 'OTM'} put (₹${top.pe?.ltp ?? '—'}).`;
  return `${lead} Rank after brokerage. Not a guaranteed live profit. Live trade is not allowed.`;
}

function describeLab(snap) {
  const lab = snap?.lab;
  if (snap?.strategy?.confirmed || snap?.strategy?.rule) {
    return `${lab?.marketMove?.text || ''} ${snap.strategy.rule} Live trade is not allowed.`.trim();
  }
  if (skipBothSidesInChop(lab)) {
    return `${lab?.marketMove?.text || ''} Strategy: ${DISCOVER_RULE} Not a guaranteed live profit. Live trade is not allowed.`.trim();
  }
  const ranked = lab?.ranked || [];
  const move = lab?.marketMove?.text || '';
  const count =
    Number(lab?.closedTrades) > 0
      ? ` Paper so far: ${lab.profitableTrades || 0} of ${lab.closedTrades} trades profitable after charges.`
      : '';
  if (!ranked.length) {
    return `${move} No ranked 1h straddle/strangle yet. Rank is after brokerage — a small gross win can still be a loss. Not a guaranteed live profit. Live trade is not allowed.`.trim();
  }
  const top = ranked.find((r) => r.long && !r.chargesEat) || ranked[0];
  const eat = ranked.filter((r) => r.chargesEat).length;
  return [
    move,
    `Best 1h paper idea after charges: ${top.title}. Expected net ₹${rupee(top.expectedNetRs)} (charges ₹${rupee(top.chargesRs)}).`,
    eat ? `${eat} ideas look green before brokerage but charges eat them.` : '',
    count,
    'Not a guaranteed live profit. Live trade is not allowed.',
  ]
    .filter(Boolean)
    .join(' ');
}

function describeBook(snap) {
  const s = snap?.summary || {};
  const open = snap?.open || [];
  const lines = [
    `Angel book: ${s.fillCount || 0} fills, ${s.openCount || 0} open, realized ₹${rupee(s.realizedRs)}, unrealised ₹${rupee(s.unrealisedRs)}, net ₹${rupee(s.netRs)}.`,
  ];
  for (const row of open.slice(0, 6)) {
    lines.push(`${row.name}: ${row.qty} @ ${rupee(row.avg)} · LTP ${rupee(row.ltp)} · P&L ₹${rupee(row.pnl)}.`);
  }
  if (!open.length) lines.push('No open Angel positions.');
  lines.push('Live trade is not allowed.');
  return lines.join(' ');
}

function describePaper(paper) {
  if (!paper) {
    return 'No paper book yet. Ask me to paper-buy a setup. Live trade is not allowed.';
  }
  const pos = paper.positions || [];
  const fills = paper.fills || [];
  const lines = [
    `Paper tests: cash ₹${rupee(paper.cashRs)} · margin used ₹${rupee(paper.marginRs)} · profit ₹${rupee(paper.profitRs)} · unrealised ₹${rupee(paper.unrealisedRs)} · realized ₹${rupee(paper.realizedRs)}.`,
  ];
  if (!pos.length) lines.push('No open paper tests.');
  for (const row of (paper.tests || pos).slice(0, 8)) {
    if (row.title) {
      lines.push(`${row.kind || 'test'} ${row.title}: margin ₹${rupee(row.marginRs)} · P&L ₹${rupee(row.pnlRs)}.`);
    } else {
      lines.push(`Paper ${row.symbol}: ${row.qty} @ ${rupee(row.avg)}.`);
    }
  }
  const last = fills[fills.length - 1];
  if (last) {
    lines.push(
      `Last paper fill: ${last.side} ${last.qty} ${last.symbol} @ ${rupee(last.px)}${last.realizedRs ? ` · realized ₹${rupee(last.realizedRs)}` : ''}.`,
    );
  }
  lines.push('Live trade is not allowed.');
  return lines.join(' ');
}

function describeSleeve(q, snap, paper) {
  const s = q.toLowerCase();
  const market = snap?.market || {};
  const pick = (rows, label) => {
    const list = rows || [];
    if (!list.length) return `${label}: no Angel quotes yet.`;
    return `${label}: ${list
      .slice(0, 6)
      .map((r) => `${r.label || r.symbol} ${r.changePct ?? '—'}% (${r.state || '—'})`)
      .join('; ')}.`;
  };
  if (/crude|gold|silver|copper|nat(?:ural)?\s*gas|commodit/.test(s)) {
    return `${pick(market.commodities, 'Commodities')} ${describeBest(snap?.best)}`;
  }
  if (/bank\s*nifty|banknifty/.test(s)) {
    const idx = (market.indices || []).find((i) => /bank/i.test(i.label || i.symbol));
    return `${idx ? `${idx.label} last ${idx.last} (${idx.changePct}%).` : 'Bank Nifty not in this scan.'} ${describeBest(snap?.best)}`;
  }
  if (/sensex|bse/.test(s)) {
    return `${pick(market.bseUp || market.bse, 'BSE / Sensex names')} ${describeBest(snap?.best)}`;
  }
  if (/nifty|nse/.test(s)) {
    return `${pick(market.nseUp || market.nse, 'NSE leaders')} ${describeBest(snap?.best)}`;
  }
  if (/strateg|confirm|what paid|which .+paid|discover|stand down|standing down|sit dump|hunt|what did you learn|instruct/.test(s)) {
    const lesson = describeStrategy(snap?.strategy);
    if (lesson) return lesson;
    if (snap?.strategy?.rule) return `Strategy: ${snap.strategy.rule}`;
    return `Strategy: ${DISCOVER_RULE}`;
  }
  if (/strangle|straddle|one hour|next hour|rank|charges|brokerage/.test(s)) {
    if (snap?.lab?.ranked?.length) return describeLab(snap);
    if (/strangle/.test(s)) return describeStrangle(snap);
    if (/straddle/.test(s)) return describeStraddle(snap);
  }
  if (/what did you find|what (are you|is (the |this )?bot) (looking|research)|in short|summary/.test(s)) {
    return describeFound(snap, paper || snap?.paper);
  }
  if (/\boptions?\b|\b(ce|pe)\b/.test(s)) {
    const opts = market.options || [];
    const bits = opts
      .slice(0, 4)
      .map((o) => `${o.under || o.id} ATM ${o.strike} CE ${o.ce?.ltp ?? '—'} / PE ${o.pe?.ltp ?? '—'}`);
    return `ATM options: ${bits.join('; ') || 'none yet'}. ${describeBest(snap?.best)}`;
  }
  return '';
}

function paperQty(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function parsePaperIntent(q, snap) {
  const s = String(q || '').trim();
  if (/\breset\s+paper\b/i.test(s)) {
    return { action: 'reset' };
  }
  if (/\bpaper\s+(results?|pnl|book|positions?)\b/i.test(s) || /\bhow did (the )?paper\b/i.test(s)) {
    return { action: 'results' };
  }
  const sell = /\bpaper\s+(sell|close|exit)\s+(.+)/i.exec(s);
  if (sell) {
    return { action: 'sell', query: String(sell[2] || '').trim() };
  }
  const buyBest = /\bpaper\s+(the\s+)?(best|setup|idea)\b/i.test(s);
  if (buyBest) {
    return { action: 'buy-best' };
  }
  const buy = /\bpaper\s+(buy|long)\s+(?:(\d+)\s*(lots?|qty|shares?)?\s+)?(.+)/i.exec(s);
  if (buy) {
    return {
      action: 'buy',
      qty: paperQty(buy[2]),
      lots: /lot/i.test(buy[3] || '') ? paperQty(buy[2]) : 1,
      query: String(buy[4] || '').trim(),
    };
  }
  return null;
}

function underFromQuery(query) {
  const s = String(query || '')
    .toUpperCase()
    .replace(/\s+/g, '');
  if (/BANKNIFTY|BANKNIF/.test(s)) return { under: 'BANKNIFTY', kind: 'option' };
  if (/SENSEX/.test(s)) return { under: 'SENSEX', kind: 'option' };
  if (/NIFTY/.test(s)) return { under: 'NIFTY', kind: 'option' };
  if (/CRUDE/.test(s)) return { under: 'CRUDEOILM', kind: 'option' };
  if (/GOLD/.test(s)) return { under: 'GOLDM', kind: 'option' };
  if (/SILVER/.test(s)) return { under: 'SILVERM', kind: 'option' };
  return { under: s.replace(/(CE|PE)$/, ''), kind: /CE|PE/.test(s) ? 'option' : 'stock', raw: s };
}

function rightFromQuery(query, fallback) {
  const s = String(query || '').toUpperCase();
  if (s.includes('PE')) return 'PE';
  if (s.includes('CE')) return 'CE';
  return fallback || '';
}

function fillFromBest(best, lots) {
  if (!best || best.id === 'stand-down') return null;
  const lotSize = Number(best.lotSize) || 1;
  const n = lots > 0 ? lots : 1;
  const px = Number(best.ltp);
  if (!(px > 0) && best.sleeve !== 'NSE' && best.sleeve !== 'BSE') return null;
  const isOpt = best.sleeve === 'Options' || best.sleeve === 'Commodity' || !!best.right;
  const symbol = String(best.symbol || best.instrument || best.under || '')
    .toUpperCase()
    .replace(/\s+/g, '');
  if (!symbol) return null;
  return {
    action: 'buy',
    symbol,
    name: best.instrument || best.title,
    kind: isOpt ? 'option' : 'stock',
    qty: isOpt ? n * lotSize : n,
    lots: isOpt ? n : undefined,
    lotSize: isOpt ? lotSize : 1,
    px: px > 0 ? px : null,
    right: best.right || undefined,
    strike: best.strike || undefined,
    expiry: best.expiry || undefined,
    under: best.under || undefined,
    token: best.token || undefined,
    exchange: best.exchange || undefined,
  };
}

async function resolvePaperBuy(intent, snap, opts) {
  if (intent.action === 'buy-best') {
    const fill = fillFromBest(snap?.best, intent.lots || 1);
    if (!fill) {
      return { paperIntent: null, note: 'No paper fill from the best setup — missing LTP or stand-down. Live trade is not allowed.' };
    }
    return { paperIntent: fill, note: '' };
  }
  const parsed = underFromQuery(intent.query);
  const right = rightFromQuery(intent.query, snap?.best?.right);
  if (parsed.kind === 'option' || right) {
    const under = parsed.under || 'NIFTY';
    const runChain = opts.optionChain;
    if (typeof runChain === 'function') {
      const chain = await runChain({
        store: opts.store,
        client: opts.client,
        accountId: opts.accountId,
        symbol: under,
        loadMaster: opts.loadMaster,
      });
      const atm = Number(chain?.atm);
      const row = (chain?.rows || []).find((r) => r.strike === atm) || (chain?.rows || [])[0];
      const side = right === 'PE' ? 'pe' : 'ce';
      const leg = row?.[side];
      const px = Number(leg?.ltp);
      const lotSize = Number(chain?.lotSize) || 1;
      const lots = intent.lots || intent.qty || 1;
      if (!leg || !(px > 0)) {
        return { paperIntent: null, note: `No Angel LTP for ${under} ATM ${right || 'CE'}. Live trade is not allowed.` };
      }
      return {
        paperIntent: {
          action: 'buy',
          symbol: leg.symbol,
          name: `${under} ${atm} ${right || 'CE'}`,
          kind: 'option',
          qty: lots * lotSize,
          lots,
          lotSize,
          px,
          right: right || 'CE',
          strike: atm,
          expiry: chain.expiry,
          under,
          token: leg.token,
          exchange: leg.exchange,
        },
        note: '',
      };
    }
  }
  const runSearch = opts.searchPaper;
  if (typeof runSearch === 'function') {
    const view = await runSearch({
      store: opts.store,
      client: opts.client,
      accountId: opts.accountId,
      kind: 'stock',
      q: parsed.under || intent.query,
      loadMaster: opts.loadMaster,
    });
    const hit = (view?.hits || []).find((h) => h.kind === 'stock' && h.ltp > 0) || (view?.hits || [])[0];
    const px = Number(hit?.ltp);
    if (!hit || !(px > 0)) {
      return { paperIntent: null, note: `No Angel last price for ${intent.query}. Live trade is not allowed.` };
    }
    return {
      paperIntent: {
        action: 'buy',
        symbol: hit.symbol,
        name: hit.name || hit.symbol,
        kind: 'stock',
        qty: intent.qty || 1,
        px,
        token: hit.token,
        exchange: hit.exchange,
      },
      note: '',
    };
  }
  return { paperIntent: null, note: 'Could not resolve a paper fill. Live trade is not allowed.' };
}

async function runAsk(opts = {}) {
  const q = String(opts.question || '').trim();
  const base = {
    liveTrading: false,
    paperOnly: true,
    refusedLive: false,
    paperIntent: null,
  };
  if (!q) {
    return { ...base, answer: 'Ask a market, book, or paper question. Live trade is not allowed.' };
  }
  if (wantsLiveTrade(q)) {
    return { ...base, refusedLive: true, answer: LIVE_REFUSE };
  }

  let snap = opts.snapshot && typeof opts.snapshot === 'object' ? opts.snapshot : null;
  if (!snap || (!snap.market && !snap.best && !snap.open)) {
    snap = await (opts.runResearch || runResearch)({
      store: opts.store,
      client: opts.client,
      accountId: opts.accountId,
      loadMaster: opts.loadMaster,
      scanMarket: opts.scanMarket,
    });
  }

  const intent = parsePaperIntent(q, snap);
  if (intent?.action === 'reset') {
    return {
      ...base,
      answer: 'Paper book will reset to ₹1,00,000. Live trade is not allowed.',
      paperIntent: { action: 'reset' },
    };
  }
  if (intent?.action === 'results') {
    return { ...base, answer: describePaper(opts.paper), paperIntent: { action: 'results' } };
  }
  if (intent?.action === 'sell') {
    return {
      ...base,
      answer: `Paper close requested for ${intent.query}. Live trade is not allowed.`,
      paperIntent: { action: 'sell', query: intent.query },
    };
  }
  if (intent?.action === 'buy' || intent?.action === 'buy-best') {
    try {
      const resolved = await resolvePaperBuy(intent, snap, opts);
      if (!resolved.paperIntent) {
        return { ...base, answer: resolved.note || LIVE_REFUSE };
      }
      return {
        ...base,
        answer: `Paper ${resolved.paperIntent.kind} buy ${resolved.paperIntent.qty} ${resolved.paperIntent.name || resolved.paperIntent.symbol} @ ${rupee(resolved.paperIntent.px)}. Live trade is not allowed.`,
        paperIntent: resolved.paperIntent,
      };
    } catch (err) {
      if (err.dead || err.code === 'AG8001') throw err;
      return { ...base, answer: err.message || 'Could not paper that fill. Live trade is not allowed.' };
    }
  }

  const sleeve = describeSleeve(q, snap, opts.paper);
  if (sleeve) {
    return { ...base, answer: withLiveBan(sleeve) };
  }
  if (/\b(paper|margin|profit)\b/i.test(q)) {
    return { ...base, answer: describePaper(opts.paper) };
  }
  if (/\b(my|book|position|pnl|tata|fill|trade)\b/i.test(q)) {
    return { ...base, answer: `${describeBook(snap)} ${describePaper(opts.paper)}` };
  }
  return { ...base, answer: describeFound(snap, opts.paper) };
}

module.exports = {
  runAsk,
  wantsLiveTrade,
  parsePaperIntent,
  describeBest,
  describeBook,
  describeFound,
  describeStraddle,
  describeStrangle,
  describeLab,
  describePaper,
  LIVE_REFUSE,
};
