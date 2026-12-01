'use strict';

const store = require('./store');
const client = require('./client');
const worker = require('./worker');

const ROLES = new Set(['mine', 'wife']);

function attachAngel(router) {
  router.get('/angel', (_req, res) => {
    res.json({ status: 'ok', angel: store.publicView() });
  });

  router.put('/angel', (req, res) => {
    const body = req.body || {};
    const state = store.load();
    state.userId = req.user?.id || state.userId;
    if (typeof body.copyOn === 'boolean') {
      if (body.copyOn && !state.copyOn) state.copied = {};
      state.copyOn = body.copyOn;
    }
    if (Number(body.qtyMult) > 0) state.qtyMult = Number(body.qtyMult);
    if (Number(body.stopRs) > 0) state.stopRs = Number(body.stopRs);
    if (Number(body.targetRs) > 0) state.targetRs = Number(body.targetRs);
    state.lastMessage = state.copyOn
      ? 'Copy on — your Angel fills go to her account with SL + target'
      : 'Copy off';
    store.save(state);
    if (state.copyOn) worker.kick();
    res.json({ status: 'ok', angel: store.publicView(store.load()) });
  });

  router.post('/angel/login', async (req, res, next) => {
    try {
      const body = req.body || {};
      const role = ROLES.has(body.role) ? body.role : '';
      if (!role) {
        res.status(400).json({ status: 'error', message: 'role must be mine or wife' });
        return;
      }
      const apiKey = String(body.apiKey || '').trim();
      const clientcode = String(body.clientcode || '').trim();
      const pin = String(body.pin || '').trim();
      const totpSecret = String(body.totpSecret || '').replace(/\s+/g, '').toUpperCase();
      if (!apiKey || !clientcode || !pin || !totpSecret) {
        res.status(400).json({ status: 'error', message: 'apiKey, clientcode, pin and totpSecret are required' });
        return;
      }
      const tokens = await client.login({ apiKey, clientcode, pin, totpSecret });
      const state = store.load();
      state.userId = req.user?.id || state.userId;
      state[role] = { apiKey, clientcode, pin, totpSecret, ...tokens };
      state.lastError = null;
      state.lastMessage = role === 'mine' ? 'Your Angel session is live' : "Wife's Angel session is live";
      store.save(state);
      res.json({ status: 'ok', angel: store.publicView(store.load()) });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/angel/:role', (req, res) => {
    const role = ROLES.has(req.params.role) ? req.params.role : '';
    if (!role) {
      res.status(400).json({ status: 'error', message: 'role must be mine or wife' });
      return;
    }
    const state = store.load();
    state[role] = store.emptyAccount();
    if (role === 'mine') state.copyOn = false;
    store.save(state);
    res.json({ status: 'ok', angel: store.publicView(store.load()) });
  });
}

module.exports = { attachAngel };
