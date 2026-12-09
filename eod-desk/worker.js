'use strict';

const { findDaily } = require('./finder');
const { loadAllBars } = require('./bars');
const { stepEarn, load } = require('./earn');

const TICK_MS = 60_000;
let timer = null;
let busy = false;

function istParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const pick = (t) => parts.find((p) => p.type === t)?.value;
  const hh = Number(pick('hour'));
  const mm = Number(pick('minute'));
  const day = `${pick('year')}-${pick('month')}-${pick('day')}`;
  return { hh, mm, day, afterClose: hh > 15 || (hh === 15 && mm >= 30) };
}

async function tick(now = new Date()) {
  if (busy) return;
  const { afterClose, day } = istParts(now);
  if (!afterClose) return;
  const state = load();
  if (state.lastDay === day && state.seeded) return;
  busy = true;
  try {
    const bars = await loadAllBars();
    const report = await findDaily({ loadBars: async () => bars });
    stepEarn(report, bars, now);
  } catch (err) {
    console.error('[eod-desk] earn tick failed:', err.message || err);
  } finally {
    busy = false;
  }
}

function start() {
  if (timer) return;
  timer = setInterval(() => void tick(), TICK_MS);
  void tick();
}

module.exports = { start, tick };
