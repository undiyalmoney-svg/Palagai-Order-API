'use strict';

const {
  connectedAccount,
  fetchQuotes,
  loadMaster,
  defaultMasterFetcher,
} = require('../gap-scan/scan');

const MONTHS = {
  JAN: '01',
  FEB: '02',
  MAR: '03',
  APR: '04',
  MAY: '05',
  JUN: '06',
  JUL: '07',
  AUG: '08',
  SEP: '09',
  OCT: '10',
  NOV: '11',
  DEC: '12',
};

const INDEX_SPOT = {
  NIFTY: { exchange: 'NSE', token: '99926000' },
  BANKNIFTY: { exchange: 'NSE', token: '99926009' },
  SENSEX: { exchange: 'BSE', token: '1' },
};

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

function symbolOf(row) {
  return String(row?.symbol || row?.tradingsymbol || row?.tradingSymbol || '')
    .toUpperCase()
    .trim();
}

function nameOf(row) {
  return String(row?.name || '')
    .toUpperCase()
    .trim();
}

function istDay(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
}

function parseExpiry(raw) {
  const s = String(raw || '').trim().toUpperCase();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = /^(\d{1,2})([A-Z]{3})(\d{2,4})$/.exec(s.replace(/\s+/g, ''));
  if (!dmy || !MONTHS[dmy[2]]) return '';
  const yy = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
  return `${yy}-${MONTHS[dmy[2]]}-${dmy[1].padStart(2, '0')}`;
}

function strikeOf(row) {
  const n = Number(row?.strike);
  if (!(n > 0) || n < 0) return 0;
  return n >= 1000 ? n / 100 : n;
}

function rightOf(symbol) {
  const s = upper(symbol);
  if (s.endsWith('CE')) return 'CE';
  if (s.endsWith('PE')) return 'PE';
  return '';
}

function isEq(row) {
  const exch = exchOf(row);
  const sym = symbolOf(row);
  const t = String(row?.instrumenttype || '').toUpperCase();
  if (exch !== 'NSE') return false;
  if (t.includes('IDX') || t === 'AMXIDX') return false;
  return sym.endsWith('-EQ') || t === 'EQ' || t === '';
}

function isOpt(row) {
  const t = String(row?.instrumenttype || '').toUpperCase();
  const exch = exchOf(row);
  return (exch === 'NFO' || exch === 'BFO') && (t === 'OPTIDX' || t === 'OPTSTK');
}

function liveExpiry(expiry, today) {
  return !expiry || expiry >= today;
}

function cashSymbol(sym) {
  return upper(sym).replace(/-EQ$/, '');
}

function ltpOf(quote) {
  const n = Number(quote?.ltp || quote?.last_traded_price || quote?.lastPrice);
  return n > 0 ? n : null;
}

function matchQuote(hit, quote) {
  const tok = String(quote?.symbolToken || quote?.symboltoken || quote?.token || '');
  if (hit.token && tok && hit.token === tok) return true;
  const sym = upper(quote?.tradingSymbol || quote?.tradingsymbol || quote?.symbol);
  return !!hit.symbol && !!sym && (sym === upper(hit.symbol) || sym === `${upper(hit.symbol)}-EQ`);
}

function scoreHit(query, symbol, name) {
  const t = upper(query);
  const s = upper(symbol);
  const n = upper(name);
  if (s === t || n === t || s === `${t}-EQ`) return 0;
  if (s.startsWith(t) || n.startsWith(t)) return 1;
  if (s.includes(t) || n.includes(t)) return 2;
  return 9;
}

function stockHit(row) {
  const symbol = cashSymbol(symbolOf(row));
  return {
    kind: 'stock',
    symbol,
    name: nameOf(row) || symbol,
    exchange: exchOf(row) || 'NSE',
    token: tokenOf(row),
    ltp: null,
    lotSize: Number(row.lotsize || row.lotSize) || 1,
  };
}

