'use strict';

const express = require('express');
const { OptionChainBook, listPaperUnderlyings, optionChainFor } = require('./option-chain');

function createHeatmapRouter(service, opts = {}) {
  const router = express.Router();
  const optionBook = opts.optionBook || new OptionChainBook();
  const hits = new Map();

  function limit(req, res, next) {
    const key = String(req.ip || req.headers['x-forwarded-for'] || 'anon');
    const now = Date.now();
    const prev = hits.get(key) || 0;
    if (now - prev < 400) {
      res.status(429).json({ status: 'error', message: 'Slow down' });
      return;
    }
    hits.set(key, now);
    if (hits.size > 2000) {
      for (const [k, at] of hits) {
        if (now - at > 60_000) hits.delete(k);
      }
    }
    next();
  }

  router.get('/health', (_req, res) => {
    res.json({ status: 'ok', module: 'heatmap', public: true });
  });

  router.get('/option-chain/underlyings', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({ status: 'ok', public: true, ...listPaperUnderlyings() });
  });

  router.get('/option-chain', limit, async (req, res, next) => {
    try {
      const out = await optionChainFor(service, optionBook, req.query.symbol, req.query.expiry);
      res.setHeader('Cache-Control', 'public, max-age=15');
      res.json({ status: 'ok', ...out });
    } catch (err) {
      if (err.status === 404) {
        res.status(404).json({ status: 'error', message: err.message });
        return;
      }
      next(err);
    }
  });

  router.get('/', limit, async (req, res, next) => {
    try {
      const out = await service.snapshot(req.query.index);
      res.setHeader('Cache-Control', 'public, max-age=15');
      res.json({ status: 'ok', ...out });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { createHeatmapRouter };
