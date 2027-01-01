'use strict';

const { universe } = require('../gap-scan/universe');
const { SENSEX, BANKNIFTY } = require('../heatmap/universe');
const { rowFromQuote, matchQuote, round2 } = require('../gap-scan/gap');
const {
  connectedAccount,
  fetchQuotes,
  loadMaster,
  defaultMasterFetcher,
  withTokens,
  writeMasterCache,
} = require('../gap-scan/scan');
const { parseExpiry, strikeOf } = require('./paper');
const { fetchOptionMaster, fnoSearchNames } = require('./scrip-search');

const COMMODITIES = [
  { id: 'CRUDEOILM', label: 'Crude Mini', names: ['CRUDEOILM'] },
  { id: 'GOLDM', label: 'Gold Mini', names: ['GOLDM'] },
  { id: 'SILVERM', label: 'Silver Mini', names: ['SILVERM'] },
  { id: 'NATURALGAS', label: 'Natural Gas', names: ['NATURALGAS'] },
  { id: 'COPPER', label: 'Copper', names: ['COPPER'] },
  { id: 'GOLD', label: 'Gold', names: ['GOLD'] },
  { id: 'SILVER', label: 'Silver', names: ['SILVER'] },
  { id: 'CRUDEOIL', label: 'Crude Oil', names: ['CRUDEOIL'] },
];

const OPTION_UNDERS = [
  { id: 'NIFTY', label: 'Nifty 50', names: ['NIFTY'] },
  { id: 'BANKNIFTY', label: 'Bank Nifty', names: ['BANKNIFTY'] },
  { id: 'SENSEX', label: 'Sensex', names: ['SENSEX'] },
  { id: 'CRUDEOILM', label: 'Crude Mini', names: ['CRUDEOILM'] },
];

function upper(v) {
  return String(v || '')
    .toUpperCase()
    .replace(/\s+/g, '');
}

function exchOf(row) {
  return String(row?.exch_seg || row?.exchange || '').toUpperCase();
}

function tokenOf(row) {
  return String(row?.token || row?.symboltoken || row?.symbolToken || '').trim();
}

function nameOf(row) {
  return String(row?.name || '')
    .toUpperCase()
    .trim();
}

function symbolOf(row) {
  return String(row?.symbol || row?.tradingsymbol || '')
    .toUpperCase()
    .trim();
}

function istDay(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
}

function clamp(n) {
  return Math.max(0, Math.min(99, round2(n)));
}

function emptyMarket(extra = {}) {
  return {
    connected: false,
    needTotp: false,
    message: null,
    asOf: null,
    indices: [],
    nse: [],
    bse: [],
    commodities: [],
    options: [],
    straddles: [],
    strangles: [],
    ...extra,
  };
}

function fromEq(master, symbol, exchange) {
  const want = upper(symbol);
  const rows = (master || []).filter((row) => exchOf(row) === exchange);
  return (
    rows.find((row) => {
      const t = String(row.instrumenttype || '').toUpperCase();
      if (t.includes('IDX') || t.includes('FUT') || t.includes('OPT')) return false;
      const s = symbolOf(row);
      const n = nameOf(row);
      return s === want || s === `${want}-EQ` || n === want;
    }) || null
  );
}

function frontMonthFut(master, names, today) {
  const want = names.map(upper);
  const hits = [];
  for (const row of master || []) {
    if (exchOf(row) !== 'MCX') continue;
    const t = String(row.instrumenttype || '').toUpperCase();
    if (!t.includes('FUT')) continue;
    const n = nameOf(row);
    const s = symbolOf(row);
    if (!want.some((w) => n === w || s.startsWith(w))) continue;
    const expiry = parseExpiry(row.expiry);
    if (expiry && expiry < today) continue;
    const tok = tokenOf(row);
    if (!tok) continue;
    hits.push({
      row,
      expiry: expiry || '9999-99-99',
      name: n,
      token: tok,
      symbol: s,
      exchange: 'MCX',
    });
  }
  hits.sort((a, b) => String(a.expiry).localeCompare(String(b.expiry)));
  return hits[0] || null;
}

