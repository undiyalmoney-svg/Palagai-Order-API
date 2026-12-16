'use strict';

const axios = require('axios');
const { totp } = require('./totp');

const BASE = 'https://apiconnect.angelone.in';
const DROPLET_IP = '168.144.28.89';

function headers(apiKey, jwt) {
  const h = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent':
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'X-UserType': 'USER',
    'X-SourceID': 'WEB',
    'X-ClientLocalIP': '127.0.0.1',
    'X-ClientPublicIP': DROPLET_IP,
    'X-MACAddress': '00:00:00:00:00:00',
    'X-PrivateKey': apiKey,
  };
  if (jwt) h.Authorization = `Bearer ${jwt}`;
  return h;
}

function isSessionDead(bodyOrErr) {
  const bits = [
    typeof bodyOrErr === 'string' ? bodyOrErr : '',
    bodyOrErr?.message,
    bodyOrErr?.errorcode,
    bodyOrErr?.code,
    bodyOrErr?.data,
  ]
    .map((x) => String(x || ''))
    .join(' ');
  return /invalid token|ag8001|ag8003|session expired|enter totp/i.test(bits);
}

function bodyText(body) {
  if (body == null) return '';
  if (typeof body === 'string') return body;
  if (Buffer.isBuffer(body)) return body.toString('utf8');
  return [body.message, body.errorcode, body.error, body.status].map((x) => String(x || '')).join(' ');
}

function fromAxios(err) {
  const status = Number(err?.response?.status || err?.status || 0);
  const body = err?.response?.data;
  const text = `${err?.message || ''} ${bodyText(body)}`;
  if (isSessionDead(err) || isSessionDead(body) || isSessionDead(text)) {
    const next = new Error('Angel One session expired. Enter TOTP.');
    next.code = 'AG8001';
    next.dead = true;
    return next;
  }
  if (status === 429 || /too many requests|exceeding access rate/i.test(text)) {
    const next = new Error('Angel One rate limit. Waiting 1 min, then retry.');
    next.code = 'RATE';
    next.backoffMs = 60_000;
    return next;
  }
  if (status === 403 || status === 401 || /status code 403/i.test(text)) {
    const next = new Error(
      'Angel One refused the request (HTTP 403). Waiting, then retry. If it stays, reconnect Angel One.',
    );
    next.code = 'HTTP403';
    next.backoffMs = 30_000;
    return next;
  }
  if (body && typeof body === 'object' && (body.message || body.errorcode)) {
    const next = new Error(body.message || body.errorcode);
    next.code = body.errorcode || 'ANGEL';
    return next;
  }
  return err;
}

function unwrap(res) {
  const body = res?.data || {};
  if (body.status === false || isSessionDead(body)) {
    const err = new Error(
      isSessionDead(body) ? 'Angel One session expired. Enter TOTP.' : body.message || body.errorcode || 'Angel request failed',
    );
    err.code = body.errorcode || (isSessionDead(body) ? 'AG8001' : 'ANGEL');
    throw err;
  }
  return body.data;
}

async function call(fn) {
  try {
    return await fn();
  } catch (err) {
    throw fromAxios(err);
  }
}

function totpCode(account) {
  const raw = String(account?.totp || '').trim();
  if (/^\d{6}$/.test(raw)) return raw;
  return totp(account?.totpSecret);
}

async function login(account) {
  const code = totpCode(account);
  if (!code) throw new Error('Enter the 6-digit TOTP from the Angel One app');
  if (!account.clientcode || !account.pin) throw new Error('clientcode and PIN are required');
  const res = await call(() =>
    axios.post(
      `${BASE}/rest/auth/angelbroking/user/v1/loginByPassword`,
      { clientcode: account.clientcode, password: account.pin, totp: code },
      { headers: headers(account.apiKey), timeout: 15_000 },
    ),
  );
  const data = unwrap(res);
  if (!data?.jwtToken) throw new Error('Angel login returned no token');
  return {
    jwtToken: data.jwtToken,
    refreshToken: data.refreshToken || '',
    feedToken: data.feedToken || '',
    loggedAt: new Date().toISOString(),
  };
}

