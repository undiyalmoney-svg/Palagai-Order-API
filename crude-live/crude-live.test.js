'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const http = require('node:http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crude-live-'));
process.env.CRUDE_LIVE_STATE = path.join(dir, 'state.json');

const { DNA, toMin, weekMonday, weekShouldStandDown, dayStandDown } = require('./dna');
const { CRUDE_FUT_NRML_RS, CRUDE_FUT_MIN_FREE_RS, futOpenBlock, isMarginReject } = require('./margin');
const { resolveNextCrudeMiniFut } = require('./contract');
const scan = require('./scan');
const orders = require('./orders');
const store = require('./store');
const { createCrudeLiveRouter } = require('./routes');

const CSV = [
  'instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange',
  '111,0,CRUDEOILM26OCTFUT,CRUDEOILM,0,2026-10-16,0,1,1,FUT,MCX-FUT,MCX',
  '222,0,CRUDEOILM26NOVFUT,CRUDEOILM,0,2026-11-17,0,1,1,FUT,MCX-FUT,MCX',
].join('\n');

function istAt(day, hm) {
  const [h, m] = hm.split(':').map(Number);
  return new Date(Date.parse(`${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:05+05:30`));
}

function bar(day, t, o, h, l, c) {
  return { t, day, o, h, l, c, v: 1 };
}

function session(day, overlays = {}) {
  const out = [];
  for (let m = 9 * 60; m <= 23 * 60 + 10; m += 5) {
    const t = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const hit = overlays[t];
    out.push(hit ? bar(day, t, hit.o, hit.h, hit.l, hit.c) : bar(day, t, 5150, 5152, 5148, 5151));
  }
  return out;
}

test('refuses Crude Mini FUT when free commodity cash is only ₹14k', () => {
  assert.equal(CRUDE_FUT_NRML_RS, 31_000);
  assert.equal(CRUDE_FUT_MIN_FREE_RS, 20_000);
  assert.match(futOpenBlock(14_000), /more than ₹14,000/);
  assert.match(futOpenBlock(14_000), /CE\/PE/);
  assert.equal(futOpenBlock(31_000), null);
  assert.equal(isMarginReject('RMS: Insufficient margin, required ₹14000'), true);
  assert.equal(isMarginReject('Entry filled'), false);
});

test('after CE PDHL loss a down impulse hunts PE instead of sitting', () => {
  const { followPath, entryRule } = require('./dna');
  const learn = { skipLong: true, skipPdhl: true, skipShort: false };
  const down = [
    bar('2026-12-14', '18:15', 7170, 7176, 7162, 7173),
    bar('2026-12-14', '18:20', 7174, 7177, 7163, 7172),
    bar('2026-12-14', '18:25', 7173, 7175, 7157, 7160),
  ];
  const follow = followPath(down, learn);
  assert.equal(follow.dir, -1);
  assert.equal(follow.rule, 'path');
  const hit = entryRule(7160, 7173, 7175, 7157, 7300, 7100, 0, 0, 0, 0, 18 * 60 + 25, learn, down);
  assert.equal(hit.dir, -1);
  assert.equal(hit.rule, 'path');

  const up = [
    bar('2026-12-14', '18:20', 7174, 7177, 7163, 7172),
    bar('2026-12-14', '18:25', 7173, 7175, 7157, 7160),
    bar('2026-12-14', '18:30', 7162, 7177, 7158, 7169),
  ];
  assert.equal(followPath(up, learn).dir, 0);
  assert.equal(entryRule(7169, 7162, 7177, 7158, 7300, 7100, 0, 0, 0, 0, 18 * 60 + 30, learn, up).dir, 0);
  const { tapePath } = require('./dna');
  assert.equal(tapePath(up, learn).dir, -1);
  assert.match(tapePath(up, learn).why, /Hunt PE/);
  const ceTrend = [
    bar('2026-12-14', '18:45', 7169, 7183, 7169, 7170),
    bar('2026-12-14', '18:50', 7170, 7178, 7168, 7176),
    bar('2026-12-14', '18:55', 7176, 7192, 7174, 7190),
  ];
  assert.equal(tapePath(ceTrend, learn).dir, 1);
  assert.equal(followPath(ceTrend, learn).dir, 1);
  const grind = [
    bar('2026-12-14', '18:35', 7173, 7185, 7169, 7170),
    bar('2026-12-14', '18:40', 7170, 7174, 7163, 7171),
    bar('2026-12-14', '18:45', 7171, 7183, 7169, 7168),
  ];
  assert.equal(followPath(grind, learn).dir, -1);
});