function rightOfSymbol(symbol) {
  const s = upper(symbol);
  if (s.endsWith('CE')) return 'CE';
  if (s.endsWith('PE')) return 'PE';
  return '';
}

function isOptRow(row) {
  const t = String(row?.instrumenttype || '').toUpperCase();
  const exch = exchOf(row);
  if ((exch === 'NFO' || exch === 'BFO') && (t === 'OPTIDX' || t === 'OPTSTK')) return true;
  return exch === 'MCX' && t.includes('OPT');
}

function fnoNames(master) {
  const names = new Set();
  for (const row of master || []) {
    if (exchOf(row) !== 'NFO') continue;
    if (String(row.instrumenttype || '').toUpperCase() !== 'OPTSTK') continue;
    const n = nameOf(row);
    if (n) names.add(n);
  }
  return names;
}

function fnoUnder(fno, symbol) {
  const id = upper(symbol);
  if (fno.has(id)) return id;
  if (id === 'TATAMOTORS' && fno.has('TMPV')) return 'TMPV';
  return '';
}

function scoreStraddle({ ceLtp, peLtp, spot, movePct } = {}) {
  const ce = Number(ceLtp);
  const pe = Number(peLtp);
  const px = Number(spot);
  if (!(ce > 0) || !(pe > 0) || !(px > 0)) return null;
  const combined = round2(ce + pe);
  const costPct = round2((combined / px) * 100);
  const hi = Math.max(ce, pe);
  const lo = Math.min(ce, pe);
  const ratio = round2(lo / hi);
  if (!(ratio >= 0.45)) return null;
  const move = Math.abs(Number(movePct) || 0);
  const kind = move >= 1.2 || move >= costPct * 0.55 ? 'long' : 'short';
  let score = 42 + ratio * 28 + Math.min(move, 5) * 6;
  if (kind === 'long') score += Math.min(move, 4) * 5;
  else score += Math.min(costPct, 5) * 3 - move * 3;
  score -= Math.max(0, costPct - 3.5) * 4;
  return {
    combined,
    costPct,
    ratio,
    movePct: round2(move),
    kind,
    score: clamp(score),
  };
}

function optionGrid(master, under, today) {
  const name = upper(under);
  let nearest = '';
  for (const row of master || []) {
    if (!isOptRow(row) || nameOf(row) !== name || !tokenOf(row)) continue;
    const expiry = parseExpiry(row.expiry);
    if (!expiry || expiry < today) continue;
    if (!nearest || expiry < nearest) nearest = expiry;
  }
  if (!nearest) return null;
  const byStrike = new Map();
  let lotSize = 1;
  for (const row of master || []) {
    if (!isOptRow(row) || nameOf(row) !== name) continue;
    if (parseExpiry(row.expiry) !== nearest) continue;
    const strike = strikeOf(row);
    const right = rightOfSymbol(symbolOf(row));
    const tok = tokenOf(row);
    if (!(strike > 0) || !right || !tok) continue;
    lotSize = Number(row.lotsize || row.lotSize || lotSize) || lotSize;
    if (!byStrike.has(strike)) byStrike.set(strike, { strike, ce: null, pe: null });
    const cell = byStrike.get(strike);
    const leg = {
      symbol: symbolOf(row),
      name: `${name} ${strike} ${right}`,
      token: tok,
      exchange: exchOf(row),
      ltp: null,
      right,
    };
    if (right === 'CE') cell.ce = leg;
    else cell.pe = leg;
  }
  const strikes = [...byStrike.keys()].sort((a, b) => a - b);
  if (!strikes.length) return null;
  return { under: name, expiry: nearest, lotSize, byStrike, strikes };
}

function atmStrikeOf(strikes, spot) {
  const px = Number(spot);
  if (!(px > 0) || !strikes.length) return strikes[0] || null;
  return strikes.reduce((best, s) => (Math.abs(s - px) < Math.abs(best - px) ? s : best), strikes[0]);
}

function atmOptionLegs(master, under, spot, today) {
  const grid = optionGrid(master, under, today);
  if (!grid) return null;
  const atm = atmStrikeOf(grid.strikes, spot);
  const cell = grid.byStrike.get(atm);
  return { under: grid.under, expiry: grid.expiry, strike: atm, lotSize: grid.lotSize, ce: cell?.ce || null, pe: cell?.pe || null };
}

