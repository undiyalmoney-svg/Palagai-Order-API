'use strict';

/** Nifty 50 cash names (NSE EQ) as of the Dec 2025 review. */
const NIFTY_50_STOCKS = [
  'ADANIENT',
  'ADANIPORTS',
  'APOLLOHOSP',
  'ASIANPAINT',
  'AXISBANK',
  'BAJAJ-AUTO',
  'BAJFINANCE',
  'BAJAJFINSV',
  'BEL',
  'BHARTIARTL',
  'BRITANNIA',
  'CIPLA',
  'COALINDIA',
  'DRREDDY',
  'EICHERMOT',
  'ETERNAL',
  'GRASIM',
  'HCLTECH',
  'HDFCBANK',
  'HDFCLIFE',
  'HINDALCO',
  'HINDUNILVR',
  'ICICIBANK',
  'INFY',
  'ITC',
  'JIOFIN',
  'JSWSTEEL',
  'KOTAKBANK',
  'LT',
  'M&M',
  'MARUTI',
  'MAXHEALTH',
  'NESTLEIND',
  'NTPC',
  'ONGC',
  'POWERGRID',
  'RELIANCE',
  'SBILIFE',
  'SBIN',
  'SHRIRAMFIN',
  'SUNPHARMA',
  'TATACONSUM',
  'TATAMOTORS',
  'TATASTEEL',
  'TCS',
  'TECHM',
  'TITAN',
  'TRENT',
  'ULTRACEMCO',
  'WIPRO',
];

const INDICES = [
  {
    id: 'nifty',
    label: 'Nifty 50',
    kind: 'index',
    exchange: 'NSE',
    symbol: 'Nifty 50',
    aliases: ['NIFTY 50', 'NIFTY', 'Nifty 50'],
    token: '99926000',
  },
  {
    id: 'banknifty',
    label: 'Bank Nifty',
    kind: 'index',
    exchange: 'NSE',
    symbol: 'Nifty Bank',
    aliases: ['NIFTY BANK', 'BANKNIFTY', 'Nifty Bank'],
    token: '99926009',
  },
  {
    id: 'sensex',
    label: 'Sensex',
    kind: 'index',
    exchange: 'BSE',
    symbol: 'SENSEX',
    aliases: ['SENSEX'],
    token: '1',
  },
];

function stocks() {
  return NIFTY_50_STOCKS.map((symbol) => ({
    id: symbol,
    label: symbol,
    kind: 'stock',
    exchange: 'NSE',
    symbol,
    aliases: [symbol, `${symbol}-EQ`],
    token: '',
  }));
}

function universe() {
  return [...INDICES, ...stocks()];
}

module.exports = { NIFTY_50_STOCKS, INDICES, universe };
