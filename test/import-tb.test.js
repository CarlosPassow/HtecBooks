const fs = require('node:fs'), path = require('node:path');
const { start } = require('./helpers');
const assert = require('node:assert');
const { test } = require('node:test');
const fx = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8');

test('trial balance import posts one opening entry; unknown accounts are reported', async () => {
  const { server, call } = await start();
  // Default accounts are matched by name; an unknown one stops the whole import.
  await assert.rejects(call('/import/trial-balance', 'POST', { text: fx('trial-balance.csv') + '"Yacht Slip Deposits","10.00",\n', date: '2025-12-31' }), /Yacht Slip Deposits/);
  assert.strictEqual((await call('/journal')).length, 0);
  await assert.rejects(call('/import/trial-balance', 'POST', { text: fx('trial-balance.csv') }), /cut-over date/);
  const r = await call('/import/trial-balance', 'POST', { text: fx('trial-balance.csv'), date: '2025-12-31' });
  assert.strictEqual(r.summary.entries, 1);
  const bs = await call('/reports/bs?asOf=2025-12-31');
  assert.strictEqual(bs.totalAssets, 5800); assert.strictEqual(bs.totalLiabilities, 310.55);
  assert.strictEqual(Math.round((bs.totalAssets - bs.totalLiabilities - bs.totalEquity) * 100), 0);
  await assert.rejects(call('/import/journal', 'POST', { text: 'hello,world\n1,2' }), /right report/);
  server.close();
});