function strangleOptionLegs(master, under, spot, today, wings = 1) {
  const grid = optionGrid(master, under, today);
  if (!grid) return null;
  const atm = atmStrikeOf(grid.strikes, spot);
  const idx = grid.strikes.indexOf(atm);
  if (idx < 0) return null;
  const step = Math.max(1, Math.floor(Number(wings) || 1));
  const ceStrike = grid.strikes[Math.min(grid.strikes.length - 1, idx + step)];
  const peStrike = grid.strikes[Math.max(0, idx - step)];
  if (!(ceStrike > 0) || !(peStrike > 0) || ceStrike === peStrike) return null;
  const ce = grid.byStrike.get(ceStrike)?.ce || null;
  const pe = grid.byStrike.get(peStrike)?.pe || null;
  if (!ce || !pe) return null;
  return {
    under: grid.under,
    expiry: grid.expiry,
    strike: atm,
    ceStrike,
    peStrike,
    lotSize: grid.lotSize,
    ce,
    pe,
  };
}

function scoreStrangle({ ceLtp, peLtp, spot, movePct } = {}) {
  const ce = Number(ceLtp);
  const pe = Number(peLtp);
  const px = Number(spot);
  if (!(ce > 0) || !(pe > 0) || !(px > 0)) return null;
  const combined = round2(ce + pe);
  const costPct = round2((combined / px) * 100);
  const hi = Math.max(ce, pe);
  const lo = Math.min(ce, pe);
  const ratio = round2(lo / hi);
  if (!(ratio >= 0.35)) return null;
  const move = Math.abs(Number(movePct) || 0);
  const kind = move >= 1.6 || move >= costPct * 0.9 ? 'long' : 'short';
  let score = 38 + ratio * 22 + Math.min(move, 6) * 5;
  if (kind === 'long') score += Math.min(move, 5) * 6;
  else score += Math.min(costPct, 4) * 2 - move * 4;
  score -= Math.max(0, costPct - 2.4) * 5;
  return {
    combined,
    costPct,
    ratio,
    movePct: round2(move),
    kind,
    score: clamp(score),
  };
}

function compactRow(row, sleeve) {
  const last = row.last;
  const prev = row.prevClose;
  const changePct = last > 0 && prev > 0 ? round2(((last - prev) / prev) * 100) : row.gapPct;
  return {
    id: row.id,
    symbol: row.symbol,
    label: row.label || row.symbol,
    sleeve,
    exchange: row.exchange,
    token: row.token || '',
    last,
    open: row.open,
    prevClose: prev,
    gapPct: row.gapPct,
    changePct,
    vsOpenPct: row.vsOpenPct,
    state: row.state,
    side: row.side,
  };
}

function extraStocks() {
  const nifty = new Set(universe().filter((i) => i.kind === 'stock').map((i) => i.symbol));
  const extra = [];
  const seen = new Set(nifty);
  for (const row of [...SENSEX, ...BANKNIFTY]) {
    if (seen.has(row.symbol)) continue;
    seen.add(row.symbol);
    extra.push({
      id: row.symbol,
      label: row.symbol,
      kind: 'stock',
      exchange: 'NSE',
      symbol: row.symbol,
      aliases: [row.symbol, `${row.symbol}-EQ`],
      token: '',
      sleeve: SENSEX.some((s) => s.symbol === row.symbol) ? 'BSE' : 'NSE',
    });
  }
  return extra;
}

function attachEqTokens(master, list) {
  return list.map((inst) => {
    const nse = fromEq(master, inst.symbol, 'NSE');
    const bse = fromEq(master, inst.symbol, 'BSE');
    const hit = inst.exchange === 'BSE' ? bse || nse : nse || bse;
    return {
      ...inst,
      token: tokenOf(hit) || inst.token || '',
      exchange: hit ? exchOf(hit) : inst.exchange,
    };
  });
}

function topMoves(rows, n = 5) {
  const quoted = (rows || []).filter((r) => r.last > 0 && r.changePct != null);
  const up = [...quoted].sort((a, b) => (b.changePct || 0) - (a.changePct || 0)).slice(0, n);
  const down = [...quoted].sort((a, b) => (a.changePct || 0) - (b.changePct || 0)).slice(0, n);
  return { up, down };
}

