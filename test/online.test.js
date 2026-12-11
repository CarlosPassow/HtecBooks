const http = require('node:http'), crypto = require('node:crypto');
const { start } = require('./helpers');
const assert = require('node:assert');
const { test } = require('node:test');

// A tiny stand-in for the Stripe API.
function fakeStripe() {
  const sessions = {};
  const srv = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const send = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers.authorization !== 'Bearer sk_test_fake') { res.writeHead(401); return res.end('{"error":{"message":"bad key"}}'); }
    if (req.method === 'POST' && req.url === '/v1/checkout/sessions') {
      const p = new URLSearchParams(body);
      const id = 'cs_test_' + crypto.randomBytes(4).toString('hex');
      sessions[id] = { id, url: `https://checkout.stripe.com/c/pay/${id}`, amount_total: Number(p.get('line_items[0][price_data][unit_amount]')),
        metadata: { invoice_id: p.get('metadata[invoice_id]') }, payment_status: 'unpaid', success_url: p.get('success_url'), currency: p.get('line_items[0][price_data][currency]'),
        customer_details: { email: p.get('customer_email') }, payment_intent: { id: 'pi_' + id, latest_charge: { balance_transaction: { fee: 0 } } } };
      return send(sessions[id]);
    }
    const m = req.url.match(/^\/v1\/checkout\/sessions\/([^?]+)/);
    if (m && sessions[m[1]]) return send(sessions[m[1]]);
    res.writeHead(404); res.end('{"error":{"message":"not found"}}');
  });
  return new Promise((r) => srv.listen(0, () => r({ srv, sessions, url: `http://localhost:${srv.address().port}` })));
}

test('sign-in is required, online invoicing works end to end', async () => {
  const { server, call, request, acc, logout } = await start();
  const stripe = await fakeStripe();
  process.env.STRIPE_API_BASE = stripe.url;

  // --- auth
  assert.strictEqual((await request('/api/auth/setup', 'POST', { username: 'x', password: 'xxxxxxxxxxxx' })).status, 403);
  await call('/users', 'POST', { username: 'bookkeeper', password: 'another good pw' });
  await assert.rejects(call('/users', 'POST', { username: 'short', password: 'short' }), /10 characters/);
  const csrf = await request('/api/customers', 'POST', 'name=Evil', { 'Content-Type': 'application/x-www-form-urlencoded' });
  assert.strictEqual(csrf.status, 415);

  const c = await call('/customers', 'POST', { name: 'Harbor Yachts', email: 'ap@harbor.example' });
  const inv = await call('/invoices', 'POST', { customer_id: c.id, date: '2026-12-01', due_date: '2026-12-31', items: [{ description: 'Engine service', account_id: acc['4100'], qty: 1, rate: 500 }] });

  // --- email
  const sent = await call(`/invoices/${inv.id}/send`, 'POST', {});
  assert.strictEqual(sent.to, 'ap@harbor.example');
  const { url } = await call(`/invoices/${inv.id}/link`);
  assert.match(url, /\/pay\/[A-Za-z0-9_-]{32}$/);
  const log = await call(`/invoices/${inv.id}/emails`);
  assert.strictEqual(log[0].status, 'sent');
  assert.ok((await call(`/invoices/${inv.id}`)).sent_at);

  logout();
  assert.strictEqual((await request('/api/invoices')).status, 401);
  assert.strictEqual((await request('/api/export')).status, 401);
  for (let i = 0; i < 10; i++) await request('/api/auth/login', 'POST', { username: 'admin', password: 'wrong' });
  assert.strictEqual((await request('/api/auth/login', 'POST', { username: 'admin', password: 'correct horse battery' })).status, 429);

  // --- public pay page (no sign-in)
  const token = url.split('/pay/')[1];
  const page = await (await request(`/pay/${token}`)).text();
  assert.match(page, /Engine service/); assert.match(page, /Pay \$500\.00 online/);
  assert.strictEqual((await request('/pay/not-a-real-token')).status, 404);
  const co = await request(`/pay/${token}/checkout`, 'POST', '', { 'Content-Type': 'application/x-www-form-urlencoded' });
  assert.strictEqual(co.status, 303);
  const sid = co.headers.get('location').split('/').pop();
  const sess = stripe.sessions[sid];
  assert.strictEqual(sess.amount_total, 50000); assert.strictEqual(sess.metadata.invoice_id, String(inv.id)); assert.strictEqual(sess.currency, 'usd');

  // not paid yet: nothing recorded
  await request(`/pay/${token}?session_id=${sid}`);
  // customer pays; Stripe redirects back AND sends the webhook: recorded once, with fee
  sess.payment_status = 'paid'; sess.payment_intent.latest_charge.balance_transaction.fee = 1480;
  assert.match(await (await request(`/pay/${token}?session_id=${sid}`)).text(), /payment was received/);
  const payload = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: sid } } });
  const t = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', 'whsec_test').update(`${t}.${payload}`).digest('hex');
  assert.strictEqual((await request('/stripe/webhook', 'POST', payload, { 'Stripe-Signature': `t=${t},v1=${'0'.repeat(64)}` })).status, 400);
  assert.strictEqual((await request('/stripe/webhook', 'POST', payload, { 'Stripe-Signature': `t=${t},v1=${sig}` })).status, 200);

  await call('/auth/login', 'POST', { username: 'bookkeeper', password: 'another good pw' });
  const paid = await call(`/invoices/${inv.id}`);
  assert.strictEqual(paid.status, 'Paid'); assert.strictEqual(paid.payments.length, 1);
  const tb = Object.fromEntries((await call('/reports/tb')).map((a) => [a.code, a.balance]));
  assert.strictEqual(tb['1060'], 485.2);   // Stripe balance: 500 - 14.80 fee
  assert.strictEqual(tb['6100'], 14.8);    // bank fees
  assert.strictEqual(tb['1200'], 0);       // receivable cleared
  assert.match(await (await request(`/pay/${token}`)).text(), /PAID/);

  stripe.srv.close(); server.close();
});
