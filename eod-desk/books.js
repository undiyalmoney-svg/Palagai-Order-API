'use strict';

/** Assumed books for the EOD dual-capital finder. Live orders are never placed. */
const CAPITALS = [10_000, 20_000];

const STOCK_LEADERS = [
  { symbol: 'RELIANCE.NS', name: 'RELIANCE' },
  { symbol: 'HDFCBANK.NS', name: 'HDFCBANK' },
  { symbol: 'ICICIBANK.NS', name: 'ICICIBANK' },
  { symbol: 'INFY.NS', name: 'INFY' },
  { symbol: 'TCS.NS', name: 'TCS' },
  { symbol: 'SBIN.NS', name: 'SBIN' },
  { symbol: 'ITC.NS', name: 'ITC' },
  { symbol: 'BHARTIARTL.NS', name: 'BHARTIARTL' },
  { symbol: 'LT.NS', name: 'LT' },
  { symbol: 'AXISBANK.NS', name: 'AXISBANK' },
  { symbol: 'KOTAKBANK.NS', name: 'KOTAKBANK' },
  { symbol: 'HINDUNILVR.NS', name: 'HINDUNILVR' },
];

const BOOKS = [
  {
    id: 'nifty',
    name: 'NIFTY 50',
    kind: 'index',
    product: 'option',
    yahoo: '^NSEI',
    lot: 65,
    premiumPct: 0.004,
    tick: 0.05,
  },
  {
    id: 'banknifty',
    name: 'BANKNIFTY',
    kind: 'index',
    product: 'option',
    yahoo: '^NSEBANK',
    lot: 15,
    premiumPct: 0.005,
    tick: 0.05,
  },
  {
    id: 'sensex',
    name: 'SENSEX',
    kind: 'index',
    product: 'option',
    yahoo: '^BSESN',
    lot: 10,
    premiumPct: 0.004,
    tick: 0.05,
  },
  {
    id: 'stocks',
    name: 'NIFTY 50 stocks',
    kind: 'stocks',
    product: 'equity',
    leaders: STOCK_LEADERS,
    tick: 0.05,
  },
  {
    id: 'crudeoilmini',
    name: 'CRUDEOILMINI',
    kind: 'commodity',
    product: 'option',
    yahoo: 'CL=F',
    lot: 10,
    premiumPct: 0.02,
    tick: 1,
    note: 'MCX Crude Mini option proxy (WTI daily). Mini FUT NRML is ~₹31k so 10k/20k use options, not futures.',
  },
];

function bookById(id) {
  return BOOKS.find((b) => b.id === id) || null;
}

module.exports = { CAPITALS, STOCK_LEADERS, BOOKS, bookById };