function idea(fields) {
  return {
    liveTrading: false,
    paperOnly: true,
    right: '',
    instrument: '',
    ...fields,
  };
}

function standDown(ideas) {
  return idea({
    id: 'stand-down',
    title: 'Stand down',
    sleeve: 'Research',
    instrument: '—',
    score: 0,
    why: [
      'No sleeve confirmed yet. Discover, paper-test, then confirm the one that pays after brokerage.',
      'Live trade is not allowed. Do not sit dump.',
    ],
    action: 'Keep scanning. Paper-test a directional name. Confirm the sleeve that pays after brokerage. Do not sit dump.',
  });
}

function scoreMove(row, extras = 0) {
  const move = Math.abs(Number(row.changePct) || 0);
  const vsOpen = Math.abs(Number(row.vsOpenPct) || 0);
  let s = 38 + move * 10 + vsOpen * 8 + extras;
  if (row.state === 'extending') s += 16;
  if (row.state === 'fading') s -= 12;
  if (row.state === 'filled') s -= 18;
  return clamp(s);
}

function rankStrategies({ market, book } = {}) {
  const indices = market?.indices || [];
  const nse = market?.nse || [];
  const bse = market?.bse || [];
  const cmdty = market?.commodities || [];
  const options = market?.options || [];
  const quoted = nse.filter((r) => (r.last || 0) > 0);
  const up = quoted.filter((r) => (r.changePct || 0) > 0).length;
  const down = quoted.filter((r) => (r.changePct || 0) < 0).length;
  const breadthPct = up + down ? round2((up / (up + down)) * 100) : 50;
  const ideas = [];

  for (const idx of indices) {
    const opt = options.find((o) => o.under === idx.symbol || o.under === upper(idx.label) || o.id === idx.id);
    const right = (idx.changePct || 0) >= 0 ? 'CE' : 'PE';
    const leg = right === 'CE' ? opt?.ce : opt?.pe;
    let extra = 0;
    if (upper(idx.symbol).includes('NIFTY') && !upper(idx.symbol).includes('BANK')) {
      if (right === 'CE' && breadthPct >= 65) extra += 10;
      if (right === 'PE' && breadthPct <= 35) extra += 10;
    }
    const score = scoreMove(idx, extra);
    ideas.push(
      idea({
        id: `${idx.id || idx.symbol}-atm-${right}`,
        title: `${idx.label} ATM ${right} ${idx.state === 'extending' ? 'continuation' : idx.state === 'fading' ? 'fade watch' : 'day move'}`,
        sleeve: 'Options',
        instrument: leg?.name || `${idx.label} ATM ${right}`,
        symbol: leg?.symbol || '',
        right,
        score,
        under: idx.symbol,
        strike: opt?.strike || null,
        expiry: opt?.expiry || '',
        token: leg?.token || '',
        exchange: leg?.exchange || '',
        ltp: leg?.ltp || null,
        lotSize: opt?.lotSize || 1,
        why: [
          `${idx.label} last ${idx.last ?? '—'} vs prev ${idx.prevClose ?? '—'} (${idx.changePct ?? '—'}%). State: ${idx.state}.`,
          `Nifty 50 breadth ${up} up / ${down} down (${breadthPct}%).`,
          'Research only. Live trade is not allowed.',
        ],
        action: `Paper-test ATM ${right} on ${idx.label}. Do not send a live Angel order.`,
      }),
    );
  }

  for (const c of cmdty) {
    const opt = options.find((o) => o.under === c.symbol || o.id === c.id);
    const right = (c.changePct || 0) >= 0 ? 'CE' : 'PE';
    const leg = right === 'CE' ? opt?.ce : opt?.pe;
    ideas.push(
      idea({
        id: `${c.id || c.symbol}-cmdty-${right}`,
        title: `${c.label} ${right} ${c.state === 'extending' ? 'hold' : 'day move'}`,
        sleeve: 'Commodity',
        instrument: leg?.name || `${c.label} ${right}`,
        symbol: leg?.symbol || '',
        right,
        score: scoreMove(c, 4),
        under: c.symbol,
        strike: opt?.strike || null,
        expiry: opt?.expiry || '',
        token: leg?.token || '',
        exchange: leg?.exchange || 'MCX',
        ltp: leg?.ltp || c.last || null,
        lotSize: opt?.lotSize || 1,
        why: [
          `${c.label} last ${c.last ?? '—'} (${c.changePct ?? '—'}% vs prev). State: ${c.state}.`,
          'MCX research only. Live trade is not allowed.',
        ],
        action: `Paper-test ${c.label} ${right}. Do not send a live Angel order.`,
      }),
    );
  }

  const seenStock = new Set();
  const leaders = [...nse, ...bse]
    .filter((r) => (r.last || 0) > 0 && Math.abs(Number(r.changePct) || Number(r.gapPct) || 0) >= 0.3)
    .sort(
      (a, b) =>
        Math.abs(Number(b.vsOpenPct) || Number(b.changePct) || 0) -
        Math.abs(Number(a.vsOpenPct) || Number(a.changePct) || 0),
    )
    .slice(0, 80);
  for (const row of leaders) {
    if (seenStock.has(row.symbol)) continue;
    seenStock.add(row.symbol);
    const right = (row.changePct || 0) >= 0 ? 'CE' : 'PE';
    ideas.push(
      idea({
        id: `${row.symbol}-stock-${right}`,
        title: `${row.label} ${row.sleeve} stock`,
        sleeve: row.sleeve === 'BSE' ? 'BSE' : 'NSE',
        instrument: `${row.label} EQ`,
        symbol: row.symbol,
        right,
        score: scoreMove(row),
        under: row.symbol,
        token: row.token || '',
        exchange: row.exchange || (row.sleeve === 'BSE' ? 'BSE' : 'NSE'),
        ltp: row.last,
        why: [
          `${row.label} (${row.sleeve}) last ${row.last} · gap ${row.gapPct}% · vs open ${row.vsOpenPct}%.`,
          'Research only. Live trade is not allowed.',
        ],
        action: `Paper-test ${row.label} or its ${right}. Do not send a live Angel order.`,
      }),
    );
  }

  for (const s of market?.straddles || []) {
    const long = s.kind !== 'short';
    ideas.push(
      idea({
        id: `${s.under || s.id}-straddle`,
        title: `${s.label || s.under} ATM ${long ? 'long' : 'short'} straddle`,
        sleeve: 'Straddle',
        instrument: `${s.label || s.under} ${s.strike} CE+PE`,
        symbol: s.ce?.symbol || '',
        peSymbol: s.pe?.symbol || '',
        right: 'STRADDLE',
        score: Number(s.score) || 0,
        under: s.under || s.id,
        strike: s.strike || null,
        expiry: s.expiry || '',
        token: s.ce?.token || '',
        exchange: s.ce?.exchange || 'NFO',
        ltp: s.combined || null,
        lotSize: s.lotSize || 1,
        ce: s.ce || null,
        pe: s.pe || null,
        why: [
          `${s.label || s.under} spot ${s.spot ?? '—'} · ATM ${s.strike} CE ₹${s.ce?.ltp ?? '—'} PE ₹${s.pe?.ltp ?? '—'} (ratio ${s.ratio ?? '—'}).`,
          `Straddle cost ₹${s.combined ?? '—'} (${s.costPct ?? '—'}% of spot). Day move ${s.movePct ?? '—'}%.`,
          long
            ? 'Tape is moving enough that a long straddle (buy CE+PE) is the research pick.'
            : 'Tape is quiet vs premium — short-straddle study only, not a live sell.',
          'Research only. Live trade is not allowed.',
        ],
        action: long
          ? `Paper-test long straddle on ${s.label || s.under} ATM ${s.strike} (buy CE and PE). Do not send a live Angel order.`
          : `Study short straddle on ${s.label || s.under}. Do not sell live. Live trade is not allowed.`,
      }),
    );
  }

  for (const s of market?.strangles || []) {
    const long = s.kind !== 'short';
    ideas.push(
      idea({
        id: `${s.under || s.id}-strangle`,
        title: `${s.label || s.under} ${long ? 'long' : 'short'} strangle`,
        sleeve: 'Strangle',
        instrument: `${s.label || s.under} ${s.ceStrike || ''} CE + ${s.peStrike || ''} PE`,
        symbol: s.ce?.symbol || '',
        peSymbol: s.pe?.symbol || '',
        right: 'STRANGLE',
        score: Number(s.score) || 0,
        under: s.under || s.id,
        strike: s.strike || null,
        ceStrike: s.ceStrike || null,
        peStrike: s.peStrike || null,
        expiry: s.expiry || '',
        token: s.ce?.token || '',
        exchange: s.ce?.exchange || 'NFO',
        ltp: s.combined || null,
        lotSize: s.lotSize || 1,
        ce: s.ce || null,
        pe: s.pe || null,
        why: [
          `${s.label || s.under} spot ${s.spot ?? '—'} · OTM CE ${s.ceStrike} ₹${s.ce?.ltp ?? '—'} · OTM PE ${s.peStrike} ₹${s.pe?.ltp ?? '—'} (ratio ${s.ratio ?? '—'}).`,
          `Strangle cost ₹${s.combined ?? '—'} (${s.costPct ?? '—'}% of spot). Day move ${s.movePct ?? '—'}%.`,
          long
            ? 'A cheaper long strangle (buy OTM CE+PE) is the research pick if the next hour can cover premium plus charges.'
            : 'Move is small vs wings — short-strangle study only, not a live sell.',
          'Research only. Live trade is not allowed.',
        ],
        action: long
          ? `Paper-test long strangle on ${s.label || s.under} (buy OTM CE and PE). Do not send a live Angel order.`
          : `Study short strangle on ${s.label || s.under}. Do not sell live. Live trade is not allowed.`,
      }),
    );
  }

  const pePaying = (book?.open || []).filter((p) => p.right === 'PE' && p.pnl > 0);
  const ceRed = (book?.open || []).filter((p) => p.right === 'CE' && p.pnl < 0);
  if (pePaying.length && ceRed.length) {
    ideas.push(
      idea({
        id: 'book-do-not-add-ce',
        title: 'Do not add to the losing CE',
        sleeve: 'Your book',
        instrument: pePaying[0].name,
        right: 'PE',
        score: 55,
        why: [
          `Open PE is paying while open CE is red (net ₹${book.summary?.unrealisedRs ?? '—'}).`,
          'Research only. Live trade is not allowed — do not average the red CE live or on paper.',
        ],
        action: 'Study the paying PE. Do not add to the losing CE. Live trade is not allowed.',
      }),
    );
  }

  ideas.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
  const best = ideas[0] && ideas[0].score >= 48 ? ideas[0] : standDown(ideas);
  const canPaper = (i) => {
    if (i.right === 'STRADDLE' || i.right === 'STRANGLE') return !!(i.ce && i.pe && Number(i.ltp) > 0);
    return Number(i.ltp) > 0 && String(i.symbol || '').trim();
  };
  const listed = [...ideas.filter(canPaper), ...ideas.filter((i) => !canPaper(i))];
  return {
    ideas: listed.slice(0, 80),
    best,
    breadth: { up, down, pct: breadthPct },
  };
}

