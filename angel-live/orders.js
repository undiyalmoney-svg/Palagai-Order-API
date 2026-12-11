'use strict';

const { randomUUID } = require('crypto');

/** 1 lot Crude Mini CE/PE. Lot is 10 barrels. Never the future. */
const OPTION_LOT = 10;
const CHARGE_RS = 50;
const TYPICAL_PREM = 150;

function qtyOf() {
  return OPTION_LOT;
}

function optionCostRs(prem = TYPICAL_PREM) {
  const p = Number(prem);
  if (!(p > 0)) return 0;
  return Math.round(p * OPTION_LOT + CHARGE_RS);
}

function cashFromRms(rms) {
  const n = Number(rms?.availablecash ?? rms?.availableCash ?? rms?.net);
  return Number.isFinite(n) ? n : null;
}

function cashCovers(cashRs, prem = TYPICAL_PREM) {
  if (cashRs == null || cashRs === '') return true;
  const cash = Number(cashRs);
  if (!Number.isFinite(cash)) return true;
  return cash >= optionCostRs(prem);
}

function entryFields(option) {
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
    quantity: String(qtyOf()),
    uniqueorderid: randomUUID(),
  };
}

function slFields(option, stop) {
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
    quantity: String(qtyOf()),
    uniqueorderid: randomUUID(),
  };
}

function tickPx(px) {
  const n = Number(px);
  if (!(n > 0)) return null;
  return (Math.round(n * 10) / 10).toFixed(1);
}

function exitFields(option, lastPx) {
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
    quantity: String(qtyOf()),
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
      qty: 1,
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

module.exports = {
  qtyOf,
  entryFields,
  slFields,
  exitFields,
  orderIdOf,
  signedQty,
  openCrudeOptions,
  OPTION_LOT,
  CHARGE_RS,
  TYPICAL_PREM,
  optionCostRs,
  cashFromRms,
  cashCovers,
};
