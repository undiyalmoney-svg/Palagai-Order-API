'use strict';

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'angel', 'state.json');

function emptyAccount(id, label) {
  return {
    id,
    label: label || id,
    apiKey: '',
    clientcode: '',
    pin: '',
    totpSecret: '',
    jwtToken: '',
    refreshToken: '',
    feedToken: '',
    loggedAt: null,
    secureExitOn: false,
    lossRs: 0,
    gainRs: 0,
    lastPnl: null,
    lastSecureExit: null,
  };
}

function empty() {
  return {
    accounts: {
      a1: emptyAccount('a1', 'Account 1'),
      a2: emptyAccount('a2', 'Account 2'),
    },
    copyOn: false,
    copyFrom: 'a1',
    copyTo: 'a2',
    qtyMult: 1,
    lots: 1,
    stopRs: 1000,
    targetRs: 2150,
    copied: {},
    follow: {},
    protect: {},
    lastError: null,
    lastMessage: null,
    lastTick: null,
    lastCopy: null,
    userId: null,
  };
}

function accountFromLegacy(id, label, raw) {
  return {
    ...emptyAccount(id, label),
    ...(raw && typeof raw === 'object' ? raw : {}),
    id,
    label,
  };
}

function migrate(raw) {
  if (!raw || typeof raw !== 'object') return empty();
  let accounts = {};
  if (raw.accounts && typeof raw.accounts === 'object') {
    for (const [id, acc] of Object.entries(raw.accounts)) {
      accounts[id] = { ...emptyAccount(id, acc?.label || id), ...acc, id };
    }
  }
  if (!Object.keys(accounts).length) {
    if (raw.mine) accounts.a1 = accountFromLegacy('a1', 'Account 1', raw.mine);
    if (raw.wife) accounts.a2 = accountFromLegacy('a2', 'Account 2', raw.wife);
  }
  if (!Object.keys(accounts).length) accounts = empty().accounts;
  const copyFrom = raw.copyFrom && accounts[raw.copyFrom] ? raw.copyFrom : Object.keys(accounts)[0];
  const ids = Object.keys(accounts);
  const copyTo =
    raw.copyTo && accounts[raw.copyTo] && raw.copyTo !== copyFrom
      ? raw.copyTo
      : ids.find((id) => id !== copyFrom) || copyFrom;
  const base = empty();
  return {
    ...base,
    ...raw,
    accounts,
    copyFrom,
    copyTo,
    copied: raw.copied && typeof raw.copied === 'object' ? raw.copied : {},
    follow: raw.follow && typeof raw.follow === 'object' ? raw.follow : {},
    protect: raw.protect && typeof raw.protect === 'object' ? raw.protect : {},
  };
}

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return migrate(raw);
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

function connected(account) {
  return !!(account && account.jwtToken && account.clientcode);
}

function publicAccount(account) {
  const code = String(account?.clientcode || '');
  return {
    id: account?.id || '',
    label: account?.label || account?.id || '',
    connected: connected(account),
    hasApiKey: !!account?.apiKey,
    clientcode: code ? `${code.slice(0, 2)}…${code.slice(-2)}` : '',
    loggedAt: account?.loggedAt || null,
    secureExitOn: !!account?.secureExitOn,
    lossRs: Number(account?.lossRs) > 0 ? Number(account.lossRs) : 0,
    gainRs: Number(account?.gainRs) > 0 ? Number(account.gainRs) : 0,
    lastPnl: account?.lastPnl == null ? null : Number(account.lastPnl),
    lastSecureExit: account?.lastSecureExit || null,
  };
}

function publicView(state) {
  const s = state || load();
  const accounts = Object.values(s.accounts || {}).map(publicAccount);
  return {
    accounts,
    copyOn: !!s.copyOn,
    copyFrom: s.copyFrom || '',
    copyTo: s.copyTo || '',
    qtyMult: Number(s.qtyMult) > 0 ? Number(s.qtyMult) : 1,
    lots: Math.max(1, Math.floor(Number(s.lots) || 1)),
    stopRs: Number(s.stopRs) > 0 ? Number(s.stopRs) : 1000,
    targetRs: Number(s.targetRs) > 0 ? Number(s.targetRs) : 2150,
    lastError: s.lastError || null,
    lastMessage: s.lastMessage || null,
    lastTick: s.lastTick || null,
    lastCopy: s.lastCopy || null,
    copiedCount: Object.keys(s.copied || {}).filter((k) => k !== '__seeded').length,
  };
}

function nextId(state) {
  let n = Object.keys(state.accounts || {}).length + 1;
  while (state.accounts[`a${n}`]) n += 1;
  return `a${n}`;
}

module.exports = {
  FILE,
  empty,
  emptyAccount,
  migrate,
  load,
  save,
  connected,
  publicView,
  nextId,
};
