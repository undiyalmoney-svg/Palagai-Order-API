/**
 * Standing paper rule: find a setup that still pays after brokerage.
 * Chop kills both-sides. Keep hunting a directional name. Never sit dump. Never live-trade.
 */
'use strict';

const HUNT_RULE =
  'If the next hour is chop, skip call+put — charges eat both-sides. Keep hunting a directional stock or option that still pays after brokerage. Do not sit dump. Not a guaranteed live profit.';

function skipBothSidesInChop(lab) {
  return lab?.marketMove?.side === 'chop' && !(lab.pass || []).length;
}

function learnHuntStrategy(lab, mtm, now) {
  if (!skipBothSidesInChop(lab)) return null;
  const pnl = Number(mtm?.profitRs);
  const bit = Number.isFinite(pnl) ? ` Paper ${pnl < 0 ? 'loss' : 'net'} ₹${pnl}.` : '';
  return {
    id: 'hunt-directional-chop',
    rule: HUNT_RULE,
    why: `Both-sides failed after charges in chop.${bit} Hunt directional. Live trade is not allowed.`,
    learnedAt: new Date(now || Date.now()).toISOString(),
  };
}

function describeStrategy(strategy, lab) {
  if (skipBothSidesInChop(lab)) {
    return `${lab?.marketMove?.text || ''} Strategy: ${strategy?.rule || HUNT_RULE}`.trim();
  }
  return '';
}

module.exports = {
  HUNT_RULE,
  CHOP_RULE: HUNT_RULE,
  skipBothSidesInChop,
  isChopStandDown: skipBothSidesInChop,
  learnHuntStrategy,
  learnChopStrategy: learnHuntStrategy,
  describeStrategy,
};
