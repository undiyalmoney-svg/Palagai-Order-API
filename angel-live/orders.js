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

function exitFields(option) {
  if (!option?.tradingSymbol || !option?.symboltoken) return null;
  return {
    variety: 'NORMAL',
    tradingsymbol: option.tradingSymbol,
    symboltoken: String(option.symboltoken),
    transactiontype: 'SELL',
    exchange: 'MCX',
    ordertype: 'MARKET',
    producttype: 'INTRADAY',
    duration: 'DAY',
    price: '0',
    quantity: String(qtyOf()),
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

module.exports = {
  qtyOf,
  entryFields,
  slFields,
  exitFields,
  orderIdOf,
  signedQty,
  OPTION_LOT,
  CHARGE_RS,
  TYPICAL_PREM,
  optionCostRs,
  cashFromRms,
  cashCovers,
};