function optionHit(row, today) {
  const symbol = symbolOf(row);
  const expiry = parseExpiry(row.expiry);
  if (!liveExpiry(expiry, today)) return null;
  const right = rightOf(symbol);
  if (!right) return null;
  const under = nameOf(row) || cashSymbol(symbol);
  return {
    kind: 'option',
    symbol,
    name: `${under} ${strikeOf(row)} ${right}`,
    exchange: exchOf(row),
    token: tokenOf(row),
    ltp: null,
    right,
    strike: strikeOf(row),
    expiry,
    lotSize: Number(row.lotsize || row.lotSize) || 1,
    under,
  };
}

function underHit(name, sample) {
  return {
    kind: 'under',
    symbol: name,
    name,
    exchange: exchOf(sample) || (name === 'SENSEX' ? 'BSE' : 'NFO'),
    token: '',
    ltp: null,
    lotSize: Number(sample?.lotsize || sample?.lotSize) || 1,
    under: name,
  };
}

function parseOptionQuery(q) {
  const s = upper(q);
  const m = /^([A-Z&-]+?)(?:(\d{1,2}[A-Z]{3}\d{2}))?(\d{3,6})(CE|PE)$/.exec(s);
  if (!m) return { compact: s, under: s.replace(/(CE|PE)$/, ''), right: rightOf(s), strike: 0 };
  return { compact: s, under: m[1], expiryHint: m[2] || '', strike: Number(m[3]) || 0, right: m[4] };
}

function contractMatches(row, query) {
  const sym = symbolOf(row);
  const name = nameOf(row);
  if (sym === query.compact || sym.includes(query.compact)) return true;
  if (query.right && rightOf(sym) !== query.right) return false;
  if (query.under && name !== query.under && !name.startsWith(query.under) && !query.under.startsWith(name)) {
    return false;
  }
  if (query.strike && strikeOf(row) !== query.strike) return false;
  return !!(query.right || query.strike);
}

function searchMaster(master, q, kind, today) {
  const t = String(q || '').trim();
  if (t.length < 2) return [];
  const rows = Array.isArray(master) ? master : [];
  if (kind === 'option') {
    const query = parseOptionQuery(t);
    const wantsContract = /(?:CE|PE|\d)/.test(query.compact);
    const unders = new Map();
    const contracts = [];
    for (const row of rows) {
      if (!isOpt(row) || !tokenOf(row)) continue;
      const name = nameOf(row);
      const n = upper(name);
      const tq = query.under || query.compact;
      if (n && (n === tq || n.startsWith(tq) || (tq.startsWith(n) && n.length >= 4))) {
        if (!unders.has(name)) unders.set(name, row);
      }
      if (wantsContract && contractMatches(row, query)) {
        const hit = optionHit(row, today);
        if (hit) contracts.push(hit);
      }
    }
    const underHits = [...unders.entries()]
      .sort((a, b) => scoreHit(t, a[0], a[0]) - scoreHit(t, b[0], b[0]) || a[0].localeCompare(b[0]))
      .slice(0, 8)
      .map(([name, row]) => underHit(name, row));
    contracts.sort(
      (a, b) =>
        scoreHit(t, a.symbol, a.name) - scoreHit(t, b.symbol, b.name) ||
        String(a.expiry).localeCompare(String(b.expiry)) ||
        a.strike - b.strike,
    );
    return [...underHits, ...contracts.slice(0, 12)].slice(0, 16);
  }
  return rows
    .filter((row) => isEq(row) && tokenOf(row))
    .filter((row) => {
      const symbol = cashSymbol(symbolOf(row));
      const name = nameOf(row);
      return symbol.includes(upper(t)) || name.includes(upper(t));
    })
    .sort(
      (a, b) =>
        scoreHit(t, cashSymbol(symbolOf(a)), nameOf(a)) -
          scoreHit(t, cashSymbol(symbolOf(b)), nameOf(b)) ||
        cashSymbol(symbolOf(a)).localeCompare(cashSymbol(symbolOf(b))),
    )
    .slice(0, 12)
    .map(stockHit);
}

