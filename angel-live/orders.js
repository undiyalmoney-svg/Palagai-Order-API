'use strict';

const { randomUUID } = require('crypto');

/** Crude Mini CE/PE. 1 lot = 10 barrels. Empty / invalid lots → 1. Never the future. */
const OPTION_LOT = 10;
const CHARGE_RS = 50;
const TYPICAL_PREM = 150;
const MAX_LOTS = 20;

function lotsOf(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(MAX_LOTS, Math.floor(n));
}

function qtyOf(lots) {
  return lotsOf(lots) * OPTION_LOT;
}

function lotsFromQty(units) {
  const q = Math.abs(Number(units) || 0);
  if (!(q > 0)) return 1;
  return Math.max(1, Math.round(q / OPTION_LOT));
}

function buyLabel(lots) {
  const n = lotsOf(lots);
  return n === 1 ? '1 lot CE/PE' : `${n} lots CE/PE`;
}

function optionCostRs(prem = TYPICAL_PREM, lots) {
  const p = Number(prem);
  if (!(p > 0)) return 0;
  const n = lotsOf(lots);
  return Math.round(p * qtyOf(n) + CHARGE_RS * n);
}

function cashFromRms(rms) {
  const n = Number(rms?.availablecash ?? rms?.availableCash ?? rms?.net);
  return Number.isFinite(n) ? n : null;
}

function cashCovers(cashRs, prem = TYPICAL_PREM, lots) {
  if (cashRs == null || cashRs === '') return true;
  const cash = Number(cashRs);
  if (!Number.isFinite(cash)) return true;
  return cash >= optionCostRs(prem, lots);
}

function entryFields(option, lots) {
  if (!option?.tradingSymbol || !option?.symboltoken) return null;
  return {
    variety: 'NORMAL',
    tradingsymbol: option.tradingSymbol,
    symboltoken: String(option.symboltoken),
    transactiontype: 'BUY',
    exchange: 'MCX',
    ordertype: 'MARKET',
    producttype: 'INTRADAY',
    duration: 'DAY',
    price: '0',
    quantity: String(qtyOf(lots)),
    uniqueorderid: randomUUID(),
  };
}

function slFields(option, stop, lots) {
  const trig = Number(stop);
  if (!option?.tradingSymbol || !option?.symboltoken || !(trig > 0)) return null;
  return {
    variety: 'STOPLOSS',
    tradingsymbol: option.tradingSymbol,
    symboltoken: String(option.symboltoken),
    transactiontype: 'SELL',
    exchange: 'MCX',
    ordertype: 'STOPLOSS_MARKET',
    producttype: 'INTRADAY',
    duration: 'DAY',
    price: '0',
    triggerprice: String(Math.round(trig * 100) / 100),
    quantity: String(qtyOf(lots)),
    uniqueorderid: randomUUID(),
  };
}

function tickPx(px) {
  const n = Number(px);
  if (!(n > 0)) return null;
  return (Math.round(n * 10) / 10).toFixed(1);
}

function exitFields(option, lastPx, lots) {
  if (!option?.tradingSymbol || !option?.symboltoken) return null;
  const px = tickPx(Math.max(1, Number(lastPx) - 1));
  const limit = !!px;
  return {
    variety: 'NORMAL',
    tradingsymbol: option.tradingSymbol,
    symboltoken: String(option.symboltoken),
    transactiontype: 'SELL',
    exchange: 'MCX',
    ordertype: limit ? 'LIMIT' : 'MARKET',
    producttype: 'INTRADAY',
    duration: 'DAY',
    price: limit ? px : '0',
    quantity: String(qtyOf(lots)),
    squareoff: '1',
    stoploss: '0',
    uniqueorderid: randomUUID(),
  };
}

function orderIdOf(body) {
  return String(body?.uniqueorderid || body?.orderid || body?.orderId || '').trim() || null;
}

function signedQty(positions, symbol) {
  const want = String(symbol || '').toUpperCase();
  for (const pos of positions || []) {
    if (String(pos.tradingsymbol || pos.tradingSymbol || '').toUpperCase() !== want) continue;
    const qty = Number(pos.netqty || pos.netQty || pos.quantity);
    if (qty) return qty;
  }
  return 0;
}

function openCrudeOptions(positions, extra = {}) {
  const out = [];
  const futEntry = Number(extra.futEntry);
  for (const pos of positions || []) {
    const symbol = String(pos.tradingsymbol || pos.tradingSymbol || '');
    if (!/CRUDEOILM/i.test(symbol) || !/(CE|PE)$/i.test(symbol)) continue;
    const qty = Number(pos.netqty || pos.netQty || pos.quantity);
    if (!qty) continue;
    const entry = Number(pos.avgnetprice || pos.buyavgprice || pos.avgPrice || pos.netprice);
    if (!(entry > 0)) continue;
    out.push({
      instrument: symbol,
      symboltoken: String(pos.symboltoken || ''),
      exchange: 'MCX',
      side: /PE$/i.test(symbol) ? 'S' : 'L',
      qty: lotsFromQty(qty),
      entry,
      stop: Math.max(1, entry - 20),
      target: entry + 25,
      futEntry: futEntry > 0 ? futEntry : null,
      rule: extra.rule || null,
      broker: 'angel',
      adopted: true,
    });
  }
  return out;
}

const MCX_OPT = { tax: 0.0005, txn: 0.000418, stamp: 0.00003 };

function round2(n) {
  const x = Number(n);
  return Math.round(x * 100 + (x >= 0 ? 1e-6 : -1e-6)) / 100;
}