async function quoteAtmOptions(account, api, master, spots, today) {
  const packs = [];
  const legs = [];
  for (const under of OPTION_UNDERS) {
    const spotRow = spots.find((s) => upper(s.symbol) === under.id || upper(s.id) === under.id);
    const pack = atmOptionLegs(master, under.id, spotRow?.last, today);
    if (!pack) continue;
    packs.push({ ...pack, id: under.id, label: under.label });
    if (pack.ce) legs.push(pack.ce);
    if (pack.pe) legs.push(pack.pe);
  }
  if (account && legs.length && typeof api.getQuotes === 'function') {
    const quotes = await fetchQuotes(
      account,
      legs.map((l) => ({ token: l.token, exchange: l.exchange, symbol: l.symbol })),
      api,
    );
    for (const pack of packs) {
      for (const side of ['ce', 'pe']) {
        const leg = pack[side];
        if (!leg) continue;
        const quote = (quotes || []).find((q) => matchQuote(leg, q));
        const ltp = Number(quote?.ltp || quote?.last_traded_price || quote?.lastPrice);
        if (ltp > 0) leg.ltp = round2(ltp);
      }
    }
  }
  return packs;
}

async function quoteStockStraddles(account, api, master, stocks, today) {
  const fno = fnoNames(master);
  const packs = [];
  const legs = [];
  for (const row of stocks || []) {
    const id = fnoUnder(fno, row.symbol);
    if (!id || !(row.last > 0)) continue;
    const pack = atmOptionLegs(master, id, row.last, today);
    if (!pack?.ce || !pack?.pe) continue;
    const move = Math.max(
      Math.abs(Number(row.changePct) || 0),
      Math.abs(Number(row.gapPct) || 0),
      Math.abs(Number(row.vsOpenPct) || 0),
    );
    packs.push({
      ...pack,
      id,
      label: row.label || id,
      spot: row.last,
      movePct: round2(move),
      changePct: row.changePct,
      gapPct: row.gapPct,
      state: row.state,
    });
    legs.push(pack.ce, pack.pe);
  }
  if (account && legs.length && typeof api.getQuotes === 'function') {
    const quotes = await fetchQuotes(
      account,
      legs.map((l) => ({ token: l.token, exchange: l.exchange, symbol: l.symbol })),
      api,
    );
    for (const pack of packs) {
      for (const side of ['ce', 'pe']) {
        const leg = pack[side];
        if (!leg) continue;
        const quote = (quotes || []).find((q) => matchQuote(leg, q));
        const ltp = Number(quote?.ltp || quote?.last_traded_price || quote?.lastPrice);
        if (ltp > 0) leg.ltp = round2(ltp);
      }
    }
  }
  const out = [];
  for (const pack of packs) {
    const scored = scoreStraddle({
      ceLtp: pack.ce?.ltp,
      peLtp: pack.pe?.ltp,
      spot: pack.spot,
      movePct: pack.movePct,
    });
    if (!scored) continue;
    out.push({ ...pack, ...scored });
  }
  out.sort((a, b) => b.score - a.score || String(a.under).localeCompare(String(b.under)));
  return out.slice(0, 12);
}

