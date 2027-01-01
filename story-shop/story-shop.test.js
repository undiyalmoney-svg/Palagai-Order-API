'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const { validateBook } = require('./validate');
const store = require('./store');
const { payStatus, createOrder, verifyPayment } = require('./razorpay');
const { createStoryShopRouter } = require('./routes');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const PDF = Buffer.from('%PDF-1.1\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

function coverFile() {
  return { buffer: PNG, mimetype: 'image/png', originalname: 'cover.png' };
}
function pdfFile() {
  return { buffer: PDF, mimetype: 'application/pdf', originalname: 'story.pdf' };
}

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'story-shop-'));
}

test('cover card, story description, PDF and price are all required', () => {
  const miss = validateBook({ title: 'The Lamp' }, {}, { requireFiles: true });
  assert.equal(miss.ok, false);
  assert.ok(miss.why.some((w) => /description/i.test(w)));
  assert.ok(miss.why.some((w) => /Cover card/i.test(w)));
  assert.ok(miss.why.some((w) => /PDF/i.test(w)));
  assert.ok(miss.why.some((w) => /Price/i.test(w)));
});

test('short description is rejected', () => {
  const miss = validateBook(
    { title: 'The Lamp', description: 'Too short', priceRs: 99 },
    { cover: coverFile(), pdf: pdfFile() },
    { requireFiles: true },
  );
  assert.equal(miss.ok, false);
  assert.ok(miss.why.some((w) => /description/i.test(w)));
});

test('a complete story is accepted', () => {
  const ok = validateBook(
    {
      title: 'The Lamp',
      description: 'A child finds a brass lamp that remembers every story told beside it.',
      priceRs: 149,
      published: true,
    },
    { cover: coverFile(), pdf: pdfFile() },
    { requireFiles: true },
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.priceRs, 149);
  assert.equal(ok.published, true);
});

test('catalog stores files on disk, not inside the JSON row', () => {
  process.env.STORY_SHOP_DIR = tmpRoot();
  const book = store.createBook(
    {
      title: 'Moon Well',
      description: 'She lowered a bucket and pulled up a handful of night sky.',
      priceRs: 199,
      published: true,
    },
    { cover: coverFile(), pdf: pdfFile() },
  );
  const catalog = JSON.parse(fs.readFileSync(path.join(process.env.STORY_SHOP_DIR, 'catalog.json'), 'utf8'));
  const dump = JSON.stringify(catalog);
  assert.doesNotMatch(dump, /%PDF/);
  assert.doesNotMatch(dump, /iVBORw0KGgo/);
  assert.equal(catalog.books[0].pdfName, 'story.pdf');
  assert.ok(fs.existsSync(store.pdfPath(store.byId(book.id))));
  assert.ok(fs.existsSync(store.coverPath(store.byId(book.id))));
  assert.equal(store.listPublic().length, 1);
  assert.equal(store.listPublic()[0].description.includes('night sky'), true);
});

test('unpublished stories stay off the public shelf', () => {
  process.env.STORY_SHOP_DIR = tmpRoot();
  store.createBook(
    {
      title: 'Draft',
      description: 'This story is still in the drawer, waiting for a cover polish.',
      priceRs: 99,
      published: false,
    },
    { cover: coverFile(), pdf: pdfFile() },
  );
  assert.equal(store.listPublic().length, 0);
  assert.equal(store.listAdmin().length, 1);
});

test('Razorpay stays unready until droplet keys exist', async () => {
  delete process.env.RAZORPAY_KEY_ID;
  delete process.env.RAZORPAY_KEY_SECRET;
  const status = payStatus();
  assert.equal(status.ready, false);
  assert.equal(status.provider, 'razorpay');
  await assert.rejects(() => createOrder({ id: 'x', priceRs: 99 }), /keys are not on the droplet/);
});

test('createOrder posts to Razorpay and verifyPayment checks the HMAC', async () => {
  process.env.RAZORPAY_KEY_ID = 'rzp_test_key';
  process.env.RAZORPAY_KEY_SECRET = 'secret_for_tests';
  const status = payStatus();
  assert.equal(status.ready, true);
  assert.equal(status.testMode, true);
  const order = await createOrder(
    { id: 'book-1', slug: 'lamp', title: 'The Lamp', priceRs: 99 },
    {
      fetch: async (_url, init) => {
        const body = JSON.parse(init.body);
        assert.equal(body.amount, 9900);
        assert.equal(body.currency, 'INR');
        return {
          ok: true,
          json: async () => ({ id: 'order_1', amount: 9900, currency: 'INR' }),
        };
      },
    },
  );
  assert.equal(order.orderId, 'order_1');
  assert.equal(order.keyId, 'rzp_test_key');
  const crypto = require('crypto');
  const signature = crypto.createHmac('sha256', 'secret_for_tests').update('order_1|pay_1').digest('hex');
  const verified = verifyPayment({
    razorpay_order_id: 'order_1',
    razorpay_payment_id: 'pay_1',
    razorpay_signature: signature,
  });
  assert.equal(verified.paymentId, 'pay_1');
  assert.throws(
    () =>
      verifyPayment({
        razorpay_order_id: 'order_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: 'nope',
      }),
    /mismatch/,
  );
  delete process.env.RAZORPAY_KEY_ID;
  delete process.env.RAZORPAY_KEY_SECRET;
});

test('admin create and public list over HTTP, pay endpoint is ready-but-off', async () => {
  delete process.env.RAZORPAY_KEY_ID;
  delete process.env.RAZORPAY_KEY_SECRET;
  process.env.STORY_SHOP_DIR = tmpRoot();
  const app = express();
  app.use(express.json());
  app.use(
    '/shop',
    createStoryShopRouter({
      auth: { requireAdmin: (_req, _res, next) => next() },
    }),
  );
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const { port } = server.address();
  const form = new FormData();
  form.set('title', 'River Clock');
  form.set('description', 'Every hour the river tells a different story to the stones.');
  form.set('priceRs', '249');
  form.set('published', 'true');
  form.set('cover', new Blob([PNG], { type: 'image/png' }), 'cover.png');
  form.set('pdf', new Blob([PDF], { type: 'application/pdf' }), 'story.pdf');
  const created = await fetch(`http://127.0.0.1:${port}/shop/admin/books`, {
    method: 'POST',
    body: form,
  }).then((r) => r.json());
  assert.equal(created.status, 'ok');
  assert.equal(created.book.title, 'River Clock');
  assert.equal(created.book.priceRs, 249);
  const listed = await fetch(`http://127.0.0.1:${port}/shop/books`).then((r) => r.json());
  assert.equal(listed.books.length, 1);
  assert.equal(listed.pay.ready, false);
  const missing = await fetch(`http://127.0.0.1:${port}/shop/admin/books`, {
    method: 'POST',
    body: (() => {
      const f = new FormData();
      f.set('title', 'No cover');
      f.set('description', 'A long enough description that still has no cover card attached.');
      f.set('priceRs', '10');
      f.set('pdf', new Blob([PDF], { type: 'application/pdf' }), 'story.pdf');
      return f;
    })(),
  }).then((r) => r.json());
  assert.equal(missing.status, 'error');
  assert.match(missing.message, /Cover card/i);
  delete process.env.RAZORPAY_KEY_ID;
  delete process.env.RAZORPAY_KEY_SECRET;
  const order = await fetch(`http://127.0.0.1:${port}/shop/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bookId: created.book.id }),
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
  assert.equal(order.status, 503);
  assert.equal(order.body.code, 'PAY_NOT_READY');
  await new Promise((r) => server.close(r));
});
