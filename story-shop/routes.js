'use strict';

const express = require('express');
const multer = require('multer');
const siteAuth = require('../auth/auth.middleware');
const store = require('./store');
const { payStatus, createOrder } = require('./razorpay');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 2 },
});

function filesOf(req) {
  const bag = req.files || {};
  return {
    cover: bag.cover?.[0] || null,
    pdf: bag.pdf?.[0] || null,
  };
}

function sendErr(res, err) {
  const code = err.code;
  const status = code === 'NOT_FOUND' ? 404 : code === 'PAY_NOT_READY' || code === 'PAY_STUB' ? 503 : 400;
  res.status(status).json({
    status: 'error',
    code: code || 'SHOP',
    message: err.message,
    why: err.why || undefined,
  });
}

function createStoryShopRouter(opts = {}) {
  const { requireAdmin } = opts.auth || siteAuth;
  const catalog = opts.store || store;
  const pay = opts.pay || { payStatus, createOrder };
  const router = express.Router();

  router.get('/health', (_req, res) => {
    res.json({ status: 'ok', module: 'story-shop', pay: pay.payStatus() });
  });

  router.get('/books', (_req, res) => {
    res.json({ status: 'ok', books: catalog.listPublic(), pay: pay.payStatus() });
  });

  router.get('/books/:id/cover', (req, res) => {
    const book = catalog.byId(req.params.id);
    const file = book ? catalog.coverPath(book) : null;
    if (!file) {
      res.status(404).json({ status: 'error', message: 'Cover not found.' });
      return;
    }
    res.sendFile(file);
  });

  router.get('/books/:id', (req, res) => {
    const book = catalog.byId(req.params.id) || catalog.bySlug(req.params.id);
    if (!book || !book.published) {
      res.status(404).json({ status: 'error', message: 'Story not found.' });
      return;
    }
    const detail = catalog.publicDetail ? catalog.publicDetail(book) : catalog.publicBook(book);
    res.json({ status: 'ok', book: detail, pages: detail.pages || [], pay: pay.payStatus() });
  });

  router.get('/pay', (_req, res) => {
    res.json({ status: 'ok', pay: pay.payStatus() });
  });

  router.post('/orders', (req, res) => {
    try {
      const book = catalog.byId(String(req.body?.bookId || '')) || catalog.bySlug(String(req.body?.bookId || ''));
      if (!book || !book.published) {
        res.status(404).json({ status: 'error', message: 'Story not found.' });
        return;
      }
      pay.createOrder(book);
      res.json({ status: 'ok' });
    } catch (err) {
      sendErr(res, err);
    }
  });

  router.get('/admin/books', requireAdmin, (_req, res) => {
    res.json({ status: 'ok', books: catalog.listAdmin(), pay: pay.payStatus() });
  });

  router.post(
    '/admin/books',
    requireAdmin,
    upload.fields([
      { name: 'cover', maxCount: 1 },
      { name: 'pdf', maxCount: 1 },
    ]),
    (req, res) => {
      try {
        const book = catalog.createBook(req.body || {}, filesOf(req));
        res.status(201).json({ status: 'ok', book });
      } catch (err) {
        sendErr(res, err);
      }
    },
  );

  router.patch(
    '/admin/books/:id',
    requireAdmin,
    upload.fields([
      { name: 'cover', maxCount: 1 },
      { name: 'pdf', maxCount: 1 },
    ]),
    (req, res) => {
      try {
        const book = catalog.updateBook(req.params.id, req.body || {}, filesOf(req));
        res.json({ status: 'ok', book });
      } catch (err) {
        sendErr(res, err);
      }
    },
  );

  return router;
}

module.exports = { createStoryShopRouter };