function enrichFromMaster(master, scrip, kind, today) {
  const tok = scrip.token;
  const sym = scrip.symbol;
  const row =
    (tok && master.find((r) => tokenOf(r) === tok)) ||
    master.find((r) => symbolOf(r) === sym);
  if (kind === 'stock') {
    if (row && isEq(row)) return stockHit(row);
    if (!sym.endsWith('-EQ') && !/^[A-Z0-9&-]+$/.test(cashSymbol(sym))) return null;
    return {
      kind: 'stock',
      symbol: cashSymbol(sym),
      name: cashSymbol(sym),
      exchange: scrip.exchange || 'NSE',
      token: tok,
      ltp: null,
      lotSize: 1,
    };
  }
  if (row && isOpt(row)) return optionHit(row, today);
  const right = rightOf(sym);
  if (!right) return null;
  return {
    kind: 'option',
    symbol: sym,
    name: sym,
    exchange: scrip.exchange || 'NFO',
    token: tok,
    ltp: null,
    right,
    strike: 0,
    expiry: '',
    lotSize: 1,
    under: '',
  };
}

function mergeScripHits(hits, scrips, master, kind, today) {
  const seen = new Set(hits.map((h) => h.token || h.symbol));
  const extra = [];
  for (const scrip of scrips || []) {
    if (!scrip.token || !scrip.symbol) continue;
    const key = scrip.token || scrip.symbol;
    if (seen.has(key)) continue;
    const hit = enrichFromMaster(master, scrip, kind, today);
    if (!hit) continue;
    seen.add(key);
    extra.push(hit);
  }
  return [...hits, ...extra].slice(0, 16);
}

async function searchScrips(account, api, q, kind) {
  if (typeof api.searchScrip !== 'function') return [];
  const exchanges = kind === 'stock' ? ['NSE'] : ['NFO', 'BFO'];
  const out = [];
  for (const exchange of exchanges) {
    const rows = await api.searchScrip(account, exchange, q);
    for (const row of rows || []) {
      out.push({
        exchange: String(row.exchange || exchange).toUpperCase(),
        symbol: symbolOf(row),
        token: tokenOf(row),
      });
    }
  }
  return out;
}

async function attachLtps(account, api, hits) {
  const withTok = hits.filter((h) => h.token);
  if (!withTok.length || typeof api.getQuotes !== 'function') return hits;
  const quotes = await fetchQuotes(
    account,
    withTok.map((h) => ({ token: h.token, exchange: h.exchange })),
    api,
  );
  for (const hit of hits) {
    const quote = (quotes || []).find((q) => matchQuote(hit, q));
    if (quote) hit.ltp = ltpOf(quote);
  }
  return hits;
}

function optionBook(master, under, today) {
  const name = upper(under);
  const byExpiry = new Map();
  let lotSize = 1;
  for (const row of master || []) {
    if (!isOpt(row) || nameOf(row) !== name || !tokenOf(row)) continue;
    const hit = optionHit(row, today);
    if (!hit || !hit.expiry || !hit.strike) continue;
    lotSize = hit.lotSize || lotSize;
    if (!byExpiry.has(hit.expiry)) byExpiry.set(hit.expiry, new Map());
    const strikes = byExpiry.get(hit.expiry);
    if (!strikes.has(hit.strike)) strikes.set(hit.strike, { strike: hit.strike, ce: null, pe: null });
    const cell = strikes.get(hit.strike);
    const leg = {
      symbol: hit.symbol,
      token: hit.token,
      exchange: hit.exchange,
      ltp: null,
    };
    if (hit.right === 'CE') cell.ce = leg;
    else cell.pe = leg;
  }
  return { byExpiry, lotSize };
}

function nearestExpiry(expiries, today) {
  const live = expiries.filter((d) => d >= today).sort();
  return live[0] || expiries.sort()[0] || '';
}

const PERIOD_META = [
  { id: 'thisWeek', label: 'This week' },
  { id: 'nextWeek', label: 'Next week' },
  { id: 'thisMonth', label: 'This month' },
  { id: 'nextMonth', label: 'Next month' },
];