async function getProfile(account) {
  const res = await call(() =>
    axios.get(`${BASE}/rest/secure/angelbroking/user/v1/getProfile`, {
      headers: headers(account.apiKey, account.jwtToken),
      timeout: 15_000,
    }),
  );
  return unwrap(res) || {};
}

async function getRms(account) {
  const res = await call(() =>
    axios.get(`${BASE}/rest/secure/angelbroking/user/v1/getRMS`, {
      headers: headers(account.apiKey, account.jwtToken),
      timeout: 15_000,
    }),
  );
  return unwrap(res) || {};
}

async function searchScrip(account, exchange, searchscrip) {
  const res = await call(() =>
    axios.post(
      `${BASE}/rest/secure/angelbroking/order/v1/searchScrip`,
      { exchange, searchscrip },
      { headers: headers(account.apiKey, account.jwtToken), timeout: 15_000 },
    ),
  );
  const data = unwrap(res);
  return Array.isArray(data) ? data : [];
}

async function getCandleData(account, params) {
  const res = await call(() =>
    axios.post(`${BASE}/rest/secure/angelbroking/historical/v1/getCandleData`, params, {
      headers: headers(account.apiKey, account.jwtToken),
      timeout: 20_000,
    }),
  );
  const data = unwrap(res);
  return Array.isArray(data) ? data : [];
}

async function getQuotes(account, exchangeTokens, mode = 'FULL') {
  const res = await call(() =>
    axios.post(
      `${BASE}/rest/secure/angelbroking/market/v1/quote/`,
      { mode, exchangeTokens },
      { headers: headers(account.apiKey, account.jwtToken), timeout: 20_000 },
    ),
  );
  const data = unwrap(res) || {};
  const fetched = data.fetched || data.tradeQuote || [];
  return Array.isArray(fetched) ? fetched : fetched ? [fetched] : [];
}

async function getLtp(account, exchange, symboltoken) {
  const fetched = await getQuotes(account, { [exchange]: [String(symboltoken)] }, 'LTP');
  const row = fetched[0];
  const ltp = Number(row?.ltp || row?.last_traded_price || row?.lastPrice);
  return ltp > 0 ? ltp : null;
}

async function placeOrder(account, fields) {
  const res = await call(() =>
    axios.post(`${BASE}/rest/secure/angelbroking/order/v1/placeOrder`, fields, {
      headers: headers(account.apiKey, account.jwtToken),
      timeout: 15_000,
    }),
  );
  return unwrap(res) || {};
}

async function cancelOrder(account, orderid, variety = 'STOPLOSS') {
  const res = await call(() =>
    axios.post(
      `${BASE}/rest/secure/angelbroking/order/v1/cancelOrder`,
      { variety, orderid, uniqueorderid: orderid },
      { headers: headers(account.apiKey, account.jwtToken), timeout: 15_000 },
    ),
  );
  return unwrap(res) || {};
}

function asRows(data) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') return [data];
  return [];
}

async function getPositions(account) {
  const res = await call(() =>
    axios.get(`${BASE}/rest/secure/angelbroking/order/v1/getPosition`, {
      headers: headers(account.apiKey, account.jwtToken),
      timeout: 15_000,
    }),
  );
  return asRows(unwrap(res));
}

async function getOrderBook(account) {
  const res = await call(() =>
    axios.get(`${BASE}/rest/secure/angelbroking/order/v1/getOrderBook`, {
      headers: headers(account.apiKey, account.jwtToken),
      timeout: 15_000,
    }),
  );
  return asRows(unwrap(res));
}

async function getTradeBook(account) {
  const res = await call(() =>
    axios.get(`${BASE}/rest/secure/angelbroking/order/v1/getTradeBook`, {
      headers: headers(account.apiKey, account.jwtToken),
      timeout: 15_000,
    }),
  );
  return asRows(unwrap(res));
}

module.exports = {
  login,
  getProfile,
  getRms,
  searchScrip,
  getCandleData,
  getQuotes,
  getLtp,
  placeOrder,
  cancelOrder,
  getPositions,
  getOrderBook,
  getTradeBook,
  totpCode,
  isSessionDead,
  fromAxios,
  asRows,
  DROPLET_IP,
};
