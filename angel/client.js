'use strict';

const axios = require('axios');
const { totp } = require('./totp');

const BASE = 'https://apiconnect.angelone.in';
const DROPLET_IP = '168.144.28.89';

function headers(apiKey, jwt) {
  const h = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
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

function unwrap(res) {
  const body = res?.data || {};
  if (body.status === false) {
    const err = new Error(body.message || body.errorcode || 'Angel request failed');
    err.code = body.errorcode || 'ANGEL';
    throw err;
  }
  return body.data;
}

async function call(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err.code && err.code !== 'ERR_BAD_REQUEST' && err.code !== 'ERR_BAD_RESPONSE') throw err;
    const body = err.response?.data;
    if (body) {
      const next = new Error(body.message || body.errorcode || err.message);
      next.code = body.errorcode || err.code;
      throw next;
    }
    throw err;
  }
}

async function login(account) {
  const code = totp(account.totpSecret);
  if (!code) throw new Error('TOTP secret missing or invalid');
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

async function refresh(account) {
  const res = await call(() =>
    axios.post(
      `${BASE}/rest/auth/angelbroking/jwt/v1/generateTokens`,
      { refreshToken: account.refreshToken },
      { headers: headers(account.apiKey, account.jwtToken), timeout: 15_000 },
    ),
  );
  const data = unwrap(res);
  return {
    jwtToken: data.jwtToken || account.jwtToken,
    refreshToken: data.refreshToken || account.refreshToken,
    feedToken: data.feedToken || account.feedToken,
    loggedAt: new Date().toISOString(),
  };
}

async function tradeBook(account) {
  const res = await call(() =>
    axios.get(`${BASE}/rest/secure/angelbroking/order/v1/getTradeBook`, {
      headers: headers(account.apiKey, account.jwtToken),
      timeout: 15_000,
    }),
  );
  const data = unwrap(res);
  return Array.isArray(data) ? data : [];
}

async function placeOrder(account, fields) {
  const res = await call(() =>
    axios.post(`${BASE}/rest/secure/angelbroking/order/v1/placeOrder`, fields, {
      headers: headers(account.apiKey, account.jwtToken),
      timeout: 15_000,
    }),
  );
  return unwrap(res);
}

async function createGtt(account, fields) {
  const res = await call(() =>
    axios.post(`${BASE}/rest/secure/angelbroking/gtt/v1/createRule`, fields, {
      headers: headers(account.apiKey, account.jwtToken),
      timeout: 15_000,
    }),
  );
  return unwrap(res);
}

async function getPosition(account) {
  const res = await call(() =>
    axios.get(`${BASE}/rest/secure/angelbroking/order/v1/getPosition`, {
      headers: headers(account.apiKey, account.jwtToken),
      timeout: 15_000,
    }),
  );
  return unwrap(res);
}

async function orderBook(account) {
  const res = await call(() =>
    axios.get(`${BASE}/rest/secure/angelbroking/order/v1/getOrderBook`, {
      headers: headers(account.apiKey, account.jwtToken),
      timeout: 15_000,
    }),
  );
  const data = unwrap(res);
  return Array.isArray(data) ? data : [];
}

async function cancelOrder(account, fields) {
  const res = await call(() =>
    axios.post(`${BASE}/rest/secure/angelbroking/order/v1/cancelOrder`, fields, {
      headers: headers(account.apiKey, account.jwtToken),
      timeout: 15_000,
    }),
  );
  return unwrap(res);
}

module.exports = {
  login,
  refresh,
  tradeBook,
  placeOrder,
  createGtt,
  getPosition,
  orderBook,
  cancelOrder,
  DROPLET_IP,
};
