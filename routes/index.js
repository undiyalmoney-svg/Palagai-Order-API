const express = require('express');
const { asyncHandler } = require('../utils/asyncHandler');
const ctrl = require('../controllers/kiteOrders.controller');
const pnlRoutes = require('../pnl/pnl.routes');
const authRoutes = require('../auth/auth.routes');
const { getMomentumRouter } = require('../momentum/instance');
const { getResearchService } = require('../research/instance');
const { createResearchRouter } = require('../research/api/routes');
const { createSlBuddyRouter } = require('../sl-buddy/routes');
const { getHeatmapRouter } = require('../heatmap/instance');
const { getMarketDeskRouter } = require('../market-desk/instance');
const { createOrbBacktestRouter } = require('../orb-backtest/routes');
const { createDailyProfitRouter } = require('../daily-profit/routes');
const { createCrudeLiveRouter } = require('../crude-live/routes');
const { createAngelLiveRouter } = require('../angel-live/routes');
const { createEodDeskRouter } = require('../eod-desk/routes');
const { createStoryShopRouter } = require('../story-shop/routes');

const router = express.Router();

/**
 * Same path shapes as Kite Connect / existing Palagai proxy:
 * UNCHANGED — do not alter these handlers.
 */
const kiteRouter = express.Router();

kiteRouter.get('/health', ctrl.health);
kiteRouter.post('/orders/:variety', asyncHandler(ctrl.placeOrder));
kiteRouter.put('/orders/:variety/:orderId', asyncHandler(ctrl.modifyOrder));
kiteRouter.delete('/orders/:variety/:orderId', asyncHandler(ctrl.cancelOrder));
kiteRouter.get('/orders', asyncHandler(ctrl.getOrders));
kiteRouter.get('/orders/:orderId/trades', asyncHandler(ctrl.getOrderTrades));
kiteRouter.get('/orders/:orderId', asyncHandler(ctrl.getOrderHistory));
kiteRouter.get('/trades', asyncHandler(ctrl.getTrades));
kiteRouter.get('/portfolio/positions', asyncHandler(ctrl.getPositions));

router.use('/api/kite', kiteRouter);
router.get('/health', ctrl.health);

router.use('/auth', authRoutes);
router.use('/pnl', pnlRoutes);
router.use('/momentum', (req, res, next) => getMomentumRouter()(req, res, next));

let researchRouter = null;
function researchHandler(req, res, next) {
  if (!researchRouter) researchRouter = createResearchRouter(getResearchService());
  return researchRouter(req, res, next);
}
router.use('/research', researchHandler);

let slBuddyRouter = null;
function slBuddyHandler(req, res, next) {
  if (!slBuddyRouter) slBuddyRouter = createSlBuddyRouter();
  return slBuddyRouter(req, res, next);
}
router.use('/sl-buddy', slBuddyHandler);

let heatmapRouter = null;
function heatmapHandler(req, res, next) {
  if (!heatmapRouter) heatmapRouter = getHeatmapRouter();
  return heatmapRouter(req, res, next);
}
router.use('/heatmap', heatmapHandler);

let marketDeskRouter = null;
function marketDeskHandler(req, res, next) {
  if (!marketDeskRouter) marketDeskRouter = getMarketDeskRouter();
  return marketDeskRouter(req, res, next);
}
router.use('/market-desk', marketDeskHandler);

let orbBacktestRouter = null;
function orbBacktestHandler(req, res, next) {
  if (!orbBacktestRouter) orbBacktestRouter = createOrbBacktestRouter();
  return orbBacktestRouter(req, res, next);
}
router.use('/orb-backtest', orbBacktestHandler);

let dailyProfitRouter = null;
function dailyProfitHandler(req, res, next) {
  if (!dailyProfitRouter) dailyProfitRouter = createDailyProfitRouter();
  return dailyProfitRouter(req, res, next);
}
router.use('/daily-profit', dailyProfitHandler);

let crudeLiveRouter = null;
function crudeLiveHandler(req, res, next) {
  if (!crudeLiveRouter) crudeLiveRouter = createCrudeLiveRouter();
  return crudeLiveRouter(req, res, next);
}
router.use('/crude-live', crudeLiveHandler);

let angelLiveRouter = null;
function angelLiveHandler(req, res, next) {
  if (!angelLiveRouter) angelLiveRouter = createAngelLiveRouter();
  return angelLiveRouter(req, res, next);
}
router.use('/angel-live', angelLiveHandler);

let eodDeskRouter = null;
function eodDeskHandler(req, res, next) {
  if (!eodDeskRouter) eodDeskRouter = createEodDeskRouter();
  return eodDeskRouter(req, res, next);
}
router.use('/eod-desk', eodDeskHandler);

let storyShopRouter = null;
function storyShopHandler(req, res, next) {
  if (!storyShopRouter) storyShopRouter = createStoryShopRouter();
  return storyShopRouter(req, res, next);
}
router.use('/shop', storyShopHandler);

module.exports = router;
