'use strict';

const store = require('./store');
const client = require('./client');
const worker = require('./worker');
const { publisherLoginUrl, DEFAULT_REDIRECT } = require('./login');

function attachAngel(router) {
  router.get('/angel', (_req, res) => {
    res.json({ status: 'ok', angel: store.publicView() });
  });

  router.put('/angel', (req, res) => {
    const body = req.body || {};
    const state = store.load();
    state.userId = req.user?.id || state.userId;
    if (typeof body.copyFrom === 'string' && state.accounts[body.copyFrom] && body.copyFrom !== state.copyFrom) {
      state.copyFrom = body.copyFrom;
      if (state.copyOn) {
        state.copied = {};
        state.follow = {};
        state.protect = {};
      }
    }
    if (typeof body.copyTo === 'string' && state.accounts[body.copyTo] && body.copyTo !== state.copyTo) {
      state.copyTo = body.copyTo;
      if (state.copyOn) {
        state.copied = {};
        state.follow = {};
        state.protect = {};
      }
    }
    if (state.copyFrom && state.copyFrom === state.copyTo) {
      res.status(400).json({ status: 'error', message: 'Copy from and to must be different accounts' });
      return;
    }
    if (typeof body.copyOn === 'boolean') {
      if (body.copyOn && !state.copyOn) {
        state.copied = {};
        state.follow = {};
        state.protect = {};
      }
      state.copyOn = body.copyOn;
    }
    if (Number(body.qtyMult) > 0) state.qtyMult = Number(body.qtyMult);
    if (Number(body.lots) > 0) state.lots = Math.max(1, Math.floor(Number(body.lots)));
    if (Number(body.stopRs) > 0) state.stopRs = Number(body.stopRs);
    if (Number(body.targetRs) > 0) state.targetRs = Number(body.targetRs);
    state.lastMessage = state.copyOn
      ? `Copy on — ${state.accounts[state.copyFrom]?.label || state.copyFrom} → ${state.accounts[state.copyTo]?.label || state.copyTo}`
      : 'Copy off';
    store.save(state);
    if (state.copyOn) worker.kick();
    res.json({ status: 'ok', angel: store.publicView(store.load()) });
  });

  router.post('/angel/account', (req, res) => {
    const state = store.load();
    const id = store.nextId(state);
    const label = String(req.body?.label || `Account ${id.slice(1)}`).trim() || id;
    state.accounts[id] = store.emptyAccount(id, label);
    store.save(state);
    res.json({ status: 'ok', angel: store.publicView(store.load()) });
  });

  router.put('/angel/account/:id', (req, res) => {
    const state = store.load();
    const acc = state.accounts[req.params.id];
    if (!acc) {
      res.status(404).json({ status: 'error', message: 'Unknown Angel account' });
      return;
    }
    const body = req.body || {};
    if (typeof body.label === 'string' && body.label.trim()) acc.label = body.label.trim();
    if (Number.isFinite(Number(body.lossRs))) acc.lossRs = Math.max(0, Number(body.lossRs));
    if (Number.isFinite(Number(body.gainRs))) acc.gainRs = Math.max(0, Number(body.gainRs));
    if (typeof body.secureExitOn === 'boolean') {
      if (body.secureExitOn && !(acc.lossRs > 0 || acc.gainRs > 0)) {
        res.status(400).json({ status: 'error', message: 'Set a loss ₹ or gain ₹ before turning Secure Exit on' });
        return;
      }
      acc.secureExitOn = body.secureExitOn;
    }
    store.save(state);
    if (acc.secureExitOn) worker.kick();
    res.json({ status: 'ok', angel: store.publicView(store.load()) });
  });

  router.post('/angel/login', async (req, res, next) => {
    try {
      const body = req.body || {};
      const state = store.load();
      let id = String(body.accountId || body.id || '').trim();
      if (!id && body.role === 'mine') id = 'a1';
      if (!id && body.role === 'wife') id = 'a2';
      if (!id || !state.accounts[id]) {
        res.status(400).json({ status: 'error', message: 'accountId must be an existing Angel account' });
        return;
      }
      const apiKey = String(body.apiKey || state.accounts[id].apiKey || '').trim();
      const clientcode = String(body.clientcode || state.accounts[id].clientcode || '').trim();
      const pin = String(body.pin || state.accounts[id].pin || '').trim();
      const totp = String(body.totp || '').trim();
      const totpSecret = String(body.totpSecret || '').replace(/\s+/g, '').toUpperCase();
      if (!apiKey) {
        res.status(400).json({ status: 'error', message: 'apiKey is required' });
        return;
      }
      if (!/^\d{6}$/.test(totp) && !totpSecret) {
        res.status(400).json({
          status: 'error',
          message: 'Enter the 6-digit TOTP from the Angel One app, or a TOTP secret',
        });
        return;
      }
      const tokens = await client.login({
        apiKey,
        clientcode,
        pin,
        totp: /^\d{6}$/.test(totp) ? totp : '',
        totpSecret,
      });
      const label = String(body.label || state.accounts[id].label || id).trim() || id;
      state.userId = req.user?.id || state.userId;
      state.accounts[id] = {
        ...state.accounts[id],
        apiKey,
        clientcode,
        pin,
        totpSecret: totpSecret || state.accounts[id].totpSecret || '',
        label,
        ...tokens,
      };
      state.lastError = null;
      state.lastMessage = `${label} Angel session is live`;
      store.save(state);
      res.json({ status: 'ok', angel: store.publicView(store.load()) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/angel/login-url', (req, res) => {
    const body = req.body || {};
    const state = store.load();
    const id = String(body.accountId || body.id || '').trim();
    if (!id || !state.accounts[id]) {
      res.status(400).json({ status: 'error', message: 'accountId must be an existing Angel account' });
      return;
    }
    const apiKey = String(body.apiKey || state.accounts[id].apiKey || '').trim();
    if (!apiKey) {
      res.status(400).json({ status: 'error', message: 'apiKey is required for Angel One login' });
      return;
    }
    const label = String(body.label || state.accounts[id].label || id).trim() || id;
    const redirectUrl = String(body.redirectUrl || DEFAULT_REDIRECT).trim() || DEFAULT_REDIRECT;
    state.accounts[id].apiKey = apiKey;
    state.accounts[id].label = label;
    store.save(state);
    res.json({
      status: 'ok',
      url: publisherLoginUrl(apiKey, id, redirectUrl),
      angel: store.publicView(store.load()),
    });
  });

  router.post('/angel/session', async (req, res, next) => {
    try {
      const body = req.body || {};
      const state = store.load();
      const id = String(body.accountId || body.id || body.state || '').trim();
      if (!id || !state.accounts[id]) {
        res.status(400).json({ status: 'error', message: 'accountId must be an existing Angel account' });
        return;
      }
      const apiKey = String(body.apiKey || state.accounts[id].apiKey || '').trim();
      const jwtToken = String(body.authToken || body.jwtToken || '').trim();
      if (!apiKey || !jwtToken) {
        res.status(400).json({ status: 'error', message: 'apiKey and Angel auth token are required' });
        return;
      }
      const nextAcc = await client.sessionFromApp({
        apiKey,
        jwtToken,
        refreshToken: String(body.refreshToken || '').trim(),
        feedToken: String(body.feedToken || '').trim(),
        clientcode: String(body.clientcode || state.accounts[id].clientcode || '').trim(),
      });
      const label = String(body.label || nextAcc.name || state.accounts[id].label || id).trim() || id;
      state.userId = req.user?.id || state.userId;
      state.accounts[id] = {
        ...state.accounts[id],
        apiKey,
        label,
        ...nextAcc,
      };
      state.lastError = null;
      state.lastMessage = `${label} logged in from Angel One`;
      store.save(state);
      res.json({ status: 'ok', angel: store.publicView(store.load()) });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/angel/account/:id', (req, res) => {
    const state = store.load();
    const id = req.params.id;
    if (!state.accounts[id]) {
      res.status(404).json({ status: 'error', message: 'Unknown Angel account' });
      return;
    }
    if (Object.keys(state.accounts).length <= 1) {
      res.status(400).json({ status: 'error', message: 'Keep at least one Angel account' });
      return;
    }
    delete state.accounts[id];
    if (state.copyFrom === id || state.copyTo === id) state.copyOn = false;
    if (state.copyFrom === id) state.copyFrom = Object.keys(state.accounts)[0];
    if (state.copyTo === id || state.copyTo === state.copyFrom) {
      state.copyTo = Object.keys(state.accounts).find((k) => k !== state.copyFrom) || state.copyFrom;
    }
    store.save(state);
    res.json({ status: 'ok', angel: store.publicView(store.load()) });
  });
}

module.exports = { attachAngel };
