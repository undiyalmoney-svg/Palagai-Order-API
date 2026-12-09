'use strict';

/**
 * EOD rules: signal at today's close, trade next session open → close.
 * dir: 1 = long / BUY CE, -1 = short / BUY PE, 0 = stand down.
 */

function prev(bars, i, n = 1) {
  return bars[i - n] || null;
}

function range(bar) {
  return Math.max(1e-9, bar.h - bar.l);
}

const STRATEGIES = [
  {
    id: 'close_mom',
    name: 'Close momentum',
    blurb: 'Follow today’s close versus yesterday’s close into the next open.',
    lookback: 1,
    signal(bars, i) {
      const a = bars[i];
      const b = prev(bars, i);
      if (!a || !b) return { dir: 0, reason: 'need prior close' };
      if (a.c > b.c) return { dir: 1, reason: 'close above prior close' };
      if (a.c < b.c) return { dir: -1, reason: 'close below prior close' };
      return { dir: 0, reason: 'unchanged close' };
    },
  },
  {
    id: 'range_break',
    name: '3-day range break',
    blurb: 'Close through the prior 3-day high or low; next day follows the break.',
    lookback: 3,
    signal(bars, i) {
      if (i < 3) return { dir: 0, reason: 'need 3 days' };
      let hi = -Infinity;
      let lo = Infinity;
      for (let k = i - 3; k < i; k++) {
        hi = Math.max(hi, bars[k].h);
        lo = Math.min(lo, bars[k].l);
      }
      const a = bars[i];
      if (a.c > hi) return { dir: 1, reason: 'close above 3-day high' };
      if (a.c < lo) return { dir: -1, reason: 'close below 3-day low' };
      return { dir: 0, reason: 'inside 3-day range' };
    },
  },
  {
    id: 'inside_go',
    name: 'Inside then go',
    blurb: 'Today inside yesterday’s range: next day follows today’s close versus open.',
    lookback: 1,
    signal(bars, i) {
      const a = bars[i];
      const b = prev(bars, i);
      if (!a || !b) return { dir: 0, reason: 'need prior day' };
      const inside = a.h <= b.h && a.l >= b.l;
      if (!inside) return { dir: 0, reason: 'not an inside day' };
      if (a.c > a.o) return { dir: 1, reason: 'inside day closed green' };
      if (a.c < a.o) return { dir: -1, reason: 'inside day closed red' };
      return { dir: 0, reason: 'inside day doji' };
    },
  },
  {
    id: 'extreme_fade',
    name: 'Extreme fade',
    blurb: 'Close in the top or bottom 15% of the day range; fade the next session.',
    lookback: 0,
    signal(bars, i) {
      const a = bars[i];
      if (!a) return { dir: 0, reason: 'no bar' };
      const pos = (a.c - a.l) / range(a);
      if (pos >= 0.85) return { dir: -1, reason: 'close near day high — fade' };
      if (pos <= 0.15) return { dir: 1, reason: 'close near day low — fade' };
      return { dir: 0, reason: 'close not extreme' };
    },
  },
  {
    id: 'open_drive',
    name: 'Open-drive persist',
    blurb: 'If two sessions close on the same side of their opens, continue that side.',
    lookback: 1,
    signal(bars, i) {
      const a = bars[i];
      const b = prev(bars, i);
      if (!a || !b) return { dir: 0, reason: 'need prior day' };
      const today = Math.sign(a.c - a.o);
      const yday = Math.sign(b.c - b.o);
      if (!today || today !== yday) return { dir: 0, reason: 'drive not confirmed' };
      return { dir: today, reason: today > 0 ? 'two green drives' : 'two red drives' };
    },
  },
];

function strategyById(id) {
  return STRATEGIES.find((s) => s.id === id) || null;
}

module.exports = { STRATEGIES, strategyById };
