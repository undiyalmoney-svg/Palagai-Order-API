'use strict';

const express = require('express');
const siteAuth = require('../auth/auth.middleware');
const { ENGINE_VERSION } = require('./simulate');
const { BOOKS, CAPITALS } = require('./books');
const { STRATEGIES } = require('./strategies');
const { findDaily } = require('./finder');

function createEodDeskRouter(opts = {}) {
  const { requireSiteUser } = opts.auth || siteAuth;
  const runFind = opts.findDaily || findDaily;
  const router = express.Router();
  let last = null;

  router.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      module: 'eod-desk',
      engineVersion: ENGINE_VERSION,
      books: BOOKS.map((b) => b.id),
      capitals: CAPITALS,
      strategies: STRATEGIES.map((s) => s.id),
      liveOrders: false,
    });
  });

  router.get('/', requireSiteUser, (_req, res) => {
    if (!last) {
      res.json({
        status: 'ok',
        liveOrders: false,
        ready: false,
        message: 'No EOD run yet. Post /eod-desk/run after the cash close.',
        capitals: CAPITALS,
        books: BOOKS.map((b) => ({ id: b.id, name: b.name })),
        strategies: STRATEGIES.map((s) => ({ id: s.id, name: s.name, blurb: s.blurb })),
      });
      return;
    }
    res.json({ status: 'ok', ready: true, ...last });
  });

  router.post('/run', requireSiteUser, async (req, res, next) => {
    try {
      const report = await runFind();
      last = report;
      res.json({ status: 'ok', ready: true, ...report });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { createEodDeskRouter };
