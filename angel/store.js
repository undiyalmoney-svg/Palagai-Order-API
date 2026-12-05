'use strict';

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'angel', 'state.json');

function emptyAccount(id, label) {
  return {
    id,
    label,
    apiKey: '',
    clientcode: '',
    pin: '',
    totpSecret: '',
    jwtToken: '',
    refreshToken: '',
    feedToken: '',
    loggedAt: null,
    lastError: null,
  };
}

function empty() {
  return {
    accounts: {
      mine: emptyAccount('mine', 'My Angel One'),
      wife: emptyAccount('wife', "Wife's Angel One"),
    },
    lastMessage: null,
  };
}

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const base = empty();
    const accounts = { ...base.accounts };
    if (raw.accounts && typeof raw.accounts === 'object') {
      for (const [id, acc] of Object.entries(raw.accounts)) {
        accounts[id] = { ...emptyAccount(id, acc?.label || id), ...acc, id };
      }
    }
    return { ...base, ...raw, accounts };
  } catch {
    return empty();
  }
}

function save(state) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, FILE);
}

function publicAccount(account) {
  const code = String(account?.clientcode || '');
  return {
    id: account.id,
    label: account.label,
    connected: !!(account.jwtToken && account.clientcode),
    saved: !!(account.apiKey && account.clientcode && account.pin),
    hasKey: !!account.apiKey,
    hasPin: !!account.pin,
    clientcode: code ? `${code.slice(0, 2)}…${code.slice(-2)}` : '',
    loggedAt: account.loggedAt || null,
    lastError: account.lastError || null,
    funds: account.funds || null,
  };
}

function publicView(state) {
  const s = state || load();
  return {
    accounts: Object.values(s.accounts).map(publicAccount),
    lastMessage: s.lastMessage || null,
  };
}

module.exports = { FILE, empty, emptyAccount, load, save, publicAccount, publicView };
