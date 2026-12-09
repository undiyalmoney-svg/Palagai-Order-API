'use strict';

const express = require('express');
const siteAuth = require('../auth/auth.middleware');
const { ENGINE_VERSION } = require('./simulate');
const { BOOKS, CAPITALS } = require('./books');
const { STRATEGIES } = require('./strategies');
const { findDaily } = require('./finder');
const { stepEarn, publicEarn } = require('./earn');

function withoutTape(report) {
  if (!report || typeof report !== 'object') return report;
  const { tape, ...rest } = report;
  return rest;
}

function createEodDeskRouter(opts = {}) {
  const { requireSiteUser } = opts.auth || siteAuth;
  const runFind = opts.findDaily || findDaily;
  const runEarn = opts.stepEarn || stepEarn;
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
      earn: true,
    });
  });

  router.get('/', requireSiteUser, (_req, res) => {
    const earn = publicEarn();
    if (!last) {
      res.json({
        status: 'ok',
        liveOrders: false,
        ready: false,
        message: 'No EOD run yet. Post /eod-desk/run after the cash close.',
        capitals: CAPITALS,
        books: BOOKS.map((b) => ({ id: b.id, name: b.name })),
        strategies: STRATEGIES.map((s) => ({ id: s.id, name: s.name, blurb: s.blurb })),
        earn,
      });
      return;
    }
    res.json({ status: 'ok', ready: true, ...withoutTape(last), earn });
  });

  router.post('/run', requireSiteUser, async (req, res, next) => {
    try {
      const report = await runFind();
      const tape = report.tape || {};
      const clean = withoutTape(report);
      const earn = runEarn(clean, tape);
      last = clean;
      res.json({ status: 'ok', ready: true, ...clean, earn });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { createEodDeskRouter };
