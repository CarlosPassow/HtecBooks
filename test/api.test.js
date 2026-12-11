// Run: npm test   — exercises the API against a throwaway database.
process.env.DB_FILE = require('node:path').join(require('node:os').tmpdir(), `htecbooks-test-${Date.now()}.db`);
const assert = require('node:assert');
const { test } = require('node:test');
const { server } = require('../server.js');

test('double-entry flows stay balanced', async () => {
  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}/api`;
  const call = async (p, method = 'GET', body) => {
    const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error); return j;
  };
  const acc = Object.fromEntries((await call('/accounts')).map((a) => [a.code, a.id]));
  await call('/journal', 'POST', { date: '2026-01-01', memo: 'Opening', lines: [{ account_id: acc['1000'], debit: 10000 }, { account_id: acc['3900'], credit: 10000 }] });
  await assert.rejects(call('/journal', 'POST', { date: '2026-01-01', lines: [{ account_id: acc['1000'], debit: 5 }] }), /not balanced/);

  const c = await call('/customers', 'POST', { name: 'Acme' });
  const inv = await call('/invoices', 'POST', { customer_id: c.id, date: '2026-02-01', due_date: '2026-03-01', tax_rate: 10,
    items: [{ description: 'Work', account_id: acc['4100'], qty: 10, rate: 100 }] });
  assert.strictEqual(inv.total, 1100); assert.strictEqual(inv.status, 'Overdue');
  await call(`/invoices/${inv.id}/payments`, 'POST', { date: '2026-02-10', amount: 600, account_id: acc['1000'] });
  const inv2 = await call(`/invoices/${inv.id}`); assert.strictEqual(inv2.balance, 500); assert.strictEqual(inv2.status, 'Partial');
  await assert.rejects(call(`/invoices/${inv.id}/payments`, 'POST', { date: '2026-02-10', amount: 9999, account_id: acc['1000'] }), /exceeds/);

  const v = await call('/vendors', 'POST', { name: 'Landlord' });
  const bill = await call('/bills', 'POST', { vendor_id: v.id, date: '2026-02-01', items: [{ account_id: acc['6500'], qty: 1, rate: 2000 }] });
  await call(`/bills/${bill.id}/payments`, 'POST', { date: '2026-02-05', amount: 2000, account_id: acc['1000'] });
  await call('/expenses', 'POST', { date: '2026-02-07', payee: 'Cloud', account_id: acc['1000'], category_id: acc['6900'], amount: 50 });

  const pl = await call('/reports/pl?from=2026-01-01&to=2026-12-31');
  assert.strictEqual(pl.totalIncome, 1000); assert.strictEqual(pl.totalExpenses, 2050); assert.strictEqual(pl.netIncome, -1050);
  const bs = await call('/reports/bs?asOf=2026-12-31');
  assert.strictEqual(bs.totalAssets, 10000 + 600 - 2000 - 50 + 500);
  assert.strictEqual(Math.round((bs.totalAssets - bs.totalLiabilities - bs.totalEquity) * 100), 0);
  const tb = await call('/reports/tb');
  assert.strictEqual(tb.reduce((s, a) => s + a.dr, 0).toFixed(2), tb.reduce((s, a) => s + a.cr, 0).toFixed(2));

  // editing and deleting reverses postings
  await call(`/bills/${bill.id}`, 'DELETE');
  assert.strictEqual((await call('/reports/pl?from=2026-01-01&to=2026-12-31')).totalExpenses, 50);
  const ar = await call('/reports/ar-aging'); assert.strictEqual(ar[0].total, 500);
  await assert.rejects(call(`/accounts/${acc['1200']}`, 'DELETE'), /System/);
  server.close();
});
