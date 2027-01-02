#!/usr/bin/env node
'use strict';

/** Fetch Nifty 50 index candles via Angel on the droplet. Research fetch only. */
const fs = require('fs');
const path = require('path');
const ROOT = process.env.PALAGAI_API_ROOT || '/var/www/Palagai-Order-API';
process.chdir(ROOT);
const angelStore = require(path.join(ROOT, 'angel/store'));
const client = require(path.join(ROOT, 'angel/client'));

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const JOBS = [
  { key: 'nifty-1m', interval: 'ONE_MINUTE', from: '2026-12-01 09:15', to: '2027-01-01 15:30' },
  { key: 'nifty-3m', interval: 'THREE_MINUTE', from: '2026-10-01 09:15', to: '2027-01-01 15:30' },
  { key: 'nifty-5m', interval: 'FIVE_MINUTE', from: '2026-07-01 09:15', to: '2027-01-01 15:30' },
  { key: 'nifty-10m', interval: 'TEN_MINUTE', from: '2026-04-01 09:15', to: '2027-01-01 15:30' },
  { key: 'nifty-15m', interval: 'FIFTEEN_MINUTE', from: '2026-01-02 09:15', to: '2027-01-01 15:30' },
  { key: 'nifty-30m', interval: 'THIRTY_MINUTE', from: '2025-07-01 09:15', to: '2027-01-01 15:30' },
];

(async () => {
  const state = angelStore.load();
  const acc = state.accounts?.mine || Object.values(state.accounts || {}).find((a) => a?.jwtToken && a?.apiKey);
  if (!acc?.jwtToken) throw new Error('no angel session');
  const out = {};
  const errors = {};
  for (const job of JOBS) {
    try {
      const candles = await client.getCandleData(acc, {
        exchange: 'NSE',
        symboltoken: '99926000',
        interval: job.interval,
        fromdate: job.from,
        todate: job.to,
      });
      if (Array.isArray(candles) && candles.length) out[job.key] = candles;
      else errors[job.key] = `empty:${Array.isArray(candles) ? candles.length : 0}`;
    } catch (err) {
      errors[job.key] = String(err.message || err).slice(0, 200);
    }
    process.stderr.write(`${job.key} ${out[job.key]?.length || 0}\n`);
    await sleep(1100);
  }
  const dest = process.env.NIFTY_OUT || '/tmp/nifty-ohlcv.json';
  fs.writeFileSync(dest, JSON.stringify(out));
  const counts = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.length]));
  console.log(JSON.stringify({ names: Object.keys(counts).length, counts, errors }, null, 2));
})().catch((err) => {
  console.error(String(err.message || err));
  process.exit(1);
});
