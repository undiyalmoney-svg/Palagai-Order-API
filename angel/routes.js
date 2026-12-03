'use strict';

const store = require('./store');
const client = require('./client');

function attachAngel(router) {
  router.get('/angel', (_req, res) => {
    res.json({ status: 'ok', angel: store.publicView() });
  });

  router.post('/angel/login', async (req, res, next) => {
    try {
      const body = req.body || {};
      const state = store.load();
      const id = String(body.accountId || '').trim();
      if (!id || !state.accounts[id]) {
        res.status(400).json({ status: 'error', message: 'accountId must be mine or wife' });
        return;
      }
      const apiKey = String(body.apiKey || state.accounts[id].apiKey || '').trim();
      const clientcode = String(body.clientcode || '').trim();
      const pin = String(body.pin || '').trim();
      const totp = String(body.totp || '').trim();
      if (!apiKey || !clientcode || !pin || !/^\d{6}$/.test(totp)) {
        res.status(400).json({ status: 'error', message: 'apiKey, clientcode, PIN and 6-digit TOTP are required' });
        return;
      }
      const tokens = await client.login({ apiKey, clientcode, pin, totp });
      const profile = await client.getProfile({ apiKey, jwtToken: tokens.jwtToken });
      state.accounts[id] = {
        ...state.accounts[id],
        apiKey,
        clientcode: String(profile.clientcode || clientcode),
        pin,
        label: String(body.label || state.accounts[id].label).trim() || id,
        lastError: null,
        ...tokens,
      };
      state.lastMessage = `${state.accounts[id].label} session is live`;
      store.save(state);
      res.json({ status: 'ok', angel: store.publicView(store.load()) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/angel/test', async (req, res, next) => {
    try {
      const body = req.body || {};
      const state = store.load();
      const id = String(body.accountId || '').trim();
      if (!id || !state.accounts[id]) {
        res.status(400).json({ status: 'error', message: 'accountId must be mine or wife' });
        return;
      }
      const apiKey = String(body.apiKey || state.accounts[id].apiKey || '').trim();
      const clientcode = String(body.clientcode || state.accounts[id].clientcode || '').trim();
      const pin = String(body.pin || state.accounts[id].pin || '').trim();
      const totp = String(body.totp || '').trim();
      const tests = [
        { name: 'API authentication', ok: null, detail: 'Not run' },
        { name: 'Client/profile', ok: null, detail: 'Not run' },
        { name: 'Session', ok: null, detail: 'Not run' },
        { name: 'Market data', ok: null, detail: 'Not connected in this build' },
        { name: 'WebSocket', ok: null, detail: 'Not connected in this build' },
        { name: 'Orders', ok: true, detail: 'Not tested — test never places, modifies, or cancels an order' },
      ];
      try {
        const tokens = await client.login({ apiKey, clientcode, pin, totp });
        tests[0] = { name: 'API authentication', ok: true, detail: 'loginByPassword returned a JWT' };
        tests[2] = { name: 'Session', ok: true, detail: 'JWT present' };
        try {
          const profile = await client.getProfile({ apiKey, jwtToken: tokens.jwtToken });
          tests[1] = {
            name: 'Client/profile',
            ok: true,
            detail: `client ${String(profile.clientcode || clientcode).slice(0, 2)}…`,
          };
          state.accounts[id] = {
            ...state.accounts[id],
            apiKey,
            clientcode: String(profile.clientcode || clientcode),
            pin,
            lastError: null,
            ...tokens,
          };
          store.save(state);
        } catch (err) {
          tests[1] = { name: 'Client/profile', ok: false, detail: err.message };
        }
      } catch (err) {
        tests[0] = { name: 'API authentication', ok: false, detail: err.message };
      }
      res.json({ status: 'ok', angel: store.publicView(), tests });
    } catch (err) {
      next(err);
    }
  });
}

module.exports = { attachAngel };
