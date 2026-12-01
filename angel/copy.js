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

function roboFromFill(row, opts = {}) {
  const qty = qtyOf(row, opts.qtyMult);
  const stopRs = Number(opts.stopRs) > 0 ? Number(opts.stopRs) : 750;
  const targetRs = Number(opts.targetRs) > 0 ? Number(opts.targetRs) : 750;
  const side = String(row.transactiontype || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
  return {
    variety: 'ROBO',
    tradingsymbol: String(row.tradingsymbol || '').trim(),
    symboltoken: String(row.symboltoken || '').trim(),
    transactiontype: side,
    exchange: String(row.exchange || 'NFO').trim(),
    ordertype: 'MARKET',
    producttype: 'BO',
    duration: 'DAY',
    price: '0',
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
    ordertype: 'MARKET',
    producttype: String(row.producttype || 'INTRADAY').toUpperCase() === 'BO' ? 'INTRADAY' : String(row.producttype || 'INTRADAY'),
    duration: 'DAY',
    price: '0',
    quantity: robo.quantity,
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

module.exports = { ptsFor, fillKey, isFilled, qtyOf, roboFromFill, marketFromFill, gttOcoFromFill };
