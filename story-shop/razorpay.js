'use strict';

const crypto = require('crypto');

const ORDERS_URL = 'https://api.razorpay.com/v1/orders';

function envKeys() {
  return {
    keyId: String(process.env.RAZORPAY_KEY_ID || '').trim(),
    keySecret: String(process.env.RAZORPAY_KEY_SECRET || '').trim(),
    webhookSecret: String(process.env.RAZORPAY_WEBHOOK_SECRET || '').trim(),
  };
}

/** Checkout is ready only when Key ID + secret are on the droplet. */
function payStatus() {
  const keys = envKeys();
  const ready = !!(keys.keyId && keys.keySecret);
  const testMode = ready && keys.keyId.startsWith('rzp_test_');
  return {
    ready,
    provider: 'razorpay',
    currency: 'INR',
    hasWebhook: !!keys.webhookSecret,
    testMode,
    keyId: ready ? keys.keyId : null,
    message: ready
      ? testMode
        ? 'Razorpay Test Mode is on. Buy opens Checkout; no live charge.'
        : 'Razorpay Checkout is ready.'
      : 'Razorpay keys are not on the droplet yet. Catalog and admin still work.',
  };
}

function amountPaise(book) {
  const rs = Math.round(Number(book?.priceRs));
  if (!Number.isFinite(rs) || rs < 1) {
    const err = new Error('Price in rupees is required.');
    err.code = 'INVALID';
    throw err;
  }
  return rs * 100;
}

async function createOrder(book, opts = {}) {
  const status = payStatus();
  if (!status.ready) {
    const err = new Error(status.message);
    err.code = 'PAY_NOT_READY';
    throw err;
  }
  const keys = envKeys();
  const amount = amountPaise(book);
  const post = opts.fetch || fetch;
  const res = await post(ORDERS_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString('base64')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      amount,
      currency: 'INR',
      receipt: String(book.id || 'story').slice(0, 40),
      notes: {
        bookId: String(book.id || ''),
        slug: String(book.slug || ''),
        title: String(book.title || '').slice(0, 80),
      },
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.id) {
    const err = new Error(data?.error?.description || 'Razorpay could not create the order.');
    err.code = 'PAY_UPSTREAM';
    throw err;
  }
  return {
    keyId: keys.keyId,
    orderId: data.id,
    amount: Number(data.amount) || amount,
    currency: data.currency || 'INR',
    bookId: book.id,
    title: book.title,
  };
}

function verifyPayment(input) {
  const keys = envKeys();
  if (!keys.keySecret) {
    const err = new Error('Razorpay keys are not on the droplet yet.');
    err.code = 'PAY_NOT_READY';
    throw err;
  }
  const orderId = String(input?.razorpay_order_id || input?.orderId || '').trim();
  const paymentId = String(input?.razorpay_payment_id || input?.paymentId || '').trim();
  const signature = String(input?.razorpay_signature || input?.signature || '').trim();
  if (!orderId || !paymentId || !signature) {
    const err = new Error('Payment details are missing.');
    err.code = 'PAY_BAD_SIGN';
    throw err;
  }
  const expected = crypto.createHmac('sha256', keys.keySecret).update(`${orderId}|${paymentId}`).digest('hex');
  if (expected !== signature) {
    const err = new Error('Payment signature mismatch.');
    err.code = 'PAY_BAD_SIGN';
    throw err;
  }
  return { orderId, paymentId };
}

function downloadToken() {
  return crypto.randomBytes(24).toString('hex');
}

module.exports = { envKeys, payStatus, amountPaise, createOrder, verifyPayment, downloadToken };
