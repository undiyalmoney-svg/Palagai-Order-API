'use strict';

const store = require('./store');
const client = require('./client');
const { scanGaps } = require('../gap-scan/scan');
const paper = require('./paper');
const research = require('./research');
const researchAsk = require('./research-ask');
const researchStore = require('./research-store');
const researchWorker = require('./research-worker');

function money(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function mergeCreds(body, saved) {
  return {
    apiKey: String(body.apiKey || saved.apiKey || '').trim(),
    clientcode: String(body.clientcode || saved.clientcode || '').trim(),
    pin: String(body.pin || saved.pin || '').trim(),
    totp: String(body.totp || '').trim(),
    label: String(body.label || saved.label || '').trim(),
  };
}

async function withFunds(account) {
  const pub = store.publicAccount(account);
  if (!account.jwtToken || !account.apiKey) {
    return { ...pub, funds: null };
  }
  try {
    const rms = await client.getRms(account);
    return {
      ...pub,
      connected: true,
      funds: {
        availableRs: money(rms.availablecash),
        netRs: money(rms.net),
      },
      lastError: null,
    };
  } catch (err) {
    const msg = err.message || String(err);
    const expired = /token|jwt|session|AG8003|AG8001|invalid/i.test(msg);
    return {
      ...pub,
      connected: expired ? false : pub.connected,
      funds: null,
      lastError: expired ? 'Session expired — enter TOTP' : msg,
    };
  }
}

function sendAngelErr(res, err, fallback) {
  if (err.dead || err.code === 'AG8001') {
    res.status(401).json({
      status: 'error',
      needTotp: true,
      message: err.message || 'Angel One session expired. Enter TOTP.',
    });
    return true;
  }
  res.status(400).json({ status: 'error', message: err.message || fallback });
  return true;
}

function attachAngel(router, opts = {}) {
  const runScan = opts.scanGaps || scanGaps;
  const runSearch = opts.searchPaper || paper.searchPaper;
  const runChain = opts.optionChain || paper.optionChain;
  const runQuotes = opts.quoteLegs || paper.quoteLegs;
  const runResearch = opts.runResearch || research.runResearch;
  const runAsk = opts.runAsk || researchAsk.runAsk;
  const worker = opts.researchWorker || researchWorker;
  router.get('/angel/gaps', async (req, res, next) => {
    try {
      const view = await runScan({
        store,
        client,
        accountId: String(req.query.accountId || '').trim(),
      });
      res.json({ status: 'ok', ...view });
    } catch (err) {
      if (err.dead || err.code === 'AG8001') {
        res.status(401).json({
          status: 'error',
          needTotp: true,
          message: err.message || 'Angel One session expired. Enter TOTP.',
        });
        return;
      }
      res.status(400).json({ status: 'error', message: err.message || 'Gap scan failed' });
    }
  });

  router.get('/angel/paper/search', async (req, res, next) => {
    try {
      const view = await runSearch({
        store,
        client,
        accountId: String(req.query.accountId || '').trim(),
        q: String(req.query.q || ''),
        kind: String(req.query.kind || 'stock'),
        loadMaster: opts.loadMaster,
      });
      res.json({ status: 'ok', ...view });
    } catch (err) {
      sendAngelErr(res, err, 'Paper search failed');
    }
  });

  router.get('/angel/paper/chain', async (req, res, next) => {
    try {
      const view = await runChain({
        store,
        client,
        accountId: String(req.query.accountId || '').trim(),
        symbol: String(req.query.symbol || 'NIFTY'),
        expiry: String(req.query.expiry || ''),
        loadMaster: opts.loadMaster,
      });
      res.json({ status: 'ok', ...view });
    } catch (err) {
      sendAngelErr(res, err, 'Option chain failed');
    }
  });

  router.get('/angel/research/status', async (_req, res, next) => {
    try {
      res.json({ status: 'ok', liveTrading: false, paperOnly: true, ...worker.status() });
    } catch (err) {
      sendAngelErr(res, err, 'Research status failed');
    }
  });

  router.post('/angel/research/start', async (req, res, next) => {
    try {
      const accountId = String(req.body?.accountId || req.query.accountId || '').trim();
      const view = worker.arm({ accountId });
      void worker.kick();
      res.json({
        status: 'ok',
        liveTrading: false,
        paperOnly: true,
        ...view,
      });
    } catch (err) {
      sendAngelErr(res, err, 'Research start failed');
    }
  });

  router.post('/angel/research/stop', async (_req, res, next) => {
    try {
      const view = worker.stop();
      res.json({ status: 'ok', liveTrading: false, paperOnly: true, ...view });
    } catch (err) {
      sendAngelErr(res, err, 'Research stop failed');
    }
  });

  router.get('/angel/research', async (req, res, next) => {
    try {
      const stored = researchStore.load();
      let view;
      if (!opts.runResearch && stored.enabled && stored.snapshot) {
        view = stored.snapshot;
      } else {
        view = await runResearch({
          store,
          client,
          accountId: String(req.query.accountId || stored.accountId || '').trim(),
        });
      }
      const overlay = researchStore.publicView(researchStore.load());
      res.json({
        status: 'ok',
        liveTrading: false,
        paperOnly: true,
        ...view,
        ...overlay,
      });
    } catch (err) {
      sendAngelErr(res, err, 'Research failed');
    }
  });

  router.post('/angel/research/ask', async (req, res, next) => {
    try {
      const body = req.body || {};
      const view = await runAsk({
        store,
        client,
        accountId: String(body.accountId || req.query.accountId || '').trim(),
        question: String(body.question || ''),
        paper: body.paper || null,
        snapshot: body.snapshot || null,
        loadMaster: opts.loadMaster,
        runResearch,
        optionChain: opts.optionChain || paper.optionChain,
        searchPaper: opts.searchPaper || paper.searchPaper,
        scanMarket: opts.scanMarket,
      });
      res.json({ status: 'ok', liveTrading: false, paperOnly: true, ...view });
    } catch (err) {
      sendAngelErr(res, err, 'Research ask failed');
    }
  });

  router.post('/angel/paper/quotes', async (req, res, next) => {
    try {
      const body = req.body || {};
      const view = await runQuotes({
        store,
        client,
        accountId: String(body.accountId || req.query.accountId || '').trim(),
        legs: Array.isArray(body.legs) ? body.legs : [],
      });
      res.json({ status: 'ok', ...view });
    } catch (err) {
      sendAngelErr(res, err, 'Paper quotes failed');
    }
  });

  router.get('/angel', async (_req, res, next) => {
    try {
      const state = store.load();
      const accounts = await Promise.all(Object.values(state.accounts).map((acc) => withFunds(acc)));
      res.json({
        status: 'ok',
        angel: { accounts, lastMessage: state.lastMessage || null },
      });
    } catch (err) {
      next(err);
    }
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
      const creds = mergeCreds(body, state.accounts[id]);
      if (!creds.apiKey || !creds.clientcode || !creds.pin || !/^\d{6}$/.test(creds.totp)) {
        res.status(400).json({
          status: 'error',
          message: state.accounts[id].pin
            ? 'Enter the 6-digit TOTP from the Angel app'
            : 'apiKey, clientcode, PIN and 6-digit TOTP are required once, then only TOTP',
        });
        return;
      }
      const tokens = await client.login({
        apiKey: creds.apiKey,
        clientcode: creds.clientcode,
        pin: creds.pin,
        totp: creds.totp,
      });
      const profile = await client.getProfile({ apiKey: creds.apiKey, jwtToken: tokens.jwtToken });
      state.accounts[id] = {
        ...state.accounts[id],
        apiKey: creds.apiKey,
        clientcode: String(profile.clientcode || creds.clientcode),
        pin: creds.pin,
        label: creds.label || state.accounts[id].label,
        lastError: null,
        ...tokens,
      };
      state.lastMessage = `${state.accounts[id].label} session is live`;
      store.save(state);
      const accounts = await Promise.all(Object.values(store.load().accounts).map((acc) => withFunds(acc)));
      res.json({
        status: 'ok',
        angel: { accounts, lastMessage: store.load().lastMessage },
      });
    } catch (err) {
      res.status(400).json({ status: 'error', message: err.message || 'Angel login failed' });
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
      const creds = mergeCreds(body, state.accounts[id]);
      const tests = [
        { name: 'API authentication', ok: null, detail: 'Not run' },
        { name: 'Client/profile', ok: null, detail: 'Not run' },
        { name: 'Session', ok: null, detail: 'Not run' },
        { name: 'Funds', ok: null, detail: 'Not run' },
        { name: 'Market data', ok: null, detail: 'Not connected in this build' },
        { name: 'WebSocket', ok: null, detail: 'Not connected in this build' },
        { name: 'Orders', ok: true, detail: 'Not tested — test never places, modifies, or cancels an order' },
      ];
      if (!creds.apiKey || !creds.clientcode || !creds.pin || !/^\d{6}$/.test(creds.totp)) {
        tests[0] = {
          name: 'API authentication',
          ok: false,
          detail: state.accounts[id].pin
            ? 'Enter the 6-digit TOTP from the Angel app'
            : 'apiKey, clientcode, PIN and 6-digit TOTP are required once, then only TOTP',
        };
        res.json({ status: 'ok', angel: store.publicView(state), tests });
        return;
      }
      try {
        const tokens = await client.login({
          apiKey: creds.apiKey,
          clientcode: creds.clientcode,
          pin: creds.pin,
          totp: creds.totp,
        });
        tests[0] = { name: 'API authentication', ok: true, detail: 'loginByPassword returned a JWT' };
        tests[2] = { name: 'Session', ok: true, detail: 'JWT present' };
        try {
          const profile = await client.getProfile({ apiKey: creds.apiKey, jwtToken: tokens.jwtToken });
          tests[1] = {
            name: 'Client/profile',
            ok: true,
            detail: `client ${String(profile.clientcode || creds.clientcode).slice(0, 2)}…`,
          };
          state.accounts[id] = {
            ...state.accounts[id],
            apiKey: creds.apiKey,
            clientcode: String(profile.clientcode || creds.clientcode),
            pin: creds.pin,
            label: creds.label || state.accounts[id].label,
            lastError: null,
            ...tokens,
          };
          try {
            const rms = await client.getRms({ apiKey: creds.apiKey, jwtToken: tokens.jwtToken });
            const availableRs = money(rms.availablecash);
            tests[3] = {
              name: 'Funds',
              ok: true,
              detail: availableRs == null ? 'RMS ok' : `available ₹${Math.round(availableRs)}`,
            };
          } catch (err) {
            tests[3] = { name: 'Funds', ok: false, detail: err.message };
          }
          store.save(state);
        } catch (err) {
          tests[1] = { name: 'Client/profile', ok: false, detail: err.message };
        }
      } catch (err) {
        tests[0] = { name: 'API authentication', ok: false, detail: err.message };
      }
      const accounts = await Promise.all(Object.values(store.load().accounts).map((acc) => withFunds(acc)));
      res.json({
        status: 'ok',
        angel: { accounts, lastMessage: store.load().lastMessage },
        tests,
      });
    } catch (err) {
      res.status(400).json({ status: 'error', message: err.message || 'Angel test failed' });
    }
  });
}

module.exports = { attachAngel };
