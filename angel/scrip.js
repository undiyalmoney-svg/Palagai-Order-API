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

function parseCrudeSymbol(sym) {
  const m = /^(CRUDEOILM)(\d{2})([A-Z]{3})(?:(\d+)(CE|PE)|\s*FUT)$/.exec(String(sym || '').toUpperCase());
  if (!m) return null;
  const yy = Number(m[2]);
  const mm = MONTHS[m[3]];
  if (!mm) return null;
  const year = yy >= 70 ? 1900 + yy : 2000 + yy;
  return {
    kind: m[5] ? 'option' : 'fut',
    right: m[5] || 'FUT',
    strike: m[4] ? Number(m[4]) : 0,
    expiryMonth: `${year}-${mm}`,
    expiry: `${year}-${mm}-16`,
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
  return !expiry || expiry > today;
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
