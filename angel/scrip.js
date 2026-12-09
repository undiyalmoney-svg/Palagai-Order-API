'use strict';

const { sessionDate } = require('../research/time');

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

function tokenOf(row) {
  return String(row?.symboltoken || row?.symbolToken || row?.token || '').trim();
}

function symbolOf(row) {
  return String(row?.tradingsymbol || row?.tradingSymbol || row?.symbol || '').trim().toUpperCase();
}

function compact(sym) {
  return String(sym || '').toUpperCase().replace(/\s+/g, '');
}

function yyyyMmDd(year, mm, dd) {
  return `${year}-${mm}-${String(dd).padStart(2, '0')}`;
}

/** Angel: CRUDEOILM18DEC26FUT / CRUDEOILM16DEC2610000CE. Legacy tests: CRUDEOILM26DEC FUT. */
function parseCrudeSymbol(sym) {
  const s = compact(sym);
  const angel = /^(CRUDEOILM)(\d{1,2})([A-Z]{3})(\d{2})(?:(\d+)(CE|PE)|FUT)$/.exec(s);
  if (angel && MONTHS[angel[3]] && Number(angel[4]) >= 20 && Number(angel[4]) <= 40) {
    const yy = Number(angel[4]);
    const year = yy >= 70 ? 1900 + yy : 2000 + yy;
    const mm = MONTHS[angel[3]];
    const dd = Math.min(31, Math.max(1, Number(angel[2])));
    return {
      kind: angel[6] ? 'option' : 'fut',
      right: angel[6] || 'FUT',
      strike: angel[5] ? Number(angel[5]) : 0,
      expiryMonth: `${year}-${mm}`,
      expiry: yyyyMmDd(year, mm, dd),
    };
  }
  const legacy = /^(CRUDEOILM)(\d{2})([A-Z]{3})(?:(\d+)(CE|PE)|FUT)$/.exec(s);
  if (!legacy) return null;
  const yy = Number(legacy[2]);
  const mm = MONTHS[legacy[3]];
  if (!mm) return null;
  const year = yy >= 70 ? 1900 + yy : 2000 + yy;
  return {
    kind: legacy[5] ? 'option' : 'fut',
    right: legacy[5] || 'FUT',
    strike: legacy[4] ? Number(legacy[4]) : 0,
    expiryMonth: `${year}-${mm}`,
    expiry: yyyyMmDd(year, mm, 16),
  };
}

function expiryOf(row, parsed) {
  const raw = row?.expiry || row?.expirydate || row?.expiryDate || '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(raw));
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return parsed?.expiry || '';
}

function normalize(row) {
  const tradingSymbol = symbolOf(row);
  const parsed = parseCrudeSymbol(tradingSymbol);
  if (!parsed || !tokenOf(row)) return null;
  return {
    tradingSymbol,
    symboltoken: tokenOf(row),
    exchange: String(row.exchange || 'MCX').toUpperCase(),
    kind: parsed.kind,
    right: parsed.right,
    strike: parsed.strike,
    expiry: expiryOf(row, parsed),
  };
}

function liveExpiry(expiry, today) {
  return !expiry || expiry >= today;
}

function pickCrudeFut(rows, asOf = new Date()) {
  const today = sessionDate(asOf);
  const futs = (rows || [])
    .map(normalize)
    .filter((r) => r && r.kind === 'fut' && liveExpiry(r.expiry, today))
    .sort((a, b) => String(a.expiry).localeCompare(String(b.expiry)));
  return futs[0] || null;
}

function pickCheapOption(rows, side, spot, asOf = new Date()) {
  const today = sessionDate(asOf);
  const right = side === 'S' || side === -1 ? 'PE' : 'CE';
  const px = Number(spot);
  if (!(px > 0)) return null;
  const want = Math.round((right === 'CE' ? px + 100 : px - 100) / 50) * 50;
  const opts = (rows || [])
    .map(normalize)
    .filter((r) => r && r.kind === 'option' && r.right === right && liveExpiry(r.expiry, today) && r.strike > 0)
    .sort((a, b) => {
      const exp = String(a.expiry).localeCompare(String(b.expiry));
      if (exp) return exp;
      return Math.abs(a.strike - want) - Math.abs(b.strike - want);
    });
  return opts[0] || null;
}

module.exports = { parseCrudeSymbol, normalize, pickCrudeFut, pickCheapOption, tokenOf, symbolOf };
