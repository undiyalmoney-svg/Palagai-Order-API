'use strict';

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'angel', 'state.json');

function emptyAccount() {
  return {
    apiKey: '',
    clientcode: '',
    pin: '',
    totpSecret: '',
    jwtToken: '',
    refreshToken: '',
    feedToken: '',
    loggedAt: null,
  };
}

function empty() {
  return {
    mine: emptyAccount(),
    wife: emptyAccount(),
    copyOn: false,
    qtyMult: 1,
    stopRs: 750,
    targetRs: 750,
    copied: {},
    lastError: null,
    lastMessage: null,
    lastTick: null,
    lastCopy: null,
    userId: null,
  };
}

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (!raw || typeof raw !== 'object') return empty();
    return {
      ...empty(),
      ...raw,
      mine: { ...emptyAccount(), ...(raw.mine || {}) },
      wife: { ...emptyAccount(), ...(raw.wife || {}) },
      copied: raw.copied && typeof raw.copied === 'object' ? raw.copied : {},
    };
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
    connected: connected(account),
    clientcode: code ? `${code.slice(0, 2)}…${code.slice(-2)}` : '',
    loggedAt: account?.loggedAt || null,
  };
}

function publicView(state) {
  const s = state || load();
  return {
    mine: publicAccount(s.mine),
    wife: publicAccount(s.wife),
    copyOn: !!s.copyOn,
    qtyMult: Number(s.qtyMult) > 0 ? Number(s.qtyMult) : 1,
    stopRs: Number(s.stopRs) > 0 ? Number(s.stopRs) : 750,
    targetRs: Number(s.targetRs) > 0 ? Number(s.targetRs) : 750,
    lastError: s.lastError || null,
    lastMessage: s.lastMessage || null,
    lastTick: s.lastTick || null,
    lastCopy: s.lastCopy || null,
    copiedCount: Object.keys(s.copied || {}).length,
  };
}

module.exports = { FILE, empty, emptyAccount, load, save, connected, publicView };
