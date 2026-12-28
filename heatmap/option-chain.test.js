'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const http = require('node:http');
const { HeatmapService } = require('./service');
const { createHeatmapRouter } = require('./routes');
const { parseCsv, blackScholes, nearestExpiry, atmWindow, optionChainFor, OptionChainBook } = require('./option-chain');

const CSV = `exchange,exchange_token,trading_symbol,groww_symbol,name,instrument_type,segment,series,isin,underlying_symbol,underlying_exchange_token,expiry_date,strike_price,lot_size,tick_size,freeze_quantity,is_reserved,buy_allowed,sell_allowed,internal_trading_symbol,is_intraday
NSE,1,NIFTY26DEC25300CE,NSE-NIFTY-29Dec26-25300-CE,,CE,FNO,,,NIFTY,1,2026-12-29,25300,65,0.05,1,1,1,1,NIFTY26DEC25300CE,0
NSE,2,NIFTY26DEC25300PE,NSE-NIFTY-29Dec26-25300-PE,,PE,FNO,,,NIFTY,1,2026-12-29,25300,65,0.05,1,1,1,1,NIFTY26DEC25300PE,0
NSE,3,NIFTY26DEC25400CE,NSE-NIFTY-29Dec26-25400-CE,,CE,FNO,,,NIFTY,1,2026-12-29,25400,65,0.05,1,1,1,1,NIFTY26DEC25400CE,0
NSE,4,NIFTY26DEC25400PE,NSE-NIFTY-29Dec26-25400-PE,,PE,FNO,,,NIFTY,1,2026-12-29,25400,65,0.05,1,1,1,1,NIFTY26DEC25400PE,0
NSE,5,RELIANCE26DEC1400CE,NSE-RELIANCE-29Dec26-1400-CE,,CE,FNO,,,RELIANCE,1,2026-12-29,1400,250,0.05,1,1,1,1,RELIANCE26DEC1400CE,0
NSE,6,RELIANCE26DEC1400PE,NSE-RELIANCE-29Dec26-1400-PE,,PE,FNO,,,RELIANCE,1,2026-12-29,1400,250,0.05,1,1,1,1,RELIANCE26DEC1400PE,0
`;

test('black-scholes ATM call is above intrinsic', () => {
  const px = blackScholes(25300, 25300, 7 / 365, 0.13, true);
  assert.ok(px > 20);
  assert.ok(px < 400);
});

test('csv parser keeps Nifty and Reliance CE/PE', () => {
  const book = parseCsv(CSV, new Set(['NIFTY', 'RELIANCE']));
  assert.equal(book.get('NIFTY').lotSize, 65);
  assert.equal(book.get('NIFTY').expiries.get('2026-12-29').get(25300).ce, 'NIFTY26DEC25300CE');
  assert.equal(book.get('RELIANCE').lotSize, 250);
});

test('nearest expiry skips past dates', () => {
  assert.equal(nearestExpiry(['2026-12-22', '2026-12-29', '2027-01-05'], '2026-12-28'), '2026-12-29');
});

test('atm window centres on spot', () => {
  const strikes = [100, 110, 120, 130, 140];
  assert.deepEqual(atmWindow(strikes, 121), strikes);
});

test('GET /heatmap/option-chain returns CE and PE around spot', async () => {
  const heatmap = new HeatmapService({
    fetchPublicQuotes: async () => ({ quotes: { 'NSE:NIFTY 50': { last_price: 25320, net_change: 0, ohlc: { close: 25300 } } }, source: 'test' }),
    fetchPublicDailies: async () => ({ quote: null, candles: [] }),
  });
  const loader = new OptionChainBook({ fetchCsv: async () => CSV });
  const chain = await optionChainFor(heatmap, loader, 'NIFTY', '2026-12-29');
  assert.equal(chain.lotSize, 65);
  assert.equal(chain.expiry, '2026-12-29');
  assert.ok(chain.rows.some((r) => r.strike === 25300 && r.ce.symbol.endsWith('CE') && r.pe.symbol.endsWith('PE')));
  assert.equal(chain.paperPremium, true);

  const app = express();
  app.use('/heatmap', createHeatmapRouter(heatmap, { optionBook: loader }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}/heatmap/option-chain?symbol=NIFTY`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'ok');
  assert.ok(body.rows.length >= 1);
  const unders = await fetch(`http://127.0.0.1:${port}/heatmap/option-chain/underlyings`);
  const list = await unders.json();
  assert.ok(list.indices.some((i) => i.symbol === 'NIFTY'));
  assert.ok(list.stocks.some((s) => s.symbol === 'RELIANCE'));
  server.close();
});