function ticketCharges(buyPrem, sellPrem, units, orderCount) {
  const qty = Math.abs(Number(units) || 0);
  const buy = Number(buyPrem);
  const sell = Number(sellPrem);
  if (!(qty > 0) || !(buy > 0)) {
    return {
      brokerage: 0,
      gst: 0,
      ctt: 0,
      mcx: 0,
      sebi: 0,
      stamp: 0,
      total: 0,
      gross: 0,
      net: 0,
      orders: 0,
    };
  }
  const closed = sell > 0;
  const buyVal = buy * qty;
  const sellVal = closed ? sell * qty : 0;
  const turn = buyVal + sellVal;
  const nOrd = Math.max(closed ? 2 : 1, Number(orderCount) || 0);
  const brokerage = 20 * nOrd;
  const ctt = MCX_OPT.tax * sellVal;
  const mcx = MCX_OPT.txn * turn;
  const sebi = (10 * turn) / 1e7;
  const stamp = MCX_OPT.stamp * buyVal;
  const gst = 0.18 * (brokerage + mcx + sebi);
  const total = round2(brokerage + ctt + mcx + sebi + stamp + gst);
  const gross = closed ? round2((sell - buy) * qty) : 0;
  return {
    brokerage: round2(brokerage),
    gst: round2(gst),
    ctt: round2(ctt),
    mcx: round2(mcx),
    sebi: round2(sebi),
    stamp: round2(stamp),
    total,
    gross,
    net: round2(gross - total),
    orders: nOrd,
  };
}

function fillQty(row) {
  return Math.abs(Number(row.fillsize || row.quantity || row.filledshares || row.qty) || 0);
}

function fillPx(row) {
  return Number(row.fillprice || row.fillPrice || row.averageprice || row.avgPrice || row.price);
}

function ticketOf(instrument, buy, sell, qty, orderCount, open) {
  const lots = lotsFromQty(qty);
  const fees = ticketCharges(buy, sell, qty, orderCount);
  return {
    instrument,
    lots,
    qty,
    buy,
    sell: open ? null : sell,
    open,
    orders: fees.orders,
    gross: open ? 0 : fees.gross,
    charges: fees.total,
    net: open ? null : fees.net,
    brokerage: fees.brokerage,
    gst: fees.gst,
    ctt: fees.ctt,
    mcx: fees.mcx,
    sebi: fees.sebi,
    stamp: fees.stamp,
  };
}

function ticketsNetRs(tickets) {
  return round2(
    (tickets || [])
      .filter((t) => t && t.open !== true && t.net != null)
      .reduce((s, t) => s + Number(t.net || 0), 0),
  );
}

function ticketsFromTrades(rows) {
  const events = [];
  for (const row of rows || []) {
    const instrument = String(row.tradingsymbol || row.tradingSymbol || '');
    if (!/CRUDEOILM/i.test(instrument) || !/(CE|PE)$/i.test(instrument)) continue;
    const side = String(row.transactiontype || row.transactionType || '').toUpperCase();
    const px = fillPx(row);
    const q = fillQty(row);
    if (!(px > 0) || !(q > 0) || (side !== 'BUY' && side !== 'SELL')) continue;
    events.push({
      instrument,
      side,
      px,
      q,
      oid: row.orderid || row.orderId || row.fillid,
      time: String(row.filltime || row.fillTime || ''),
    });
  }
  events.sort((a, b) => String(a.time).localeCompare(String(b.time)));
  const books = new Map();
  for (const ev of events) {
    const cur = books.get(ev.instrument) || { queue: [], closed: [] };
    if (ev.side === 'BUY') {
      cur.queue.push({ px: ev.px, q: ev.q, oid: ev.oid });
    } else {
      let left = ev.q;
      while (left > 0 && cur.queue.length) {
        const front = cur.queue[0];
        const take = Math.min(front.q, left);
        cur.closed.push({
          buy: front.px,
          sell: ev.px,
          qty: take,
          orders: [front.oid, ev.oid].filter(Boolean).map(String),
        });
        front.q = round2(front.q - take);
        left = round2(left - take);
        if (front.q <= 0) cur.queue.shift();
      }
    }
    books.set(ev.instrument, cur);
  }
  const tickets = [];
  for (const [instrument, cur] of books) {
    if (cur.closed.length) {
      let buyVal = 0;
      let sellVal = 0;
      let qty = 0;
      const orders = new Set();
      for (const c of cur.closed) {
        buyVal += c.buy * c.qty;
        sellVal += c.sell * c.qty;
        qty += c.qty;
        for (const oid of c.orders) orders.add(oid);
      }
      tickets.push(ticketOf(instrument, round2(buyVal / qty), round2(sellVal / qty), qty, orders.size, false));
    }
    if (cur.queue.length) {
      let buyVal = 0;
      let qty = 0;
      const orders = new Set();
      for (const o of cur.queue) {
        buyVal += o.px * o.q;
        qty += o.q;
        if (o.oid) orders.add(String(o.oid));
      }
      tickets.push(ticketOf(instrument, round2(buyVal / qty), 0, qty, orders.size, true));
    }
  }
  return tickets.sort((a, b) => {
    const bySym = String(a.instrument).localeCompare(String(b.instrument));
    if (bySym) return bySym;
    if (a.open === b.open) return 0;
    return a.open ? 1 : -1;
  });
}

module.exports = {
  qtyOf,
  lotsOf,
  lotsFromQty,
  buyLabel,
  entryFields,
  slFields,
  exitFields,
  orderIdOf,
  signedQty,
  openCrudeOptions,
  ticketsFromTrades,
  ticketsNetRs,
  ticketCharges,
  OPTION_LOT,
  MAX_LOTS,
  CHARGE_RS,
  TYPICAL_PREM,
  optionCostRs,
  cashFromRms,
  cashCovers,
};
