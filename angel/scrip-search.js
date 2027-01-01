/**
 * Build a mini Angel scrip master from searchScrip when the public JSON is 403.
 * Paper / research only. Never places orders.
 */
'use strict';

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

const IDX = new Set(['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'SENSEX', 'NIFTYNXT50']);
const LOT = {
  NIFTY: 65,
  BANKNIFTY: 30,
  SENSEX: 20,
  FINNIFTY: 65,
  MIDCPNIFTY: 120,
  CRUDEOILM: 100,
};

const OPT_RE =
  /^([A-Z0-9&-]+?)(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(\d{2})(\d+)(CE|PE)$/;

function parseOptSymbol(symbol) {
  const s = String(symbol || '')
    .toUpperCase()
    .replace(/\s+/g, '');
  const m = OPT_RE.exec(s);
  if (!m) return null;
  const strike = Number(m[5]);
  if (!(strike > 0)) return null;
  return {
    name: m[1],
    expiryRaw: `${m[2]}${m[3]}20${m[4]}`,
    expiry: `20${m[4]}-${MONTHS[m[3]]}-${m[2]}`,
    strike,
    right: m[6],
  };
}

function rowFromSearch(hit) {
  const symbol = String(hit?.tradingsymbol || hit?.symbol || '')
    .toUpperCase()
    .trim();
  const parsed = parseOptSymbol(symbol);
  const token = String(hit?.symboltoken || hit?.token || '').trim();
  if (!parsed || !token) return null;
  const exchange = String(hit?.exchange || 'NFO').toUpperCase();
  const idx = IDX.has(parsed.name);
  return {
    token,
    symbol,
    name: parsed.name,
    expiry: parsed.expiryRaw,
    strike: String(parsed.strike * 100),
    lotsize: String(LOT[parsed.name] || 1),
    instrumenttype: idx ? 'OPTIDX' : exchange === 'MCX' ? 'OPTFUT' : 'OPTSTK',
    exch_seg: exchange,
  };
}

function exchangesFor(name) {
  if (name === 'SENSEX') return ['BFO', 'NFO'];
  if (name === 'CRUDEOILM' || name === 'GOLDM' || name === 'SILVERM') return ['MCX'];
  return ['NFO'];
}

async function fetchOptionMaster(account, api, names) {
  if (!account || typeof api?.searchScrip !== 'function') return [];
  const out = [];
  const seen = new Set();
  for (const raw of names || []) {
    const name = String(raw || '')
      .toUpperCase()
      .replace(/\s+/g, '');
    if (!name) continue;
    for (const exchange of exchangesFor(name)) {
      try {
        const rows = await api.searchScrip(account, exchange, name);
        for (const hit of rows || []) {
          const row = rowFromSearch({ ...hit, exchange: hit.exchange || exchange });
          if (!row) continue;
          const key = `${row.exch_seg}:${row.token}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push(row);
        }
      } catch {
        // One name failing must not stop the rest. Quotes still rank cash.
      }
    }
  }
  return out;
}

function fnoSearchNames(nse) {
  const movers = [...(nse || [])]
    .filter((r) => Number(r.last) > 0)
    .sort((a, b) => Math.abs(Number(b.changePct) || 0) - Math.abs(Number(a.changePct) || 0))
    .slice(0, 8)
    .map((r) => String(r.symbol || r.id || '').toUpperCase())
    .filter(Boolean);
  return [...new Set(['NIFTY', 'BANKNIFTY', 'SENSEX', 'CRUDEOILM', ...movers])];
}

module.exports = {
  parseOptSymbol,
  rowFromSearch,
  fetchOptionMaster,
  fnoSearchNames,
};
