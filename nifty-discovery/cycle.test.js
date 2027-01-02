'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

test('discovery engine source never places Angel orders', () => {
  const dir = __dirname;
  for (const file of fs.readdirSync(dir)) {
    if (!/\.(py|js)$/.test(file) || file.endsWith('.test.js')) continue;
    const src = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.doesNotMatch(src, /placeOrder/);
  }
});

test('python unit tests cover 100 unique fingerprints', () => {
  const r = spawnSync('python3', ['-m', 'unittest', 'test_engine', 'test_option_exec', 'test_phase4', 'test_phase5', 'test_phase6', 'test_phase6b', 'test_phase6c', 'test_phase6d', 'test_phase6e'], {
    cwd: __dirname,
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
});
