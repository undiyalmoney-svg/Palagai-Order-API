'use strict';

const { BOOKS, CAPITALS } = require('./books');
const { STRATEGIES } = require('./strategies');
const { ENGINE_VERSION, simulate, nextPlan } = require('./simulate');
const { loadAllBars } = require('./bars');
const { loadAngelProtection } = require('./angel-cap');

function istNow(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(now);
  const pick = (t) => parts.find((p) => p.type === t)?.value;
  const hh = Number(pick('hour'));
  const mm = Number(pick('minute'));
  const afterCashClose = hh > 15 || (hh === 15 && mm >= 30);
  return {
    asOfIst: `${pick('weekday')} ${pick('day')}-${pick('month')}-${pick('year')} ${pick('hour')}:${pick('minute')} IST`,
    afterCashClose,
    sessionLabel: afterCashClose
      ? 'Cash session is closed — this is the next-day plan.'
      : 'Cash still open — numbers use last completed daily bar. Re-run after 15:30 IST.',
  };
}

function dualOk(v10, v20) {
  return v10.net > 0 && v20.net > 0 && v10.trades > 0 && v20.trades > 0;
}

function rankScore(v10, v20) {
  return Math.min(v10.net, v20.net);
}

function scoreOne(bars, book, angelCash) {
  const rows = STRATEGIES.map((strategy) => {
    const v10 = simulate(bars, strategy, book, CAPITALS[0], angelCash);
    const v20 = simulate(bars, strategy, book, CAPITALS[1], angelCash);
    return {
      id: strategy.id,
      name: strategy.name,
      blurb: strategy.blurb,
      profitableBoth: dualOk(v10, v20),
      v10,
      v20,
      score: rankScore(v10, v20),
    };
  });
  const dual = rows.filter((r) => r.profitableBoth).sort((a, b) => b.score - a.score);
  const pick = dual[0] || null;
  return { rows, pick };
}

function attachNext(book, bars, pick, angelCash) {
  if (!pick) {
    return {
      next: {
        dir: 0,
        reason: 'No method was net-positive at both ₹10,000 and ₹20,000.',
        instrument: 'NO TRADE',
        qty: 0,
      },
    };
  }
  const strategy = STRATEGIES.find((s) => s.id === pick.id);
  return {
    next10k: nextPlan(bars, strategy, book, CAPITALS[0], angelCash),
    next20k: nextPlan(bars, strategy, book, CAPITALS[1], angelCash),
  };
}

function scoreStockBook(entry, book, angelCash) {
  const names = entry?.names || [];
  let best = null;
  const perName = [];
  for (const row of names) {
    const scored = scoreOne(row.bars, book, angelCash);
    perName.push({
      name: row.name,
      symbol: row.symbol,
      source: row.source,
      pick: scored.pick
        ? {
            id: scored.pick.id,
            name: scored.pick.name,
            v10: scored.pick.v10.net,
            v20: scored.pick.v20.net,
          }
        : null,
    });
    if (scored.pick && (!best || scored.pick.score > best.pick.score)) {
      best = { name: row.name, symbol: row.symbol, bars: row.bars, source: row.source, ...scored };
    }
  }
  return { best, perName, source: entry?.source || 'none' };
}

function buildBookReport(book, scored, bars, source, extra, angelCash) {
  const next = attachNext(book, bars, scored.pick, angelCash);
  return {
    id: book.id,
    name: book.name,
    kind: book.kind,
    product: book.product,
    note: book.note || null,
    source,
    lastBar: bars[bars.length - 1]?.d || null,
    barCount: bars.length,
    profitableBoth: !!scored.pick,
    pick: scored.pick
      ? {
          id: scored.pick.id,
          name: scored.pick.name,
          blurb: scored.pick.blurb,
          v10Net: scored.pick.v10.net,
          v20Net: scored.pick.v20.net,
          v10Trades: scored.pick.v10.trades,
          v20Trades: scored.pick.v20.trades,
          v10WinPct: scored.pick.v10.winPct,
          v20WinPct: scored.pick.v20.winPct,
          v10Working: scored.pick.v10.workingCapital,
          v20Working: scored.pick.v20.workingCapital,
        }
      : null,
    strategies: scored.rows.map((r) => ({
      id: r.id,
      name: r.name,
      profitableBoth: r.profitableBoth,
      v10Net: r.v10.net,
      v20Net: r.v20.net,
      v10Trades: r.v10.trades,
      v20Trades: r.v20.trades,
    })),
    ...next,
    ...extra,
  };
}

function deskHeadline(books) {
  const counts = new Map();
  for (const b of books) {
    if (!b.pick) continue;
    counts.set(b.pick.id, (counts.get(b.pick.id) || 0) + 1);
  }
  let bestId = null;
  let bestN = 0;
  for (const [id, n] of counts) {
    if (n > bestN) {
      bestId = id;
      bestN = n;
    }
  }
  const winners = books.filter((b) => b.profitableBoth).length;
  if (!bestId) {
    return {
      strategyId: null,
      strategyName: null,
      booksWon: 0,
      booksTried: books.length,
      line: 'No dual-profit method at both ₹10,000 and ₹20,000 on today’s tape. Stand down.',
    };
  }
  const name = books.find((b) => b.pick?.id === bestId)?.pick?.name;
  return {
    strategyId: bestId,
    strategyName: name,
    booksWon: bestN,
    booksTried: books.length,
    dualBooks: winners,
    line: `${name} is the EOD pick — dual-profit on ${bestN}/${books.length} books (₹10k and ₹20k both net positive). ${winners}/${books.length} books have a next-day plan.`,
  };
}

async function findDaily(opts = {}) {
  const clock = istNow(opts.now);
  const [barsByBook, angel] = await Promise.all([
    opts.loadBars ? opts.loadBars() : loadAllBars(),
    opts.loadAngel ? opts.loadAngel() : loadAngelProtection(),
  ]);
  const angelCash = angel.usableCashRs;
  const books = [];

  for (const book of BOOKS) {
    if (book.id === 'stocks') {
      const stock = scoreStockBook(barsByBook.stocks, book, angelCash);
      if (!stock.best) {
        books.push({
          id: book.id,
          name: book.name,
          kind: book.kind,
          product: book.product,
          source: stock.source,
          profitableBoth: false,
          pick: null,
          strategies: [],
          leaders: stock.perName,
          next: { dir: 0, reason: 'No leader was dual-profit at 10k and 20k.', instrument: 'NO TRADE', qty: 0 },
        });
        continue;
      }
      const report = buildBookReport(book, stock.best, stock.best.bars, stock.best.source, {
        symbol: stock.best.name,
        leaders: stock.perName,
      }, angelCash);
      books.push(report);
      continue;
    }
    const packed = barsByBook[book.id];
    const bars = packed?.bars || [];
    const scored = scoreOne(bars, book, angelCash);
    books.push(buildBookReport(book, scored, bars, packed?.source || 'none', {
      symbol: packed?.symbol || book.yahoo,
      warning: packed?.warning || null,
    }, angelCash));
  }

  return {
    liveOrders: false,
    engineVersion: ENGINE_VERSION,
    capitals: CAPITALS,
    ...clock,
    angel,
    desk: deskHeadline(books),
    books,
    tape: barsByBook,
  };
}

module.exports = { findDaily, scoreOne, dualOk, istNow, deskHeadline };
