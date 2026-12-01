'use strict';

function ptsFor(rs, qty) {
  const n = Math.max(1, Math.floor(Number(qty) || 0));
  const rupees = Number(rs) > 0 ? Number(rs) : 750;
  return Math.max(0.05, Math.round((rupees / n) * 100) / 100);
}

function fillKey(row) {
  const order = String(row?.orderid || row?.uniqueorderid || '').trim();
  const fill = String(row?.fillid || row?.tradeid || row?.filltime || '').trim();
  const sym = String(row?.tradingsymbol || '').trim();
  if (!order && !fill) return '';
  return `${order}:${fill}:${sym}`;
}

function isFilled(row) {
  const st = String(row?.status || row?.orderstatus || 'complete').toLowerCase();
  return st === 'complete' || st === 'filled' || Number(row?.fillprice || row?.averageprice) > 0;
}

function qtyOf(row, mult) {
  const q = Math.floor(Number(row?.quantity || row?.filledshares || 0));
  const m = Number(mult) > 0 ? Number(mult) : 1;
  return Math.max(1, Math.round(q * m));
}

function entryPrice(row) {
  const n = Number(row?.fillprice || row?.averageprice || row?.price || 0);
  return n > 0 ? Math.round(n * 100) / 100 : 0;
}

function isLimitEntry(row) {
  return String(row?.ordertype || '').toUpperCase() === 'LIMIT';
}

function roboFromFill(row, opts = {}) {
  const qty = qtyOf(row, opts.qtyMult);
  const stopRs = Number(opts.stopRs) > 0 ? Number(opts.stopRs) : 750;
  const targetRs = Number(opts.targetRs) > 0 ? Number(opts.targetRs) : 750;
  const side = String(row.transactiontype || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
  const px = entryPrice(row);
  const limit = isLimitEntry(row) && px > 0;
  return {
    variety: 'ROBO',
    tradingsymbol: String(row.tradingsymbol || '').trim(),
    symboltoken: String(row.symboltoken || '').trim(),
    transactiontype: side,
    exchange: String(row.exchange || 'NFO').trim(),
    ordertype: limit ? 'LIMIT' : 'MARKET',
    producttype: 'BO',
    duration: 'DAY',
    price: limit ? String(px) : '0',
    quantity: String(qty),
    squareoff: String(ptsFor(targetRs, qty)),
    stoploss: String(ptsFor(stopRs, qty)),
    trailingStopLoss: '0',
    ordertag: 'PALAGAI_COPY',
  };
}

function marketFromFill(row, opts = {}) {
  const robo = roboFromFill(row, opts);
  return {
    variety: 'NORMAL',
    tradingsymbol: robo.tradingsymbol,
    symboltoken: robo.symboltoken,
    transactiontype: robo.transactiontype,
    exchange: robo.exchange,
    ordertype: robo.ordertype,
    producttype: String(row.producttype || 'INTRADAY').toUpperCase() === 'BO' ? 'INTRADAY' : String(row.producttype || 'INTRADAY'),
    duration: 'DAY',
    price: robo.price,
    quantity: robo.quantity,
    ordertag: 'PALAGAI_COPY',
  };
}

function orderKey(row) {
  const id = String(row?.orderid || row?.uniqueorderid || '').trim();
  return id ? `order:${id}` : '';
}

function triggerPrice(row) {
  const n = Number(row?.triggerprice || row?.trigger_price || 0);
  return n > 0 ? n : 0;
}

function isTriggerEntry(row) {
  const v = String(row?.variety || '').toUpperCase();
  const o = String(row?.ordertype || '').toUpperCase();
  return v === 'STOPLOSS' || o.startsWith('STOPLOSS') || triggerPrice(row) > 0;
}

function isPendingEntry(row) {
  const tag = String(row?.ordertag || '');
  if (tag.startsWith('PALAGAI')) return false;
  if (String(row?.parentorderid || '').trim()) return false;
  const st = String(row?.status || row?.orderstatus || '')
    .toLowerCase()
    .replace(/[\s_]/g, '');
  if (/cancel|reject|expire|complete|filled/.test(st)) return false;
  return /open|pending|trigger|modify|aftermarket/.test(st) || st === '';
}

function isCancelled(row) {
  return /cancel/.test(String(row?.status || row?.orderstatus || '').toLowerCase());
}

function productOf(row) {
  const p = String(row?.producttype || 'INTRADAY').toUpperCase();
  return p === 'BO' ? 'INTRADAY' : p || 'INTRADAY';
}

function triggerFromOrder(row, opts = {}) {
  const qty = qtyOf(row, opts.qtyMult);
  const trig = triggerPrice(row);
  const ot = String(row?.ordertype || 'STOPLOSS_MARKET').toUpperCase();
  const ordertype = ot.includes('LIMIT') ? 'STOPLOSS_LIMIT' : 'STOPLOSS_MARKET';
  const limitPx = Number(row?.price || 0);
  return {
    variety: 'STOPLOSS',
    tradingsymbol: String(row.tradingsymbol || '').trim(),
    symboltoken: String(row.symboltoken || '').trim(),
    transactiontype: String(row.transactiontype || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
    exchange: String(row.exchange || 'NFO').trim(),
    ordertype,
    producttype: productOf(row),
    duration: 'DAY',
    price: ordertype === 'STOPLOSS_LIMIT' ? String(limitPx > 0 ? limitPx : trig) : '0',
    triggerprice: String(trig),
    quantity: String(qty),
    ordertag: 'PALAGAI_COPY',
  };
}

function gttOcoFromFill(row, fillPx, opts = {}) {
  const qty = qtyOf(row, opts.qtyMult);
  const stopRs = Number(opts.stopRs) > 0 ? Number(opts.stopRs) : 750;
  const targetRs = Number(opts.targetRs) > 0 ? Number(opts.targetRs) : 750;
  const px = Number(fillPx);
  if (!(px > 0)) return null;
  const slPts = ptsFor(stopRs, qty);
  const tpPts = ptsFor(targetRs, qty);
  const long = String(row.transactiontype || 'BUY').toUpperCase() !== 'SELL';
  const exit = long ? 'SELL' : 'BUY';
  const sl = Math.max(0.05, Math.round((long ? px - slPts : px + slPts) * 100) / 100);
  const tp = Math.max(0.05, Math.round((long ? px + tpPts : px - tpPts) * 100) / 100);
  return {
    tradingsymbol: String(row.tradingsymbol || '').trim(),
    symboltoken: String(row.symboltoken || '').trim(),
    exchange: String(row.exchange || 'NFO').trim(),
    qty,
    producttype: 'INTRADAY',
    transactiontype: exit,
    price: tp,
    triggerprice: tp,
    timeperiod: 1,
    gttType: 'OCO',
    stoplossprice: sl,
    stoplosstriggerprice: sl,
  };
}

module.exports = {
  ptsFor,
  fillKey,
  orderKey,
  isFilled,
  isTriggerEntry,
  isPendingEntry,
  isCancelled,
  isLimitEntry,
  qtyOf,
  entryPrice,
  roboFromFill,
  marketFromFill,
  triggerFromOrder,
  gttOcoFromFill,
};