test('chop PDHL does not fire; a real up tape still takes PDHL long', () => {
  const { continuationOk, tapePath, DNA: dna } = require('./dna');
  assert.equal(dna.pathPts, 12);
  assert.equal(dna.impulsePts, 6);
  const chop = [
    bar('2026-12-14', '11:40', 7300, 7302, 7298, 7301),
    bar('2026-12-14', '11:45', 7301, 7303, 7299, 7300),
    bar('2026-12-14', '11:50', 7300, 7304, 7299, 7302),
  ];
  assert.equal(continuationOk(1, chop), false);
  assert.equal(tapePath(chop).mode, 'chop');

  const trend = [
    bar('2026-12-14', '11:40', 7280, 7288, 7278, 7286),
    bar('2026-12-14', '11:45', 7286, 7298, 7284, 7296),
    bar('2026-12-14', '11:50', 7296, 7312, 7294, 7310),
  ];
  assert.equal(continuationOk(1, trend), true);
  assert.equal(tapePath(trend).dir, 1);
});

test('DNA is daily-min: TP 25, scratch 10, no day lock, hunt 25 fills', () => {
  assert.equal(DNA.profileId, 'daily-min-sc10');
  assert.equal(DNA.entryStart, '10:00');
  assert.equal(DNA.entryEnd, '23:00');
  assert.equal(DNA.flatten, '23:10');
  assert.equal(toMin(DNA.entryStart), 10 * 60);
  assert.equal(DNA.stopPts, 20);
  assert.equal(DNA.scratchPts, 10);
  assert.equal(DNA.smellFirstBar, true);
  assert.equal(DNA.targetPts, 25);
  assert.equal(DNA.dayLockPts, 0);
  assert.equal(DNA.firstWin, false);
  assert.equal(DNA.maxTrades, 25);
  assert.equal(DNA.dayLossPts, 80);
  assert.equal(DNA.dayLossRs, 0);
  assert.equal(DNA.maxConsecutiveLosses, 0);
  assert.equal(DNA.confirm, true);
  assert.equal(DNA.weekLockPts, 0);
  assert.equal(DNA.qty, 1);
  assert.equal(DNA.targetPts * DNA.rupeesPerPoint - DNA.chargeRs, 200);
  assert.equal(weekMonday('2026-08-19'), '2026-08-17');
  assert.equal(weekShouldStandDown(39), false);
  assert.equal(weekShouldStandDown(40), false);
  assert.equal(dayStandDown({ dayNetPts: -5, tradesToday: 10, dayNetRs: -514 }).sit, false);
  assert.equal(dayStandDown({ consecutiveLosses: 2 }).sit, false);
  assert.equal(dayStandDown({ tradesToday: 5 }).sit, false);
  assert.equal(dayStandDown({ tradesToday: 25 }).sit, true);
});

test('expiry day rolls to the next CRUDEOILM future and never keeps the dying month', () => {
  const before = resolveNextCrudeMiniFut(CSV, new Date('2026-10-15T18:00:00+05:30'));
  assert.equal(before.tradingSymbol, 'CRUDEOILM26OCTFUT');
  assert.equal(before.instrumentToken, 111);
  assert.equal(before.expiryDay, false);

  const expiry = resolveNextCrudeMiniFut(CSV, new Date('2026-10-16T09:05:00+05:30'));
  assert.equal(expiry.tradingSymbol, 'CRUDEOILM26NOVFUT');
  assert.equal(expiry.instrumentToken, 222);
  assert.equal(expiry.expiryDay, true);
  assert.equal(expiry.expiry, '2026-11-17');

  const after = resolveNextCrudeMiniFut(CSV, new Date('2026-10-17T00:10:00+05:30'));
  assert.equal(after.tradingSymbol, 'CRUDEOILM26NOVFUT');

  const onlyFront = [
    'instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange',
    '111,0,CRUDEOILM26OCTFUT,CRUDEOILM,0,2026-10-16,0,1,1,FUT,MCX-FUT,MCX',
  ].join('\n');
  const none = resolveNextCrudeMiniFut(onlyFront, new Date('2026-10-16T12:00:00+05:30'));
  assert.equal(none, null);
});