async function quoteStockStrangles(account, api, master, stocks, today) {
  const fno = fnoNames(master);
  const packs = [];
  const legs = [];
  for (const row of stocks || []) {
    const id = fnoUnder(fno, row.symbol);
    if (!id || !(row.last > 0)) continue;
    const pack = strangleOptionLegs(master, id, row.last, today, 1);
    if (!pack?.ce || !pack?.pe) continue;
    const move = Math.max(
      Math.abs(Number(row.changePct) || 0),
      Math.abs(Number(row.gapPct) || 0),
      Math.abs(Number(row.vsOpenPct) || 0),
    );
    packs.push({
      ...pack,
      id,
      label: row.label || id,
      spot: row.last,
      movePct: round2(move),
      changePct: row.changePct,
      gapPct: row.gapPct,
      state: row.state,
    });
    legs.push(pack.ce, pack.pe);
  }
  if (account && legs.length && typeof api.getQuotes === 'function') {
    const quotes = await fetchQuotes(
      account,
      legs.map((l) => ({ token: l.token, exchange: l.exchange, symbol: l.symbol })),
      api,
    );
    for (const pack of packs) {
      for (const side of ['ce', 'pe']) {
        const leg = pack[side];
        if (!leg) continue;
        const quote = (quotes || []).find((q) => matchQuote(leg, q));
        const ltp = Number(quote?.ltp || quote?.last_traded_price || quote?.lastPrice);
        if (ltp > 0) leg.ltp = round2(ltp);
      }
    }
  }
  const out = [];
  for (const pack of packs) {
    const scored = scoreStrangle({
      ceLtp: pack.ce?.ltp,
      peLtp: pack.pe?.ltp,
      spot: pack.spot,
      movePct: pack.movePct,
    });
    if (!scored) continue;
    out.push({ ...pack, ...scored });
  }
  out.sort((a, b) => b.score - a.score || String(a.under).localeCompare(String(b.under)));
  return out.slice(0, 12);
}

