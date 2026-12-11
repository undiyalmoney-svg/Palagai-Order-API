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
  OPTION_LOT,
  MAX_LOTS,
  CHARGE_RS,
  TYPICAL_PREM,
  optionCostRs,
  cashFromRms,
  cashCovers,
};
