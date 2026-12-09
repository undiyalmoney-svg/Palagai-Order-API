'use strict';

const store = require('../angel/store');
const client = require('../angel/client');

function money(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

async function fundsFor(account) {
  const pub = store.publicAccount(account);
  if (!account.jwtToken || !account.apiKey) {
    return {
      id: pub.id,
      label: pub.label,
      connected: false,
      availableRs: null,
      netRs: null,
    };
  }
  try {
    const rms = await client.getRms(account);
    return {
      id: pub.id,
      label: pub.label,
      connected: true,
      availableRs: money(rms.availablecash),
      netRs: money(rms.net),
    };
  } catch {
    return {
      id: pub.id,
      label: pub.label,
      connected: false,
      availableRs: null,
      netRs: null,
    };
  }
}

async function loadAngelProtection() {
  const state = store.load();
  const accounts = await Promise.all(Object.values(state.accounts).map((acc) => fundsFor(acc)));
  const cash = accounts.map((a) => a.availableRs).filter((n) => n != null && n > 0);
  const usableCashRs = cash.length ? Math.max(...cash) : null;
  return {
    accounts,
    usableCashRs,
    note:
      usableCashRs != null
        ? 'Next-day size is min(₹10,000 or ₹20,000, Angel available cash).'
        : 'Angel cash not loaded — 10k and 20k run at assumed capital. Connect Angel for capital protection.',
  };
}

module.exports = { loadAngelProtection, fundsFor };