function addDaysIso(iso, n) {
  const t = Date.parse(`${iso}T12:00:00Z`) + n * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

function weekEnd(iso) {
  const dow = new Date(`${iso}T12:00:00Z`).getUTCDay();
  return addDaysIso(iso, (7 - dow) % 7);
}

function bucketOf(expiry, today) {
  if (!expiry || expiry < today) return '';
  const thisEnd = weekEnd(today);
  const nextEnd = addDaysIso(thisEnd, 7);
  const ym = today.slice(0, 7);
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const nextYm = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  if (expiry <= thisEnd) return 'thisWeek';
  if (expiry <= nextEnd) return 'nextWeek';
  if (expiry.startsWith(ym)) return 'thisMonth';
  if (expiry.startsWith(nextYm)) return 'nextMonth';
  return '';
}

function periodPack(expiries, today) {
  const bags = { thisWeek: [], nextWeek: [], thisMonth: [], nextMonth: [] };
  for (const day of [...expiries].filter((d) => d >= today).sort()) {
    const id = bucketOf(day, today);
    if (id) bags[id].push(day);
  }
  return PERIOD_META.map((p) => ({ id: p.id, label: p.label, expiries: bags[p.id] })).filter(
    (p) => p.expiries.length,
  );
}

function allStrikes(strikes) {
  return [...strikes].filter((s) => s > 0).sort((a, b) => a - b);
}

function quoteStrikes(strikes, spot) {
  const sorted = allStrikes(strikes);
  if (sorted.length <= 80) return sorted;
  return atmWindow(sorted, spot, 40);
}

function atmOf(strikes, spot) {
  const sorted = allStrikes(strikes);
  if (!sorted.length) return null;
  const px = Number(spot);
  if (!(px > 0)) return sorted[Math.floor(sorted.length / 2)];
  return sorted.reduce((best, s) => (Math.abs(s - px) < Math.abs(best - px) ? s : best), sorted[0]);
}

function atmWindow(strikes, spot, n = 12) {
  const sorted = [...strikes].filter((s) => s > 0).sort((a, b) => a - b);
  if (!sorted.length) return [];
  const px = Number(spot);
  if (!(px > 0)) {
    const mid = Math.floor(sorted.length / 2);
    return sorted.slice(Math.max(0, mid - n), mid + n + 1);
  }
  const keep = new Set(
    sorted
      .map((s) => ({ s, d: Math.abs(s - px) }))
      .sort((a, b) => a.d - b.d || a.s - b.s)
      .slice(0, n * 2 + 1)
      .map((x) => x.s),
  );
  return sorted.filter((s) => keep.has(s));
}

function spotInst(master, under) {
  const name = upper(under);
  if (INDEX_SPOT[name]) return { ...INDEX_SPOT[name], symbol: name };
  const eq =
    (master || []).find((row) => isEq(row) && cashSymbol(symbolOf(row)) === name) ||
    (master || []).find((row) => isEq(row) && nameOf(row) === name);
  if (!eq) return null;
  return { exchange: exchOf(eq) || 'NSE', token: tokenOf(eq), symbol: name };
}

function collectLegs(rows) {
  const out = [];
  for (const row of rows) {
    if (row.ce?.token) out.push({ token: row.ce.token, exchange: row.ce.exchange, symbol: row.ce.symbol });
    if (row.pe?.token) out.push({ token: row.pe.token, exchange: row.pe.exchange, symbol: row.pe.symbol });
  }
  return out;
}

async function searchPaper(opts = {}) {
  const q = String(opts.q || '').trim();
  const kind = opts.kind === 'option' ? 'option' : 'stock';
  const today = istDay(opts.now);
  const state = opts.store.load();
  const account = connectedAccount(state, opts.accountId);
  const master = await loadMaster(opts.loadMaster || defaultMasterFetcher);
  let hits = searchMaster(master, q, kind, today);
  if (account && q.length >= 2 && hits.length < 1) {
    try {
      const scrips = await searchScrips(account, opts.client, q, kind);
      hits = mergeScripHits(hits, scrips, master, kind, today);
    } catch (err) {
      if (err.dead || err.code === 'AG8001') {
        return {
          connected: false,
          needTotp: true,
          message: err.message || 'Angel One session expired. Enter TOTP.',
          hits,
        };
      }
    }
  }
  if (account && hits.length) {
    try {
      await attachLtps(account, opts.client, hits);
    } catch (err) {
      if (err.dead || err.code === 'AG8001') {
        return {
          connected: false,
          needTotp: true,
          message: err.message || 'Angel One session expired. Enter TOTP.',
          hits,
        };
      }
    }
  }
  return {
    connected: !!account,
    needTotp: !account,
    message: account ? null : 'Connect Angel One first.',
    hits,
  };
}

async function optionChain(opts = {}) {
  const under = upper(opts.symbol || 'NIFTY');
  const today = istDay(opts.now);
  const state = opts.store.load();
  const account = connectedAccount(state, opts.accountId);
  const master = await loadMaster(opts.loadMaster || defaultMasterFetcher);
  const book = optionBook(master, under, today);
  const expiries = [...book.byExpiry.keys()].sort();
  const expiry =
    opts.expiry && book.byExpiry.has(opts.expiry) ? opts.expiry : nearestExpiry(expiries, today);
  const strikes = expiry ? book.byExpiry.get(expiry) : new Map();
  let spot = null;
  const inst = spotInst(master, under);
  if (account && inst?.token) {
    try {
      const quotes = await fetchQuotes(account, [inst], opts.client);
      spot = ltpOf((quotes || []).find((q) => matchQuote(inst, q)) || quotes?.[0]);
    } catch (err) {
      if (err.dead || err.code === 'AG8001') {
        return {
          connected: false,
          needTotp: true,
          message: err.message || 'Angel One session expired. Enter TOTP.',
          symbol: under,
          expiry: expiry || '',
          expiries,
          periods: periodPack(expiries, today),
          spot: null,
          lotSize: book.lotSize,
          atm: null,
          rows: [],
        };
      }
    }
  }
  const listed = allStrikes([...strikes.keys()]);
  const rows = listed.map((strike) => {
    const cell = strikes.get(strike) || { strike, ce: null, pe: null };
    return { strike, ce: cell.ce, pe: cell.pe };
  });
  const quoted = new Set(quoteStrikes(listed, spot));
  const quoteRows = rows.filter((row) => quoted.has(row.strike));
  const periods = periodPack(expiries, today);
  const atm = atmOf(listed, spot);
  if (account && quoteRows.length) {
    try {
      const quotes = await fetchQuotes(account, collectLegs(quoteRows), opts.client);
      for (const row of quoteRows) {
        for (const side of ['ce', 'pe']) {
          const leg = row[side];
          if (!leg) continue;
          const quote = (quotes || []).find((q) => matchQuote(leg, q));
          if (quote) leg.ltp = ltpOf(quote);
        }
      }
    } catch (err) {
      if (err.dead || err.code === 'AG8001') {
        return {
          connected: false,
          needTotp: true,
          message: err.message || 'Angel One session expired. Enter TOTP.',
          symbol: under,
          expiry,
          expiries,
          periods,
          spot,
          lotSize: book.lotSize,
          atm,
          rows,
        };
      }
    }
  }
  return {
    connected: !!account,
    needTotp: !account,
    message: account ? null : 'Connect Angel One first.',
    paperPremium: false,
    symbol: under,
    expiry: expiry || '',
    expiries,
    periods,
    spot,
    lotSize: book.lotSize,
    atm,
    rows,
    warning: account ? null : 'Connect Angel One to load CE/PE last prices.',
  };
}

async function quoteLegs(opts = {}) {
  const state = opts.store.load();
  const account = connectedAccount(state, opts.accountId);
  const legs = (opts.legs || []).filter((l) => l?.token && l?.exchange);
  if (!account) {
    return { connected: false, needTotp: true, message: 'Connect Angel One first.', quotes: [] };
  }
  if (!legs.length) return { connected: true, needTotp: false, message: null, quotes: [] };
  try {
    const fetched = await fetchQuotes(account, legs, opts.client);
    const quotes = legs.map((leg) => {
      const quote = (fetched || []).find((q) => matchQuote(leg, q));
      return { symbol: String(leg.symbol || '').toUpperCase(), ltp: quote ? ltpOf(quote) : null };
    });
    return { connected: true, needTotp: false, message: null, quotes };
  } catch (err) {
    if (err.dead || err.code === 'AG8001') {
      return {
        connected: false,
        needTotp: true,
        message: err.message || 'Angel One session expired. Enter TOTP.',
        quotes: [],
      };
    }
    throw err;
  }
}

module.exports = {
  searchPaper,
  optionChain,
  quoteLegs,
  searchMaster,
  parseExpiry,
  strikeOf,
  atmWindow,
  bucketOf,
  periodPack,
  INDEX_SPOT,
};
