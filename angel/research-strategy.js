/**
 * Standing paper rule the research worker learns from the tape.
 * Chop + charges-eat both-sides → stand down. Never live-trade.
 */
'use strict';

const CHOP_RULE =
  'If the next hour is chop and call+put ideas lose after brokerage, stand down. Do not paper new stocks, options, straddles or strangles. Wait for a ranked pass after charges. Not a guaranteed live profit.';

function isChopStandDown(lab) {
  return lab?.marketMove?.side === 'chop' && !(lab.pass || []).length;
}

function learnChopStrategy(lab, mtm, now) {
  if (!isChopStandDown(lab)) return null;
  const pnl = Number(mtm?.profitRs);
  const bit = Number.isFinite(pnl) ? ` Paper ${pnl < 0 ? 'loss' : 'net'} ₹${pnl}.` : '';
  return {
    id: 'stand-down-chop',
    rule: CHOP_RULE,
    why: `Charges eat both-sides in chop.${bit} Live trade is not allowed.`,
    learnedAt: new Date(now || Date.now()).toISOString(),
  };
}

function describeStrategy(strategy, lab) {
  if (isChopStandDown(lab) || strategy?.id === 'stand-down-chop') {
    return `${lab?.marketMove?.text || ''} Strategy: ${strategy?.rule || CHOP_RULE}`.trim();
  }
  return '';
}

module.exports = {
  CHOP_RULE,
  isChopStandDown,
  learnChopStrategy,
  describeStrategy,
};
