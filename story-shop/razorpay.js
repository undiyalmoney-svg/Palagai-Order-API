'use strict';

function envKeys() {
  return {
    keyId: String(process.env.RAZORPAY_KEY_ID || '').trim(),
    keySecret: String(process.env.RAZORPAY_KEY_SECRET || '').trim(),
    webhookSecret: String(process.env.RAZORPAY_WEBHOOK_SECRET || '').trim(),
  };
}

/** Checkout is ready only when Key ID + secret are on the droplet. Webhook comes next. */
function payStatus() {
  const keys = envKeys();
  const ready = !!(keys.keyId && keys.keySecret);
  return {
    ready,
    provider: 'razorpay',
    currency: 'INR',
    hasWebhook: !!keys.webhookSecret,
    message: ready
      ? 'Razorpay Checkout is ready.'
      : 'Razorpay keys are not on the droplet yet. Catalog and admin still work.',
  };
}

function createOrder(_book) {
  const status = payStatus();
  if (!status.ready) {
    const err = new Error(status.message);
    err.code = 'PAY_NOT_READY';
    throw err;
  }
  const err = new Error('Razorpay Checkout is wired next — keys are present, live orders are not switched on yet.');
  err.code = 'PAY_STUB';
  throw err;
}

module.exports = { envKeys, payStatus, createOrder };
