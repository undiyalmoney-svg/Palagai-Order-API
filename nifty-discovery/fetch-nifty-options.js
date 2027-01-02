#!/usr/bin/env node
'use strict';

/** Probe Angel NFO historical candles for listed Nifty FUT + nearby CE/PE. Research fetch only. */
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
  { key: 'NIFTY25JAN27FUT', exchange: 'NFO', token: '54749', interval: 'FIVE_MINUTE', from: '2026-11-01 09:15', to: '2027-01-01 15:30' },
  { key: 'NIFTY05JAN2725300CE', exchange: 'NFO', token: '44014', interval: 'FIVE_MINUTE', from: '2026-12-01 09:15', to: '2027-01-01 15:30' },
  { key: 'NIFTY05JAN2725300PE', exchange: 'NFO', token: '44042', interval: 'FIVE_MINUTE', from: '2026-12-01 09:15', to: '2027-01-01 15:30' },
  { key: 'NIFTY05JAN2725200CE', exchange: 'NFO', token: '44002', interval: 'FIVE_MINUTE', from: '2026-12-01 09:15', to: '2027-01-01 15:30' },
  { key: 'NIFTY05JAN2725200PE', exchange: 'NFO', token: '44005', interval: 'FIVE_MINUTE', from: '2026-12-01 09:15', to: '2027-01-01 15:30' },
  { key: 'NIFTY12JAN2725300CE', exchange: 'NFO', token: '48041', interval: 'FIVE_MINUTE', from: '2026-12-01 09:15', to: '2027-01-01 15:30' },
  { key: 'NIFTY12JAN2725300PE', exchange: 'NFO', token: '48042', interval: 'FIVE_MINUTE', from: '2026-12-01 09:15', to: '2027-01-01 15:30' },
  { key: 'NIFTY25JAN2725300CE', exchange: 'NFO', token: '60011', interval: 'FIVE_MINUTE', from: '2026-12-01 09:15', to: '2027-01-01 15:30' },
  { key: 'NIFTY25JAN2725300PE', exchange: 'NFO', token: '60024', interval: 'FIVE_MINUTE', from: '2026-12-01 09:15', to: '2027-01-01 15:30' },
];

(async () => {
  const state = angelStore.load();
  const acc = state.accounts?.mine || Object.values(state.accounts || {}).find((a) => a?.jwtToken && a?.apiKey);
  if (!acc?.jwtToken) throw new Error('no angel session');

  let bees = null;
  try {
    const hits = await client.searchScrip(acc, 'NSE', 'NIFTYBEES');
    bees = (hits || []).slice(0, 5).map((h) => ({
      symbol: h.tradingsymbol || h.symbol,
      token: h.symboltoken || h.token,
    }));
    const tok =
      bees.find((h) => String(h.symbol || '') === 'NIFTYBEES-EQ') ||
      bees.find((h) => String(h.symbol || '').includes('NIFTYBEES-EQ')) ||
      bees[0];
    if (tok?.token) {
      JOBS.push({
        key: 'NIFTYBEES-5m',
        exchange: 'NSE',
        token: String(tok.token),
        interval: 'FIVE_MINUTE',
        from: '2026-09-24 09:15',
        to: '2027-01-01 15:30',
      });
    }
  } catch (err) {
    bees = { error: String(err.message || err).slice(0, 200) };
  }

  const out = { meta: { bees_search: bees, fetched_at: new Date().toISOString() }, series: {} };
  const errors = {};
  for (const job of JOBS) {
    try {
      const candles = await client.getCandleData(acc, {
        exchange: job.exchange,
        symboltoken: job.token,
        interval: job.interval,
        fromdate: job.from,
        todate: job.to,
      });
      if (Array.isArray(candles) && candles.length) {
        out.series[job.key] = {
          token: job.token,
          exchange: job.exchange,
          interval: job.interval,
          n: candles.length,
          first: candles[0],
          last: candles[candles.length - 1],
          volume_gt_0: candles.filter((r) => Number(r[5] || 0) > 0).length,
          candles,
        };
      } else {
        errors[job.key] = `empty:${Array.isArray(candles) ? candles.length : 0}`;
      }
    } catch (err) {
      errors[job.key] = String(err.message || err).slice(0, 200);
    }
    process.stderr.write(`${job.key} ${out.series[job.key]?.n || 0}\n`);
    await sleep(1100);
  }
  out.errors = errors;
  const dest = process.env.NIFTY_OPT_OUT || '/tmp/nifty-option-ohlcv.json';
  fs.writeFileSync(dest, JSON.stringify(out));
  const summary = Object.fromEntries(
    Object.entries(out.series).map(([k, v]) => [k, { n: v.n, first: v.first && v.first[0], last: v.last && v.last[0], volume_gt_0: v.volume_gt_0 }]),
  );
  console.log(JSON.stringify({ counts: summary, errors, bees: out.meta.bees_search }, null, 2));
})().catch((err) => {
  console.error(String(err.message || err));
  process.exit(1);
});
