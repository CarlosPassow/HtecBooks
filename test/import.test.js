const fs = require('node:fs'), path = require('node:path');
const { start } = require('./helpers');
const assert = require('node:assert');
const { test } = require('node:test');
const fx = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8');

test('QuickBooks Desktop import: lists, journal, open invoices and bills', async () => {
  const { server, call, acc } = await start();
  // preview changes nothing
  const pre = await call('/import/iif', 'POST', { text: fx('lists.iif'), dryRun: true });
  assert.strictEqual(pre.imported, false);
  assert.strictEqual((await call('/customers')).length, 0);

  const lists = (await call('/import/iif', 'POST', { text: fx('lists.iif'), filename: 'lists.iif' })).summary;
  assert.strictEqual(lists.customers.created, 2);
  assert.strictEqual(lists.vendors.created, 1);
  assert.strictEqual(lists.accounts.created, 3); // Bank of Marine Credit, Boat Repair Income, Utilities:Electric
  assert.strictEqual(lists.accounts.matched, 5); // Checking, A/R, A/P, Opening Balance Equity, Utilities (default account)
  assert.deepStrictEqual(lists.accounts.skipped, ['Estimates (NONPOSTING)']);
  const accounts = await call('/accounts');
  assert.ok(accounts.find((a) => a.code === '1020' && a.name === 'Bank of Marine Credit' && a.subtype === 'Bank'));
  assert.ok((await call('/customers')).find((c) => c.name === 'Blue Wave, Inc.'));
  assert.strictEqual((await call('/customers')).find((c) => c.name === 'Harbor Yachts').email, 'ap@harboryachts.example');

  // journal needs the accounts to exist
  const j = (await call('/import/journal', 'POST', { text: fx('journal.csv') })).summary;
  assert.deepStrictEqual(j, { entries: 4, duplicates: 0, empty: 0 });
  assert.strictEqual((await call('/import/journal', 'POST', { text: fx('journal.csv') })).summary.duplicates, 4);
  const pl = await call('/reports/pl?from=2026-01-01&to=2026-12-31');
  assert.strictEqual(pl.totalIncome, 1200); assert.strictEqual(pl.totalExpenses, 310.55);
  const bs = await call('/reports/bs?asOf=2026-12-31');
  assert.strictEqual(bs.totalAssets, 5000 + 200 + 1000);
  assert.strictEqual(bs.totalLiabilities, 310.55);

  // open items become documents without double-posting
  assert.strictEqual((await call('/import/open-invoices', 'POST', { text: fx('open-invoices.csv') })).summary.created, 1);
  assert.strictEqual((await call('/import/unpaid-bills', 'POST', { text: fx('unpaid-bills.csv') })).summary.created, 1);
  assert.strictEqual((await call('/import/open-invoices', 'POST', { text: fx('open-invoices.csv') })).summary.duplicates, 1);
  assert.strictEqual((await call('/reports/bs?asOf=2026-12-31')).totalAssets, 6200);
  const [inv] = await call('/invoices');
  assert.strictEqual(inv.balance, 1000); assert.strictEqual(inv.party_name, 'Harbor Yachts'); assert.strictEqual(inv.due_date, '2026-03-03');
  await assert.rejects(call(`/invoices/${inv.id}`, 'PUT', { customer_id: inv.customer_id, date: inv.date, items: [{ account_id: acc['4000'], qty: 1, rate: 1 }] }), /imported/);
  // paying it clears A/R
  await call(`/invoices/${inv.id}/payments`, 'POST', { date: '2026-04-01', amount: 1000, account_id: acc['1000'] });
  const ar = (await call('/reports/tb')).find((a) => a.code === '1200');
  assert.strictEqual(ar.balance, 0);
  const [bill] = await call('/bills'); assert.strictEqual(bill.balance, 310.55);
  server.close();
});