async function scanMarket(opts = {}) {
  const api = opts.client;
  const state = opts.store?.load?.() || {};
  const account = opts.account || connectedAccount(state, opts.accountId);
  const today = istDay(opts.now);
  if (!account) {
    return emptyMarket({
      needTotp: true,
      message: 'Connect Angel One first. Research reads quotes only — live trade is not allowed.',
    });
  }
  let master = [];
  try {
    master = await loadMaster(opts.loadMaster || defaultMasterFetcher);
  } catch {
    master = [];
  }

  const base = withTokens(master, universe()).map((i) => ({
    ...i,
    sleeve: i.kind === 'index' ? 'Index' : 'NSE',
  }));
  const extra = attachEqTokens(master, extraStocks());
  const cmdtyInst = [];
  for (const c of COMMODITIES) {
    const hit = frontMonthFut(master, c.names, today);
    if (!hit) continue;
    cmdtyInst.push({
      id: c.id,
      label: c.label,
      kind: 'commodity',
      exchange: 'MCX',
      symbol: c.id,
      aliases: c.names,
      token: hit.token,
      sleeve: 'MCX',
      expiry: hit.expiry === '9999-99-99' ? '' : hit.expiry,
    });
  }
  const instruments = [...base, ...extra, ...cmdtyInst];
  let quotes = [];
  try {
    quotes = await fetchQuotes(account, instruments, api);
  } catch (err) {
    if (err.dead || err.code === 'AG8001') throw err;
    return emptyMarket({
      connected: true,
      message: err.message || 'Could not read Angel quotes.',
    });
  }

  const rows = instruments.map((inst) => {
    const quote = (quotes || []).find((q) => matchQuote(inst, q));
    const raw = rowFromQuote(inst, quote || {});
    return compactRow({ ...raw, id: inst.id, exchange: inst.exchange }, inst.sleeve);
  });

  const indices = rows.filter((r) => r.sleeve === 'Index');
  const nse = rows.filter((r) => r.sleeve === 'NSE');
  const bseMembers = new Set(SENSEX.map((s) => s.symbol));
  const bse = rows
    .filter((r) => r.sleeve === 'BSE' || bseMembers.has(r.symbol))
    .map((r) => ({ ...r, sleeve: 'BSE' }));
  const commodities = rows.filter((r) => r.sleeve === 'MCX');
  const spots = [...indices, ...commodities];
  if (!fnoNames(master).size && typeof api?.searchScrip === 'function') {
    try {
      const extra = await fetchOptionMaster(account, api, fnoSearchNames(nse));
      if (extra.length) {
        master = [...master, ...extra];
        writeMasterCache(master);
      }
    } catch (err) {
      if (err.dead || err.code === 'AG8001') throw err;
    }
  }
  let options = [];
  try {
    options = await quoteAtmOptions(account, api, master, spots, today);
  } catch (err) {
    if (err.dead || err.code === 'AG8001') throw err;
    options = [];
  }
  let straddles = [];
  try {
    straddles = await quoteStockStraddles(account, api, master, [...nse, ...bse], today);
  } catch (err) {
    if (err.dead || err.code === 'AG8001') throw err;
    straddles = [];
  }
  let strangles = [];
  try {
    strangles = await quoteStockStrangles(account, api, master, [...nse, ...bse], today);
  } catch (err) {
    if (err.dead || err.code === 'AG8001') throw err;
    strangles = [];
  }

  const nseMoves = topMoves(nse, 6);
  const bseMoves = topMoves(bse, 5);
  return {
    connected: true,
    needTotp: false,
    message: null,
    asOf: new Date().toISOString(),
    indices,
    nse,
    nseUp: nseMoves.up,
    nseDown: nseMoves.down,
    bse,
    bseUp: bseMoves.up,
    bseDown: bseMoves.down,
    commodities,
    options,
    straddles,
    strangles,
  };
}

module.exports = {
  scanMarket,
  rankStrategies,
  atmOptionLegs,
  strangleOptionLegs,
  frontMonthFut,
  scoreStraddle,
  scoreStrangle,
  fnoNames,
  emptyMarket,
  COMMODITIES,
};
