/**
 * Zerodha-style NSE F&O option round-trip charges (buy then sell).
 * Port of palagai option-charges.util.ts. Slippage is not included.
 */
'use strict';

const BROKERAGE_ROUND_TRIP_RS = 40;
const NSE = { tax: 0.0015, txn: 0.0003553, stamp: 0.00003 };

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function optionChargeBreakdown(buyPremium, sellPremium, qty) {
  const zero = {
    brokerage: 0,
    sttCtt: 0,
    exchangeTxn: 0,
    sebi: 0,
    stamp: 0,
    ipft: 0,
    gst: 0,
    total: 0,
  };
  if (!(qty > 0) || !(buyPremium > 0) || !(sellPremium >= 0)) return zero;
  const buyVal = buyPremium * qty;
  const sellVal = sellPremium * qty;
  const turnover = buyVal + sellVal;
  const brokerage = BROKERAGE_ROUND_TRIP_RS;
  const sttCtt = NSE.tax * sellVal;
  const exchangeTxn = NSE.txn * turnover;
  const sebi = (10 * turnover) / 1e7;
  const stamp = NSE.stamp * buyVal;
  const ipft = (0.01 * turnover) / 1e7;
  const gst = 0.18 * (brokerage + exchangeTxn + sebi);
  const total = brokerage + sttCtt + exchangeTxn + sebi + stamp + ipft + gst;
  return {
    brokerage: round2(brokerage),
    sttCtt: round2(sttCtt),
    exchangeTxn: round2(exchangeTxn),
    sebi: round2(sebi),
    stamp: round2(stamp),
    ipft: round2(ipft),
    gst: round2(gst),
    total: round2(total),
  };
}

function optionRoundTripCharges(buyPremium, sellPremium, qty) {
  return optionChargeBreakdown(buyPremium, sellPremium, qty).total;
}

function twoLegRoundTripCharges(ceBuy, ceSell, peBuy, peSell, qty) {
  return round2(
    optionRoundTripCharges(ceBuy, ceSell, qty) + optionRoundTripCharges(peBuy, peSell, qty),
  );
}

module.exports = {
  optionChargeBreakdown,
  optionRoundTripCharges,
  twoLegRoundTripCharges,
  BROKERAGE_ROUND_TRIP_RS,
};
