'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const { validateBook } = require('./validate');
const { parsePreview, pagesOf, seedPages } = require('./preview');
const store = require('./store');
const { payStatus, createOrder } = require('./razorpay');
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

test('preview is the first five pages, split on ---', () => {
  const pages = parsePreview({
    preview: 'Page one has enough letters to pass the forty-character rule for a short.\n---\nPage two also has enough letters to stand as the next leaf of the story.',
  });
  assert.equal(pages.length, 2);
  assert.match(pages[0], /Page one/);
});

test('The Brass Lamp seed is a five-page short', () => {
  const pages = seedPages('the-brass-lamp');
  assert.equal(pages.length, 5);
  assert.match(pages[0], /Mylapore/);
  assert.match(pages[4], /preview goes/);
  assert.equal(pagesOf({ slug: 'the-brass-lamp' }).length, 5);
  assert.equal(pagesOf({ slug: 'the-brass-lamp', previewPages: ['Custom page with plenty of letters to keep as the stored preview.'] }).length, 1);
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

test('Razorpay stays unready until droplet keys exist', () => {
  delete process.env.RAZORPAY_KEY_ID;
  delete process.env.RAZORPAY_KEY_SECRET;
  const status = payStatus();
  assert.equal(status.ready, false);
  assert.equal(status.provider, 'razorpay');
  assert.throws(() => createOrder({ id: 'x', priceRs: 99 }), /keys are not on the droplet/);
});

test('admin create and public list over HTTP, pay endpoint is ready-but-off', async () => {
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
  const lampForm = new FormData();
  lampForm.set('title', 'The Brass Lamp');
  lampForm.set(
    'description',
    'Meera finds a small brass lamp in a Mylapore window and tells it one true thing every night.',
  );
  lampForm.set('priceRs', '99');
  lampForm.set('published', 'true');
  lampForm.set('cover', new Blob([PNG], { type: 'image/png' }), 'cover.png');
  lampForm.set('pdf', new Blob([PDF], { type: 'application/pdf' }), 'story.pdf');
  const lamp = await fetch(`http://127.0.0.1:${port}/shop/admin/books`, {
    method: 'POST',
    body: lampForm,
  }).then((r) => r.json());
  assert.equal(lamp.status, 'ok');
  assert.equal(lamp.book.previewPages.length, 5);
  const preview = await fetch(`http://127.0.0.1:${port}/shop/books/the-brass-lamp`).then((r) => r.json());
  assert.equal(preview.status, 'ok');
  assert.equal(preview.pages.length, 5);
  assert.match(preview.pages[0], /Mylapore/);
  const missingStory = await fetch(`http://127.0.0.1:${port}/shop/books/no-such-story`);
  assert.equal(missingStory.status, 404);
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
  const order = await fetch(`http://127.0.0.1:${port}/shop/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bookId: created.book.id }),
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
  assert.equal(order.status, 503);
  assert.equal(order.body.code, 'PAY_NOT_READY');
  await new Promise((r) => server.close(r));
});
