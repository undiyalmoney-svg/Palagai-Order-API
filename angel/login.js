'use strict';

const { totp } = require('./totp');

const PUBLISHER_LOGIN = 'https://smartapi.angelone.in/publisher-login';
const DEFAULT_REDIRECT = 'https://palagai.app/angel-callback';

function totpCode(account, ts) {
  const raw = String(account?.totp || '').trim();
  if (/^\d{6}$/.test(raw)) return raw;
  return totp(account?.totpSecret, ts);
}

function publisherLoginUrl(apiKey, state, redirectUrl) {
  const u = new URL(PUBLISHER_LOGIN);
  u.searchParams.set('api_key', String(apiKey || '').trim());
  u.searchParams.set('redirect_url', String(redirectUrl || DEFAULT_REDIRECT).trim() || DEFAULT_REDIRECT);
  if (state) u.searchParams.set('state', String(state));
  return u.toString();
}

module.exports = { totpCode, publisherLoginUrl, DEFAULT_REDIRECT, PUBLISHER_LOGIN };