test('skips the 09:00 wash-out; a 10:00 prior-day close is eligible after next-bar confirm', () => {
  const prev = '2026-10-15';
  const day = '2026-10-16';
  const bars = [
    ...session(prev, {
      '09:00': { o: 5100, h: 5200, l: 5100, c: 5150 },
      '23:00': { o: 5190, h: 5200, l: 5100, c: 5180 },
    }),
    ...session(day, {
      '09:00': { o: 5198, h: 5210, l: 5196, c: 5208 },
      '09:05': { o: 5209, h: 5218, l: 5208, c: 5216 },
      '10:00': { o: 5198, h: 5210, l: 5196, c: 5208 },
      '10:05': { o: 5209, h: 5218, l: 5208, c: 5216 },
    }),
  ];

  const tooEarly = scan.nextAction({ bars, now: istAt(day, '08:50') });
  assert.equal(tooEarly.action === 'enter', false);

  const wash = scan.nextAction({ bars, now: istAt(day, '09:10') });
  assert.equal(wash.action, 'outside');

  const signal = scan.nextAction({ bars, now: istAt(day, '10:05') });
  assert.equal(signal.action, 'pending');
  assert.equal(signal.pending.signalT, '10:00');
  assert.equal(signal.pending.dir, 1);

  const forming = scan.nextAction({
    bars,
    now: istAt(day, '10:07'),
    pending: signal.pending,
  });
  assert.equal(forming.action, 'wait-confirm');

  const fill = scan.nextAction({
    bars,
    now: istAt(day, '10:10'),
    pending: signal.pending,
  });
  assert.equal(fill.action, 'enter');
  assert.equal(fill.side, 'L');
  assert.equal(fill.fillPx, 5209);
  assert.equal(fill.stopPx, 5189);
  assert.equal(fill.targetPx, 5234);
  assert.equal(fill.signalT, '10:00');
});

test('a 2-pt nick above PDH in chop does not pending a CE long', () => {
  const prev = '2026-12-13';
  const day = '2026-12-14';
  const bars = [
    ...session(prev, {
      '09:00': { o: 7290, h: 7300, l: 7288, c: 7296 },
      '23:00': { o: 7294, h: 7300, l: 7288, c: 7295 },
    }),
    ...session(day, {
      '11:40': { o: 7298, h: 7301, l: 7296, c: 7299 },
      '11:45': { o: 7299, h: 7302, l: 7297, c: 7300 },
      '11:50': { o: 7300, h: 7304, l: 7299, c: 7302 },
    }),
  ];
  const found = scan.nextAction({ bars, now: istAt(day, '11:55') });
  assert.notEqual(found.action, 'pending');
  assert.notEqual(found.action, 'enter');
  assert.match(String(found.message || found.path?.why || ''), /chop|path|Wait/i);
});

test('wild yesterday blocks PDHL only; a green week does not sit later days', () => {
  const prev = '2026-10-15';
  const day = '2026-10-16';
  const wild = [
    ...session(prev, {
      '09:00': { o: 5000, h: 5450, l: 5000, c: 5200 },
      '23:00': { o: 5400, h: 5450, l: 5000, c: 5300 },
    }),
    ...session(day, {
      '10:00': { o: 5150, h: 5152, l: 5148, c: 5151 },
    }),
  ];
  const still = scan.nextAction({ bars: wild, now: istAt(day, '10:10') });
  assert.notEqual(still.action, 'wild-prev');
  assert.notEqual(still.action, 'week-lock');

  const later = scan.nextAction({
    bars: [...session(prev), ...session(day)],
    now: istAt(day, '20:00'),
    weekNetPts: 40,
  });
  assert.notEqual(later.action, 'week-lock');
});

