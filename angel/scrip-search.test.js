'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseOptSymbol, rowFromSearch, fetchOptionMaster, fnoSearchNames } = require('./scrip-search');

test('parseOptSymbol reads stock and index option codes', () => {
  const rel = parseOptSymbol('RELIANCE23FEB271000CE');
  assert.equal(rel.name, 'RELIANCE');
  assert.equal(rel.expiry, '2027-02-23');
  assert.equal(rel.strike, 1000);
  assert.equal(rel.right, 'CE');
  const nifty = parseOptSymbol('NIFTY06JAN2726000PE');
  assert.equal(nifty.name, 'NIFTY');
  assert.equal(nifty.strike, 26000);
  assert.equal(nifty.right, 'PE');
});

test('rowFromSearch stores Angel strike-in-paise so strikeOf matches ATM', () => {
  const row = rowFromSearch({
    exchange: 'NFO',
    tradingsymbol: 'RELIANCE23FEB271220CE',
    symboltoken: '149851',
  });
  assert.equal(row.name, 'RELIANCE');
  assert.equal(row.token, '149851');
  assert.equal(row.instrumenttype, 'OPTSTK');
  assert.equal(row.strike, '122000');
  const idx = rowFromSearch({
    exchange: 'NFO',
    tradingsymbol: 'NIFTY06JAN2726000CE',
    symboltoken: '9',
  });
  assert.equal(idx.instrumenttype, 'OPTIDX');
  assert.equal(idx.strike, '2600000');
});

test('fetchOptionMaster turns searchScrip hits into a mini master', async () => {
  const rows = await fetchOptionMaster({ id: 'mine' }, {
    searchScrip: async (_account, exchange, q) => {
      assert.equal(exchange, 'NFO');
      assert.equal(q, 'RELIANCE');
      return [
        { exchange: 'NFO', tradingsymbol: 'RELIANCE23FEB271220CE', symboltoken: '1' },
        { exchange: 'NFO', tradingsymbol: 'RELIANCE23FEB271220PE', symboltoken: '2' },
      ];
    },
  }, ['RELIANCE']);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].name, 'RELIANCE');
  assert.equal(rows[1].token, '2');
});

test('fnoSearchNames always includes index F&O plus the biggest cash movers', () => {
  const names = fnoSearchNames([
    { symbol: 'RELIANCE', last: 1225, changePct: 2.1 },
    { symbol: 'TCS', last: 3200, changePct: -0.4 },
    { symbol: 'WAIT', last: 0, changePct: 9 },
  ]);
  assert.deepEqual(names.slice(0, 4), ['NIFTY', 'BANKNIFTY', 'SENSEX', 'CRUDEOILM']);
  assert.ok(names.includes('RELIANCE'));
  assert.ok(!names.includes('WAIT'));
});
