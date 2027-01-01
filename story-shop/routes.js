'use strict';

const express = require('express');
const multer = require('multer');
const siteAuth = require('../auth/auth.middleware');
const store = require('./store');
const { payStatus, createOrder, verifyPayment, downloadToken } = require('./razorpay');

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
  const status =
    code === 'NOT_FOUND'
      ? 404
      : code === 'PAY_NOT_READY' || code === 'PAY_STUB'
        ? 503
        : code === 'PAY_UPSTREAM'
          ? 502
          : 400;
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
  const pay = opts.pay || { payStatus, createOrder, verifyPayment, downloadToken };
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

  router.get('/pay', (_req, res) => {
    res.json({ status: 'ok', pay: pay.payStatus() });
  });

  router.post('/orders', async (req, res) => {
    try {
      const book = catalog.byId(String(req.body?.bookId || '')) || catalog.bySlug(String(req.body?.bookId || ''));
      if (!book || !book.published) {
        res.status(404).json({ status: 'error', message: 'Story not found.' });
        return;
      }
      const order = await pay.createOrder(book);
      catalog.saveCheckout({
        bookId: book.id,
        razorpayOrderId: order.orderId,
        amount: order.amount,
        currency: order.currency,
        status: 'created',
        createdAt: new Date().toISOString(),
      });
      res.json({ status: 'ok', order, pay: pay.payStatus() });
    } catch (err) {
      sendErr(res, err);
    }
  });

  router.post('/orders/verify', (req, res) => {
    try {
      const verified = pay.verifyPayment(req.body || {});
      const token = pay.downloadToken();
      catalog.markPaid({
        razorpayOrderId: verified.orderId,
        paymentId: verified.paymentId,
        downloadToken: token,
      });
      res.json({
        status: 'ok',
        downloadUrl: `/shop/download/${token}`,
      });
    } catch (err) {
      sendErr(res, err);
    }
  });

  router.get('/download/:token', (req, res) => {
    const order = catalog.byDownloadToken(req.params.token);
    const book = order ? catalog.byId(order.bookId) : null;
    const file = book ? catalog.pdfPath(book) : null;
    if (!file) {
      res.status(404).json({ status: 'error', message: 'Download not found.' });
      return;
    }
    const name = `${book.slug || 'story'}.pdf`;
    res.download(file, name);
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