test('fades a poke back into the 10:00–11:00 range after next-bar confirm', () => {
  const prev = '2026-10-15';
  const day = '2026-10-16';
  const bars = [
    ...session(prev, {
      '09:00': { o: 5100, h: 5200, l: 5100, c: 5150 },
      '23:00': { o: 5190, h: 5200, l: 5100, c: 5180 },
    }),
    ...session(day, {
      '10:00': { o: 5190, h: 5210, l: 5190, c: 5200 },
      '11:05': { o: 5212, h: 5218, l: 5204, c: 5206 },
      '11:10': { o: 5205, h: 5206, l: 5196, c: 5198 },
    }),
  ];
  const signal = scan.nextAction({ bars, now: istAt(day, '11:10') });
  assert.equal(signal.action, 'pending');
  assert.equal(signal.pending.signalT, '11:05');
  assert.equal(signal.pending.dir, -1);

  const fill = scan.nextAction({
    bars,
    now: istAt(day, '11:15'),
    pending: signal.pending,
  });
  assert.equal(fill.action, 'enter');
  assert.equal(fill.side, 'S');
  assert.equal(fill.fillPx, 5205);
  assert.equal(fill.targetPx, 5180);
});

test('confirm failure clears the pending signal', () => {
  const prev = '2026-10-15';
  const day = '2026-10-16';
  const bars = [
    ...session(prev, {
      '09:00': { o: 5100, h: 5200, l: 5100, c: 5150 },
      '23:00': { o: 5190, h: 5200, l: 5100, c: 5180 },
    }),
    ...session(day, {
      '10:00': { o: 5198, h: 5210, l: 5196, c: 5208 },
      '10:05': { o: 5209, h: 5210, l: 5190, c: 5192 },
    }),
  ];
  const pending = { dir: 1, sig: 5208, signalT: '10:00' };
  const rejected = scan.nextAction({ bars, now: istAt(day, '10:10'), pending });
  assert.equal(rejected.action, 'reject-confirm');
  assert.equal(rejected.pending, null);
});

test('flatten at 23:10, scratch 10 pts before the 20-pt SL, and MCX MIS is 1 lot', () => {
  const fill = { instrument: 'CRUDEOILM26NOVFUT', exchange: 'MCX', side: 'L', qty: 1, entry: 5200, stop: 5180, target: 5225 };
  const eod = scan.decideExit({ fill, lastPx: 5210, now: istAt('2026-10-16', '23:10') });
  assert.equal(eod.action, 'flatten');
  assert.equal(eod.reason, 'EOD');
  const hold = scan.decideExit({ fill, lastPx: 5191, now: istAt('2026-10-16', '20:00') });
  assert.equal(hold.action, 'hold');
  const scratch = scan.decideExit({ fill, lastPx: 5190, now: istAt('2026-10-16', '20:00') });
  assert.equal(scratch.action, 'flatten');
  assert.equal(scratch.reason, 'SCRATCH');
  const smell = scan.decideExit({
    fill,
    lastPx: 5196,
    now: istAt('2026-10-16', '20:00'),
    smellBar: { close: 5194 },
  });
  assert.equal(smell.action, 'flatten');
  assert.equal(smell.reason, 'SMELL');
  const tp = scan.decideExit({ fill, lastPx: 5230, now: istAt('2026-10-16', '20:00') });
  assert.equal(tp.action, 'flatten');
  assert.equal(tp.reason, 'TARGET');
  const fields = orders.entryFields(fill);
  assert.equal(fields.exchange, 'MCX');
  assert.equal(fields.product, 'MIS');
  assert.equal(fields.quantity, '1');
  assert.equal(fields.tradingsymbol, 'CRUDEOILM26NOVFUT');
  assert.equal(orders.confirmOk({ confirm: true }), true);
  assert.equal(orders.confirmOk({ confirm: false }), false);
});

