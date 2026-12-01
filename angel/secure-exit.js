'use strict';

const COVERED_PRODUCT = new Set(['INTRADAY', 'BO', 'CARRYFORWARD']);
const FNO_EXCH = new Set(['NFO', 'BFO', 'MCX', 'CDS', 'NCO', 'NDEX']);
const CASH_EXCH = new Set(['NSE', 'BSE']);

function money(v) {
  if (v == null || v === '') return 0;
  const n = Number(String(v).replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

function productOf(row) {
  return String(row?.producttype || row?.product || '').trim().toUpperCase();
}

function covered(row) {
  const p = productOf(row);
  if (!COVERED_PRODUCT.has(p) || p === 'DELIVERY' || p === 'MARGIN') return false;
  const ex = String(row?.exchange || '').trim().toUpperCase();
  if (FNO_EXCH.has(ex)) return true;
  if (CASH_EXCH.has(ex)) return p === 'INTRADAY' || p === 'BO';
  return p === 'CARRYFORWARD';
}

function positionRows(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.net)) return data.net;
  return [];
}

function pnlOf(row) {
  if (row?.pnl != null && row.pnl !== '') return money(row.pnl);
  const hasSplit =
    row?.realised != null ||
    row?.realized != null ||
    row?.unrealised != null ||
    row?.unrealized != null;
  if (hasSplit) {
    return money(row.realised ?? row.realized) + money(row.unrealised ?? row.unrealized);
  }
  const netqty = money(row?.netqty);
  const ltp = money(row?.ltp);
  return money(row?.sellamount) - money(row?.buyamount) + ltp * netqty;
}

function bookPnl(rows) {
  return (rows || []).filter(covered).reduce((sum, row) => sum + pnlOf(row), 0);
}

function shouldFire(pnl, lossRs, gainRs) {
  const loss = Number(lossRs) > 0 ? Number(lossRs) : 0;
  const gain = Number(gainRs) > 0 ? Number(gainRs) : 0;
  if (loss > 0 && pnl <= -loss) return 'loss';
  if (gain > 0 && pnl >= gain) return 'gain';
  return null;
}

function openPosition(row) {
  return covered(row) && money(row?.netqty) !== 0;
}

function exitFromPosition(row) {
  const netqty = Math.trunc(money(row?.netqty));
  if (!netqty) return null;
  const product = productOf(row) === 'BO' ? 'INTRADAY' : productOf(row) || 'INTRADAY';
  return {
    variety: 'NORMAL',
    tradingsymbol: String(row.tradingsymbol || '').trim(),
    symboltoken: String(row.symboltoken || '').trim(),
    exchange: String(row.exchange || '').trim(),
    transactiontype: netqty > 0 ? 'SELL' : 'BUY',
    ordertype: 'MARKET',
    producttype: product,
    duration: 'DAY',
    price: '0',
    quantity: String(Math.abs(netqty)),
    ordertag: 'PALAGAI_SE',
  };
}

function isOpenOrder(row) {
  const st = String(row?.status || row?.orderstatus || '')
    .toLowerCase()
    .replace(/[\s_]/g, '');
  if (!st || /complete|filled|cancelled|canceled|rejected|expired/.test(st)) return false;
  return /open|pending|trigger|modify/.test(st);
}

function cancelSpec(row) {
  const variety = String(row?.variety || 'NORMAL').toUpperCase();
  const parent = String(row?.parentorderid || '').trim();
  const orderid = variety === 'ROBO' && parent ? parent : String(row?.orderid || '').trim();
  if (!orderid) return null;
  return { variety: variety || 'NORMAL', orderid };
}

function cancelsForPositions(orders, positions) {
  const symbols = new Set(
    (positions || []).filter(openPosition).map((row) => String(row.tradingsymbol || '').trim()).filter(Boolean),
  );
  const seen = new Set();
  const out = [];
  for (const row of orders || []) {
    if (!isOpenOrder(row)) continue;
    const sym = String(row.tradingsymbol || '').trim();
    if (!symbols.has(sym)) continue;
    const spec = cancelSpec(row);
    if (!spec || seen.has(`${spec.variety}:${spec.orderid}`)) continue;
    seen.add(`${spec.variety}:${spec.orderid}`);
    out.push(spec);
  }
  return out;
}

module.exports = {
  covered,
  positionRows,
  pnlOf,
  bookPnl,
  shouldFire,
  openPosition,
  exitFromPosition,
  isOpenOrder,
  cancelSpec,
  cancelsForPositions,
};
