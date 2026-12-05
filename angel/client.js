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
    const body = err.response?.data;
    if (body) {
      const next = new Error(body.message || body.errorcode || err.message);
      next.code = body.errorcode || err.code;
      throw next;
    }
    throw err;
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

module.exports = { login, getProfile, getRms, totpCode, DROPLET_IP };