test('option premium dip does not scratch while the Crude Mini future is still in the trade', () => {
  const fill = { side: 'L', entry: 120, stop: 100, target: 145, futEntry: 7618 };
  const hold = scan.decideExit({
    fill,
    lastPx: 108,
    futLast: 7622,
    now: istAt('2026-12-10', '15:00'),
  });
  assert.equal(hold.action, 'hold');
  const optionTp = scan.decideExit({
    fill,
    lastPx: 146,
    futLast: 7622,
    now: istAt('2026-12-10', '15:00'),
  });
  assert.equal(optionTp.action, 'flatten');
  assert.equal(optionTp.reason, 'TARGET');
  const tp = scan.decideExit({
    fill,
    lastPx: 108,
    futLast: 7645,
    now: istAt('2026-12-10', '15:00'),
  });
  assert.equal(tp.action, 'flatten');
  assert.equal(tp.reason, 'TARGET');
  const scratch = scan.decideExit({
    fill,
    lastPx: 130,
    futLast: 7605,
    now: istAt('2026-12-10', '15:00'),
  });
  assert.equal(scratch.action, 'flatten');
  assert.equal(scratch.reason, 'SCRATCH');
});

test('store stays disarmed across a new IST day and keeps the week net', () => {
  fs.rmSync(process.env.CRUDE_LIVE_STATE, { force: true });
  const monday = istAt('2026-10-19', '10:00');
  let state = store.load(monday);
  assert.equal(state.enabled, false);
  state.enabled = true;
  state.weekNetPts = 40;
  state.dayNetPts = 40;
  store.save(state);
  const tuesday = istAt('2026-10-20', '09:00');
  const next = store.load(tuesday);
  assert.equal(next.enabled, true);
  assert.equal(next.weekNetPts, 40);
  assert.equal(next.dayNetPts, 0);
  assert.equal(next.weekMonday, '2026-10-19');
  assert.equal(store.publicView(next).liveOrders, true);
  assert.equal(store.publicView(next).guaranteed, false);
});

test('public view reports last Kite equity and commodity cash', () => {
  fs.rmSync(process.env.CRUDE_LIVE_STATE, { force: true });
  const state = store.load(istAt('2026-11-02', '12:00'));
  state.funds = {
    equityCash: 14085,
    commodityCash: 0,
    equityNet: 14085,
    commodityNet: 0,
    fetchedAt: '2026-11-02T06:35:00.000Z',
  };
  store.save(state);
  const view = store.publicView(store.load(istAt('2026-11-02', '12:00')));
  assert.equal(view.funds.equityCash, 14085);
  assert.equal(view.funds.commodityCash, 0);
});

test('live money start needs the confirm checkbox and stop reports liveOrders false', async () => {
  fs.rmSync(process.env.CRUDE_LIVE_STATE, { force: true });
  const app = express();
  app.use(express.json());
  const router = createCrudeLiveRouter({
    auth: {
      requireSiteUser: (req, _res, next) => {
        req.user = { id: 'owner-1', username: 'Devil', role: 'owner', modules: ['crude'] };
        next();
      },
      requireModule: () => (_req, _res, next) => next(),
    },
  });
  app.use('/crude-live', router);
  const server = await new Promise((resolve) => {
    const s = http.createServer(app).listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const health = await fetch(`${base}/crude-live/health`);
    const healthBody = await health.json();
    assert.equal(health.status, 200);
    assert.equal(healthBody.liveOrders, false);
    assert.equal(healthBody.dna.entryStart, '10:00');

    const status = await fetch(`${base}/crude-live/status`);
    const statusBody = await status.json();
    assert.equal(status.status, 200);
    assert.equal(statusBody.liveOrders, false);
    assert.equal(statusBody.money.enabled, false);

    const bad = await fetch(`${base}/crude-live/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: false }),
    });
    assert.equal(bad.status, 400);

    const noKite = await fetch(`${base}/crude-live/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    });
    assert.equal(noKite.status, 400);

    const start = await fetch(`${base}/crude-live/start`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-kite-authorization': 'token key:secret',
      },
      body: JSON.stringify({ confirm: true }),
    });
    const startBody = await start.json();
    assert.equal(start.status, 200);
    assert.equal(startBody.liveOrders, true);
    assert.match(startBody.money.lastMessage, /10:00–23:00|next contract/i);

    const stop = await fetch(`${base}/crude-live/stop`, { method: 'POST' });
    const stopBody = await stop.json();
    assert.equal(stop.status, 200);
    assert.equal(stopBody.liveOrders, false);
    assert.equal(stopBody.money.enabled, false);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
