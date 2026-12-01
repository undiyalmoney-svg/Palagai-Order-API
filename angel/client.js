'use strict';

const axios = require('axios');
const { totpCode, publisherLoginUrl, DEFAULT_REDIRECT } = require('./login');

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
  const code = totpCode(account);
  if (!code) throw new Error('Enter the 6-digit TOTP from the Angel One app, or a TOTP secret');
  if (!account.clientcode || !account.pin) throw new Error('clientcode and PIN are required for PIN login');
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

async function sessionFromApp(account) {
  if (!account?.apiKey || !account?.jwtToken) throw new Error('apiKey and Angel auth token are required');
  let tokens = {
    jwtToken: account.jwtToken,
    refreshToken: account.refreshToken || '',
    feedToken: account.feedToken || '',
    loggedAt: new Date().toISOString(),
  };
  if (tokens.refreshToken) {
    try {
      tokens = { ...tokens, ...(await refresh({ ...account, ...tokens })) };
    } catch {
      /* keep the auth_token Angel returned */
    }
  }
  let profile = {};
  try {
    profile = await getProfile({ ...account, ...tokens });
  } catch (err) {
    if (!account.clientcode) throw err;
  }
  const clientcode = String(profile.clientcode || account.clientcode || '').trim();
  if (!clientcode) throw new Error('Angel login returned no client code');
  return { ...tokens, clientcode, name: profile.name || '' };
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
  totpCode,
  publisherLoginUrl,
  login,
  refresh,
  getProfile,
  sessionFromApp,
  tradeBook,
  placeOrder,
  createGtt,
  getPosition,
  orderBook,
  cancelOrder,
  DROPLET_IP,
  DEFAULT_REDIRECT,
};
