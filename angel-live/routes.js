'use strict';

const express = require('express');
const siteAuth = require('../auth/auth.middleware');
const angelStore = require('../angel/store');
const store = require('./store');
const worker = require('./worker');
const orders = require('./orders');
const { DNA, ENGINE_VERSION } = require('../crude-live/dna');

function connected(id) {
  const acc = angelStore.load().accounts[id === 'wife' ? 'wife' : 'mine'];
  return !!(acc?.jwtToken && acc?.apiKey);
}

function createAngelLiveRouter(opts = {}) {
  const { requireSiteUser } = opts.auth || siteAuth;
  const router = express.Router();

  router.get('/health', (_req, res) => {
    const state = store.load();
    res.json({
      status: 'ok',
      module: 'angel-live',
      broker: 'angel',
      liveOrders: state.enabled === true,
      engineVersion: ENGINE_VERSION,
    });
  });

  router.get('/status', requireSiteUser, (_req, res) => {
    const money = store.publicView();
    res.json({
      status: 'ok',
      liveOrders: money.enabled === true,
      broker: 'angel',
      engineVersion: ENGINE_VERSION,
      dna: DNA,
      money,
    });
  });

  router.post('/start', requireSiteUser, async (req, res, next) => {
    try {
      const body = req.body || {};
      if (body.confirm !== true) {
        res.status(400).json({
          status: 'error',
          liveOrders: false,
          broker: 'angel',
          message: 'Tick the box to place real Angel One MIS on Crude Mini CE/PE. No Kite.',
        });
        return;
      }
      const accountId = body.accountId === 'wife' ? 'wife' : 'mine';
      if (!connected(accountId) && !connected(accountId === 'wife' ? 'mine' : 'wife')) {
        res.status(400).json({
          status: 'error',
          liveOrders: false,
          broker: 'angel',
          message: 'Connect Angel One and enter TOTP first. No Kite.',
        });
        return;
      }
      const state = store.load();
      state.enabled = true;
      state.liveOrders = true;
      state.lots = orders.lotsOf(body.lots);
      state.accountId = connected(accountId) ? accountId : accountId === 'wife' ? 'mine' : 'wife';
      state.lastError = null;
      state.lastMessage = `Live Angel One armed. Scout / Skeptic / Judge on ${orders.buyLabel(state.lots)}. No Kite.`;
      store.save(state);
      await worker.kick();
      const money = store.publicView(store.load());
      const issue = String(money.lastError || '').trim();
      res.status(issue ? 409 : 200).json({
        status: issue ? 'error' : 'ok',
        liveOrders: money.enabled === true,
        broker: 'angel',
        engineVersion: ENGINE_VERSION,
        dna: DNA,
        message: issue || money.lastMessage,
        money,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/lots', requireSiteUser, (req, res) => {
    const state = store.load();
    state.lots = orders.lotsOf(req.body?.lots);
    store.save(state);
    const money = store.publicView(state);
    res.json({
      status: 'ok',
      liveOrders: money.enabled === true,
      broker: 'angel',
      engineVersion: ENGINE_VERSION,
      money,
    });
  });

  router.post('/stop', requireSiteUser, async (_req, res, next) => {
    try {
      const money = await worker.stopLive();
      res.json({
        status: 'ok',
        liveOrders: false,
        broker: 'angel',
        engineVersion: ENGINE_VERSION,
        dna: DNA,
        money,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { createAngelLiveRouter };
