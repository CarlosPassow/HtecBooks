// Online invoicing: email invoices through the company mailbox (IONOS SMTP),
// a public page per invoice at /pay/<token>, and card/bank payments through Stripe Checkout.
// When Stripe confirms a payment it is recorded against the invoice automatically:
//   Dr Stripe Balance (gross)  Cr Accounts Receivable
//   Dr Bank Fees (Stripe fee)  Cr Stripe Balance
// Stripe payouts to the bank are then a transfer: Dr Checking, Cr Stripe Balance.
const crypto = require('node:crypto');
const nodemailer = require('nodemailer');

module.exports = function online({ get, all, run, bad, HttpError, getDoc, payDoc, accountByCode, on, raw, setting, publicUrl, round }) {
  const env = (k, d = '') => process.env[k] || d;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const currency = () => (setting('currency') || 'USD').toUpperCase();
  const fmt = (n) => Number(n || 0).toLocaleString('en-US', { style: 'currency', currency: currency() });
  const company = () => setting('company_name') || 'Our company';

  // ---------- email ----------
  const sent = []; // test transport keeps messages here
  const emailReady = () => !!(env('SMTP_HOST') === 'json' || (env('SMTP_USER') && env('SMTP_PASS')));
  let transport;
  function mailer() {
    if (!emailReady()) bad('Email is not set up. Add SMTP_USER and SMTP_PASS (your IONOS mailbox) to the .env file and restart.');
    if (!transport) {
      transport = env('SMTP_HOST') === 'json'
        ? nodemailer.createTransport({ jsonTransport: true })
        : nodemailer.createTransport({
          host: env('SMTP_HOST', 'smtp.ionos.com'), port: Number(env('SMTP_PORT', '587')),
          secure: env('SMTP_PORT', '587') === '465', requireTLS: env('SMTP_PORT', '587') !== '465',
          auth: { user: env('SMTP_USER'), pass: env('SMTP_PASS') },
        });
    }
    return transport;
  }
  async function sendMail({ to, subject, text, html, invoiceId }) {
    const from = env('MAIL_FROM') || `"${company().replace(/"/g, '')}" <${env('SMTP_USER') || 'test@example.com'}>`;
    try {
      const info = await mailer().sendMail({ from, to, subject, text, html, replyTo: env('MAIL_REPLY_TO') || undefined });
      if (env('SMTP_HOST') === 'json') sent.push(JSON.parse(info.message));
      run('INSERT INTO email_log(invoice_id, to_addr, subject, status) VALUES (?,?,?,?)', invoiceId ?? null, to, subject, 'sent');
    } catch (e) {
      run('INSERT INTO email_log(invoice_id, to_addr, subject, status, error) VALUES (?,?,?,?,?)', invoiceId ?? null, to, subject, 'failed', e.message);
      throw new HttpError(502, `Email could not be sent: ${e.message}`);
    }
  }
  const emailLayout = (inner) => `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#1d2330">
    <h2 style="color:#1f6f5c">${esc(company())}</h2>${inner}
    <p style="color:#6b7280;font-size:12px;margin-top:30px">${esc(setting('company_address') || '').replace(/\n/g, '<br>')}</p></div>`;

  // ---------- public invoice links ----------
  function ensureToken(id) {
    const inv = get('SELECT public_token FROM invoices WHERE id=?', id);
    if (!inv) throw new HttpError(404, 'Invoice not found');
    if (inv.public_token) return inv.public_token;
    const t = crypto.randomBytes(24).toString('base64url');
    run('UPDATE invoices SET public_token=? WHERE id=?', t, id);
    return t;
  }
  const payUrl = (id) => `${publicUrl()}/pay/${ensureToken(id)}`;
  function invoiceByToken(token) {
    const row = get('SELECT id FROM invoices WHERE public_token=?', String(token));
    if (!row) throw new HttpError(404, 'This invoice link is not valid. Please contact us.');
    return getDoc('invoice', row.id);
  }

  // ---------- Stripe ----------
  const stripeReady = () => !!env('STRIPE_SECRET_KEY');
  function form(obj, prefix = '', out = new URLSearchParams()) {
    for (const [k, v] of Object.entries(obj)) {
      const key = prefix ? `${prefix}[${k}]` : k;
      if (v && typeof v === 'object') form(v, key, out); else if (v !== undefined && v !== null) out.append(key, String(v));
    }
    return out;
  }
  async function stripe(method, path, params) {
    if (!stripeReady()) bad('Online payments are not set up (STRIPE_SECRET_KEY missing).');
    const url = `${env('STRIPE_API_BASE', 'https://api.stripe.com')}/v1/${path}${method === 'GET' && params ? '?' + form(params) : ''}`;
    const res = await fetch(url, {
      method, headers: { Authorization: `Bearer ${env('STRIPE_SECRET_KEY')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: method === 'POST' ? form(params || {}) : undefined,
    });
    const data = await res.json();
    if (!res.ok) throw new HttpError(502, `Stripe: ${data.error?.message || res.status}`);
    return data;
  }
  const ZERO_DECIMAL = new Set(['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'XOF', 'XAF', 'UGX', 'PYG', 'RWF']);
  const toMinor = (n) => Math.round(n * (ZERO_DECIMAL.has(currency()) ? 1 : 100));
  const fromMinor = (n) => round(n / (ZERO_DECIMAL.has(currency()) ? 1 : 100));

  // Record a completed Checkout Session. Safe to call more than once (webhook + redirect).
  async function recordSession(sessionId) {
    if (get('SELECT 1 FROM payments WHERE stripe_ref=?', sessionId)) return 'already';
    const s = await stripe('GET', `checkout/sessions/${encodeURIComponent(sessionId)}`, { expand: ['payment_intent.latest_charge.balance_transaction'] });
    if (s.payment_status !== 'paid') return 'pending';
    const invoiceId = Number(s.metadata?.invoice_id);
    if (!invoiceId) return 'ignored';
    if (get('SELECT 1 FROM payments WHERE stripe_ref=?', sessionId)) return 'already';
    const inv = getDoc('invoice', invoiceId);
    const gross = fromMinor(s.amount_total);
    const bt = s.payment_intent?.latest_charge?.balance_transaction;
    const fee = bt && typeof bt === 'object' ? fromMinor(bt.fee) : 0;
    const amount = Math.min(gross, inv.balance);
    if (amount <= 0) { console.warn(`Stripe payment ${sessionId} for invoice #${inv.number} arrived after it was already paid; refund it in Stripe.`); return 'overpaid'; }
    if (amount < gross) console.warn(`Stripe payment ${sessionId} exceeds the balance of invoice #${inv.number} by ${round(gross - amount)}; refund the difference in Stripe.`);
    payDoc('invoice', invoiceId, {
      date: new Date().toISOString().slice(0, 10), amount, account_id: accountByCode('1060'),
      reference: `Stripe ${s.payment_intent?.id || sessionId}`, stripe_ref: sessionId, fee,
    });
    const email = s.customer_details?.email || inv.party_email;
    if (email && emailReady()) {
      sendMail({ to: email, invoiceId, subject: `Receipt: payment for invoice #${inv.number}`,
        text: `Thank you. We received your payment of ${fmt(amount)} for invoice #${inv.number}.`,
        html: emailLayout(`<p>Thank you. We received your payment of <b>${fmt(amount)}</b> for invoice #${esc(inv.number)}.</p><p><a href="${payUrl(invoiceId)}">View invoice</a></p>`) })
        .catch((e) => console.error('Receipt email failed:', e.message));
    }
    return 'recorded';
  }

  function verifyStripeSignature(rawBody, header) {
    const secret = env('STRIPE_WEBHOOK_SECRET');
    if (!secret) throw new HttpError(400, 'STRIPE_WEBHOOK_SECRET not set');
    const parts = Object.fromEntries(String(header || '').split(',').map((p) => p.split('=')).map(([k, v]) => [k, v]));
    const sigs = String(header || '').split(',').filter((p) => p.startsWith('v1=')).map((p) => p.slice(3));
    const t = Number(parts.t);
    if (!t || !sigs.length || Math.abs(Date.now() / 1000 - t) > 300) throw new HttpError(400, 'Bad signature');
    const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
    if (!sigs.some((s) => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)))) throw new HttpError(400, 'Bad signature');
  }

  // ---------- admin API ----------
  on('GET', '/api/online/status', () => ({
    email: emailReady(), emailFrom: env('MAIL_FROM') || env('SMTP_USER'), smtpHost: env('SMTP_HOST', 'smtp.ionos.com'),
    stripe: stripeReady(), stripeMode: env('STRIPE_SECRET_KEY').startsWith('sk_live') ? 'live' : stripeReady() ? 'test' : null,
    webhook: !!env('STRIPE_WEBHOOK_SECRET'), publicUrl: publicUrl(), publicUrlSet: !!env('PUBLIC_URL'),
  }));
  on('POST', '/api/online/test-email', async (p, b) => {
    if (!b.to) bad('Enter an address to send the test to');
    await sendMail({ to: b.to, subject: `HtecBooks test email from ${company()}`, text: 'Email sending works.', html: emailLayout('<p>Email sending works.</p>') });
    return { ok: true };
  });
  on('GET', '/api/invoices/:id/link', (p) => ({ url: payUrl(Number(p.id)) }));
  on('GET', '/api/invoices/:id/emails', (p) => all('SELECT * FROM email_log WHERE invoice_id=? ORDER BY id DESC', p.id));
  on('POST', '/api/invoices/:id/send', async (p, b) => {
    const inv = getDoc('invoice', Number(p.id));
    const to = String(b.to || inv.party_email || '').trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to.split(',')[0].trim())) bad('Enter the customer\'s email address');
    const url = payUrl(inv.id);
    const subject = b.subject || `Invoice #${inv.number} from ${company()}`;
    const note = b.message || `Please find invoice #${inv.number} below.`;
    const payLine = inv.balance > 0 ? (stripeReady() ? 'View and pay online' : 'View invoice') : 'View invoice';
    await sendMail({
      to, subject, invoiceId: inv.id,
      text: `${note}\n\nAmount due: ${fmt(inv.balance)}\nDue date: ${inv.due_date}\n\n${payLine}: ${url}\n\n${company()}`,
      html: emailLayout(`<p>${esc(note).replace(/\n/g, '<br>')}</p>
        <table style="border-collapse:collapse;margin:16px 0"><tr><td style="padding:4px 16px 4px 0;color:#6b7280">Invoice</td><td><b>#${esc(inv.number)}</b></td></tr>
        <tr><td style="padding:4px 16px 4px 0;color:#6b7280">Amount due</td><td><b>${fmt(inv.balance)}</b></td></tr>
        <tr><td style="padding:4px 16px 4px 0;color:#6b7280">Due date</td><td>${esc(inv.due_date)}</td></tr></table>
        <p><a href="${url}" style="background:#1f6f5c;color:#fff;padding:11px 20px;border-radius:6px;text-decoration:none;display:inline-block">${payLine}</a></p>`),
    });
    run('UPDATE invoices SET sent_at=? WHERE id=?', new Date().toISOString(), inv.id);
    return { ok: true, to };
  });

  // ---------- public pages ----------
  const html = (status, body) => raw(status, body, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://checkout.stripe.com; base-uri 'none'" });

  function payPage(inv, notice) {
    const canPay = inv.balance > 0 && stripeReady();
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Invoice #${esc(inv.number)} · ${esc(company())}</title>
<style>body{font:15px/1.5 system-ui,Segoe UI,Roboto,sans-serif;background:#f5f6f8;color:#1d2330;margin:0;padding:24px}
.box{background:#fff;max-width:760px;margin:auto;border:1px solid #e3e6ea;border-radius:10px;padding:28px}
.top{display:flex;justify-content:space-between;gap:20px;flex-wrap:wrap}table{width:100%;border-collapse:collapse;margin:18px 0}
th,td{padding:8px;border-bottom:1px solid #e3e6ea;text-align:left}th{font-size:12px;color:#6b7280}.n{text-align:right;white-space:nowrap}
.tot td{font-weight:700;border-top:2px solid #1d2330}.muted{color:#6b7280}.pay{background:#1f6f5c;color:#fff;border:0;border-radius:8px;padding:13px 28px;font-size:16px;cursor:pointer}
.notice{padding:12px 16px;border-radius:8px;margin-bottom:16px;background:#e3f4ea;color:#176b3a}.badge{font-weight:700}
@media print{.noprint{display:none}body{background:#fff;padding:0}.box{border:0}}</style></head><body><div class="box">
${notice ? `<div class="notice">${esc(notice)}</div>` : ''}
<div class="top"><div><h2 style="margin:0">${esc(company())}</h2><div class="muted">${esc(setting('company_address') || '').replace(/\n/g, '<br>')}</div></div>
<div style="text-align:right"><b style="font-size:20px">INVOICE</b><br>No. ${esc(inv.number)}<br>Date: ${esc(inv.date)}<br>Due: ${esc(inv.due_date)}<br>
<span class="badge">${inv.balance <= 0 ? 'PAID' : inv.status === 'Overdue' ? 'OVERDUE' : 'DUE'}</span></div></div>
<p><span class="muted">Bill to</span><br><b>${esc(inv.party_name)}</b><br>${esc(inv.party_address || '').replace(/\n/g, '<br>')}</p>
<table><tr><th>Description</th><th class="n">Qty</th><th class="n">Rate</th><th class="n">Amount</th></tr>
${inv.items.map((i) => `<tr><td>${esc(i.description)}</td><td class="n">${i.qty}</td><td class="n">${fmt(i.rate)}</td><td class="n">${fmt(i.amount)}</td></tr>`).join('')}
${inv.tax ? `<tr><td colspan=3 class="n">Subtotal</td><td class="n">${fmt(inv.total - inv.tax)}</td></tr><tr><td colspan=3 class="n">Tax (${inv.tax_rate}%)</td><td class="n">${fmt(inv.tax)}</td></tr>` : ''}
<tr class="tot"><td colspan=3 class="n">Total</td><td class="n">${fmt(inv.total)}</td></tr>
<tr><td colspan=3 class="n">Paid</td><td class="n">${fmt(inv.paid)}</td></tr>
<tr class="tot"><td colspan=3 class="n">Balance due</td><td class="n">${fmt(inv.balance)}</td></tr></table>
${inv.notes ? `<p>${esc(inv.notes)}</p>` : ''}
<div class="noprint" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
${canPay ? `<form method="post" action="/pay/${esc(inv.public_token)}/checkout"><button class="pay">Pay ${fmt(inv.balance)} online</button></form><span class="muted">Secure payment by card or bank, processed by Stripe.</span>` : ''}
${inv.balance > 0 && !canPay ? '<span class="muted">Please contact us for payment options.</span>' : ''}
</div></div></body></html>`;
  }

  on('GET', '/pay/:token', async (p, b, q) => {
    let notice = '';
    const inv0 = invoiceByToken(p.token);
    if (q.get('session_id')) {
      try {
        const r = await recordSession(q.get('session_id'));
        notice = r === 'pending' ? 'Thank you! Your bank payment is processing; this invoice will show as paid once it clears.'
          : r === 'recorded' || r === 'already' ? 'Thank you! Your payment was received.' : '';
      } catch (e) { console.error('Stripe confirm failed:', e.message); notice = 'Thank you! Your payment is being confirmed.'; }
    } else if (q.get('canceled')) notice = '';
    return html(200, payPage(invoiceByToken(p.token) || inv0, notice));
  }, { public: true });

  on('POST', '/pay/:token/checkout', async (p) => {
    const inv = invoiceByToken(p.token);
    if (inv.balance <= 0) return raw(303, '', { Location: `/pay/${p.token}` });
    const base = `${publicUrl()}/pay/${p.token}`;
    const session = await stripe('POST', 'checkout/sessions', {
      mode: 'payment',
      line_items: { 0: { quantity: 1, price_data: { currency: currency().toLowerCase(), unit_amount: toMinor(inv.balance),
        product_data: { name: `Invoice #${inv.number}`, description: `${company()} — ${inv.party_name}`.slice(0, 250) } } } },
      customer_email: inv.party_email || undefined,
      client_reference_id: String(inv.id),
      metadata: { invoice_id: String(inv.id), invoice_number: inv.number },
      payment_intent_data: { metadata: { invoice_id: String(inv.id), invoice_number: inv.number }, description: `Invoice #${inv.number}` },
      success_url: `${base}?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${base}?canceled=1`,
    });
    return raw(303, '', { Location: session.url });
  }, { public: true });

  on('POST', '/stripe/webhook', async (p, b, q, req) => {
    verifyStripeSignature(req.rawBody, req.headers['stripe-signature']);
    const event = JSON.parse(req.rawBody);
    if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type)) await recordSession(event.data.object.id);
    return { received: true };
  }, { public: true });

  return { sent, recordSession };
};
