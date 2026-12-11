// HtecBooks — small-business double-entry accounting app (internal use).
// Node 22.5+ (built-in node:sqlite + http). Only dependency: nodemailer (email).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

loadEnvFile(path.join(__dirname, '.env'));
const PORT = process.env.PORT || 3000;
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data', 'htecbooks.db');
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA foreign_keys = ON');
db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
migrate();
seed();

// ---------- helpers ----------
const all = (sql, ...p) => db.prepare(sql).all(...p);
const get = (sql, ...p) => db.prepare(sql).get(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);
const round = (n) => Math.round((Number(n) || 0) * 100) / 100;
class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
const bad = (m) => { throw new HttpError(400, m); };

function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

function accountByCode(code) {
  const a = get('SELECT * FROM accounts WHERE code = ?', code);
  if (!a) bad(`System account ${code} missing`);
  return a.id;
}

// Post a balanced journal entry. lines: [{account_id, debit, credit, memo}]
function postJournal({ date, memo, source_type, source_id }, lines) {
  lines = lines.map((l) => ({ ...l, debit: round(l.debit), credit: round(l.credit) }))
    .filter((l) => l.debit || l.credit);
  if (!lines.length) bad('Journal entry has no lines');
  const dr = round(lines.reduce((s, l) => s + l.debit, 0));
  const cr = round(lines.reduce((s, l) => s + l.credit, 0));
  if (dr !== cr) bad(`Entry not balanced: debits ${dr} ≠ credits ${cr}`);
  for (const l of lines) if (!get('SELECT 1 FROM accounts WHERE id=?', l.account_id)) bad('Unknown account');
  const { lastInsertRowid: jid } = run(
    'INSERT INTO journal_entries(date, memo, source_type, source_id) VALUES (?,?,?,?)',
    date, memo || '', source_type || 'manual', source_id ?? null);
  for (const l of lines)
    run('INSERT INTO journal_lines(entry_id, account_id, debit, credit, memo) VALUES (?,?,?,?,?)',
      jid, l.account_id, l.debit, l.credit, l.memo || '');
  return Number(jid);
}
const unpost = (type, id) => run('DELETE FROM journal_entries WHERE source_type=? AND source_id=?', type, id);

function cleanItems(items) {
  if (!Array.isArray(items) || !items.length) bad('At least one line item is required');
  return items.map((i) => {
    const qty = Number(i.qty ?? 1), rate = Number(i.rate ?? 0);
    if (!i.account_id) bad('Each line needs an account');
    return { description: i.description || '', account_id: Number(i.account_id), qty, rate, amount: round(qty * rate) };
  });
}

// ---------- documents (invoices & bills share logic) ----------
const DOCS = {
  invoice: { table: 'invoices', party: 'customer_id', partyTable: 'customers', control: '1200', payTable: 'payments' },
  bill: { table: 'bills', party: 'vendor_id', partyTable: 'vendors', control: '2000', payTable: 'bill_payments' },
};

function docWithStatus(kind, row) {
  const d = DOCS[kind];
  const paid = round(get(`SELECT COALESCE(SUM(amount),0) s FROM ${d.payTable} WHERE doc_id=?`, row.id).s);
  const balance = round(row.total - paid);
  const today = new Date().toISOString().slice(0, 10);
  const status = balance <= 0 ? 'Paid' : paid > 0 ? 'Partial' : row.due_date < today ? 'Overdue' : 'Open';
  return { ...row, paid, balance, status };
}

function listDocs(kind) {
  const d = DOCS[kind];
  return all(`SELECT x.*, p.name party_name FROM ${d.table} x JOIN ${d.partyTable} p ON p.id=x.${d.party}
              ORDER BY x.date DESC, x.id DESC`).map((r) => docWithStatus(kind, r));
}

function getDoc(kind, id) {
  const d = DOCS[kind];
  const row = get(`SELECT x.*, p.name party_name, p.email party_email, p.address party_address
                   FROM ${d.table} x JOIN ${d.partyTable} p ON p.id=x.${d.party} WHERE x.id=?`, id);
  if (!row) throw new HttpError(404, 'Not found');
  row.items = all('SELECT * FROM doc_items WHERE doc_type=? AND doc_id=?', kind, id);
  row.payments = all(`SELECT y.*, a.name account_name FROM ${d.payTable} y JOIN accounts a ON a.id=y.account_id WHERE doc_id=?`, id);
  return docWithStatus(kind, row);
}

function saveDoc(kind, body, id) {
  const d = DOCS[kind];
  if (!body[d.party]) bad(`${d.party.replace('_id', '')} is required`);
  if (!body.date) bad('Date is required');
  const items = cleanItems(body.items);
  const total = round(items.reduce((s, i) => s + i.amount, 0));
  const taxRate = Number(body.tax_rate || 0);
  const tax = kind === 'invoice' ? round(total * taxRate / 100) : 0;
  return tx(() => {
    const fields = [body[d.party], body.number || '', body.date, body.due_date || body.date, body.notes || '', taxRate, tax, round(total + tax)];
    if (id) {
      const ex = getDoc(kind, id);
      if (ex.imported) bad('This was imported from QuickBooks as an open balance and cannot be edited. Record payments against it, or delete it.');
      if (round(total + tax) < ex.paid) bad('New total is less than amount already paid');
      run(`UPDATE ${d.table} SET ${d.party}=?, number=?, date=?, due_date=?, notes=?, tax_rate=?, tax=?, total=? WHERE id=?`, ...fields, id);
      run('DELETE FROM doc_items WHERE doc_type=? AND doc_id=?', kind, id);
      unpost(kind, id);
    } else {
      id = Number(run(`INSERT INTO ${d.table}(${d.party}, number, date, due_date, notes, tax_rate, tax, total) VALUES (?,?,?,?,?,?,?,?)`, ...fields).lastInsertRowid);
      if (!body.number) run(`UPDATE ${d.table} SET number=? WHERE id=?`, String(1000 + id), id);
    }
    for (const i of items)
      run('INSERT INTO doc_items(doc_type, doc_id, description, account_id, qty, rate, amount) VALUES (?,?,?,?,?,?,?)',
        kind, id, i.description, i.account_id, i.qty, i.rate, i.amount);
    const control = accountByCode(d.control);
    const num = get(`SELECT number FROM ${d.table} WHERE id=?`, id).number;
    const lines = kind === 'invoice'
      ? [{ account_id: control, debit: total + tax }, ...items.map((i) => ({ account_id: i.account_id, credit: i.amount, memo: i.description })),
         ...(tax ? [{ account_id: accountByCode('2200'), credit: tax, memo: 'Sales tax' }] : [])]
      : [{ account_id: control, credit: total }, ...items.map((i) => ({ account_id: i.account_id, debit: i.amount, memo: i.description }))];
    postJournal({ date: body.date, memo: `${kind === 'invoice' ? 'Invoice' : 'Bill'} #${num}`, source_type: kind, source_id: id }, lines);
    return getDoc(kind, id);
  });
}

function deleteDoc(kind, id) {
  const d = DOCS[kind];
  tx(() => {
    for (const p of all(`SELECT id FROM ${d.payTable} WHERE doc_id=?`, id)) { unpost(`${kind}_payment`, p.id); unpost('stripe_fee', p.id); }
    run(`DELETE FROM ${d.payTable} WHERE doc_id=?`, id);
    run('DELETE FROM doc_items WHERE doc_type=? AND doc_id=?', kind, id);
    unpost(kind, id);
    run(`DELETE FROM ${d.table} WHERE id=?`, id);
  });
}

function payDoc(kind, id, body) {
  const d = DOCS[kind];
  const doc = getDoc(kind, id);
  const amount = round(body.amount);
  if (amount <= 0) bad('Amount must be positive');
  if (amount > doc.balance) bad(`Amount exceeds balance due (${doc.balance})`);
  if (!body.account_id) bad('Choose a deposit / payment account');
  return tx(() => {
    if (!body.date) bad('Date is required');
    const pid = Number(run(`INSERT INTO ${d.payTable}(doc_id, date, amount, account_id, reference${kind === 'invoice' ? ', stripe_ref' : ''}) VALUES (?,?,?,?,?${kind === 'invoice' ? ',?' : ''})`,
      id, body.date, amount, body.account_id, body.reference || '', ...(kind === 'invoice' ? [body.stripe_ref ?? null] : [])).lastInsertRowid);
    if (body.fee > 0) postJournal({ date: body.date, memo: `Stripe fee, invoice #${doc.number}`, source_type: 'stripe_fee', source_id: pid },
      [{ account_id: accountByCode('6100'), debit: body.fee }, { account_id: Number(body.account_id), credit: body.fee }]);
    const control = accountByCode(d.control);
    const bank = Number(body.account_id);
    postJournal({ date: body.date, memo: `Payment ${kind === 'invoice' ? 'received for invoice' : 'made for bill'} #${doc.number}`, source_type: `${kind}_payment`, source_id: pid },
      kind === 'invoice' ? [{ account_id: bank, debit: amount }, { account_id: control, credit: amount }]
                         : [{ account_id: control, debit: amount }, { account_id: bank, credit: amount }]);
    return getDoc(kind, id);
  });
}

// ---------- expenses / deposits (direct bank transactions) ----------
function saveExpense(body, id) {
  if (!body.date || !body.account_id || !body.category_id) bad('Date, paid-from account and category are required');
  const amount = round(body.amount);
  if (amount <= 0) bad('Amount must be positive');
  return tx(() => {
    const f = [body.date, body.payee || '', Number(body.account_id), Number(body.category_id), amount, body.memo || ''];
    if (id) { run('UPDATE expenses SET date=?, payee=?, account_id=?, category_id=?, amount=?, memo=? WHERE id=?', ...f, id); unpost('expense', id); }
    else id = Number(run('INSERT INTO expenses(date, payee, account_id, category_id, amount, memo) VALUES (?,?,?,?,?,?)', ...f).lastInsertRowid);
    postJournal({ date: body.date, memo: `Expense: ${body.payee || ''} ${body.memo || ''}`.trim(), source_type: 'expense', source_id: id },
      [{ account_id: f[3], debit: amount }, { account_id: f[2], credit: amount }]);
    return get('SELECT * FROM expenses WHERE id=?', id);
  });
}

// ---------- reports ----------
// Balance per account, sign-normalised so the "natural" side is positive.
function balances(from, to) {
  const rows = all(`SELECT a.*, COALESCE(SUM(l.debit),0) dr, COALESCE(SUM(l.credit),0) cr
    FROM accounts a LEFT JOIN (journal_lines l JOIN journal_entries e ON e.id=l.entry_id AND e.date>=? AND e.date<=?) ON l.account_id=a.id
    GROUP BY a.id ORDER BY a.code`, from || '0000-01-01', to || '9999-12-31');
  return rows.map((r) => {
    const debitNormal = r.type === 'Asset' || r.type === 'Expense';
    return { ...r, dr: round(r.dr), cr: round(r.cr), balance: round(debitNormal ? r.dr - r.cr : r.cr - r.dr) };
  });
}

function profitLoss(from, to) {
  const b = balances(from, to);
  const income = b.filter((a) => a.type === 'Income' && a.balance);
  const expenses = b.filter((a) => a.type === 'Expense' && a.balance);
  const ti = round(income.reduce((s, a) => s + a.balance, 0));
  const te = round(expenses.reduce((s, a) => s + a.balance, 0));
  return { from, to, income, expenses, totalIncome: ti, totalExpenses: te, netIncome: round(ti - te) };
}

function balanceSheet(asOf) {
  const b = balances(null, asOf);
  const pick = (t) => b.filter((a) => a.type === t && a.balance);
  const sum = (xs) => round(xs.reduce((s, a) => s + a.balance, 0));
  const assets = pick('Asset'), liabilities = pick('Liability'), equity = pick('Equity');
  const netIncome = profitLoss(null, asOf).netIncome;
  equity.push({ code: '', name: 'Retained earnings / net income', balance: netIncome });
  return { asOf, assets, liabilities, equity, totalAssets: sum(assets), totalLiabilities: sum(liabilities), totalEquity: sum(equity) };
}

function aging(kind) {
  const today = new Date();
  const buckets = {};
  for (const d of listDocs(kind).filter((x) => x.balance > 0)) {
    const days = Math.floor((today - new Date(d.due_date)) / 86400000);
    const k = days <= 0 ? 'current' : days <= 30 ? 'd1_30' : days <= 60 ? 'd31_60' : days <= 90 ? 'd61_90' : 'd90';
    const r = (buckets[d.party_name] ||= { name: d.party_name, current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90: 0, total: 0 });
    r[k] = round(r[k] + d.balance); r.total = round(r.total + d.balance);
  }
  return Object.values(buckets);
}

function ledger(accountId, from, to) {
  const a = get('SELECT * FROM accounts WHERE id=?', accountId);
  if (!a) throw new HttpError(404, 'Not found');
  const debitNormal = a.type === 'Asset' || a.type === 'Expense';
  const open = balances('0000-01-01', prevDay(from)).find((x) => x.id === a.id).balance;
  let bal = from ? open : 0;
  const rows = all(`SELECT e.id entry_id, e.date, e.memo entry_memo, e.source_type, e.source_id, l.debit, l.credit, l.memo
    FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id WHERE l.account_id=? AND e.date>=? AND e.date<=? ORDER BY e.date, e.id`,
    accountId, from || '0000-01-01', to || '9999-12-31').map((r) => {
    bal = round(bal + (debitNormal ? r.debit - r.credit : r.credit - r.debit));
    return { ...r, balance: bal };
  });
  return { account: a, opening: from ? open : 0, rows };
}
function prevDay(d) {
  if (!d) return '0000-01-01';
  const x = new Date(d); x.setDate(x.getDate() - 1); return x.toISOString().slice(0, 10);
}

function dashboard() {
  const y = new Date().getFullYear();
  const b = balances();
  const cash = round(b.filter((a) => a.subtype === 'Bank').reduce((s, a) => s + a.balance, 0));
  const inv = listDocs('invoice'), bills = listDocs('bill');
  const months = [];
  for (let m = 0; m < 12; m++) {
    const from = `${y}-${String(m + 1).padStart(2, '0')}-01`;
    const to = `${y}-${String(m + 1).padStart(2, '0')}-31`;
    const p = profitLoss(from, to);
    months.push({ month: from.slice(0, 7), income: p.totalIncome, expenses: p.totalExpenses });
  }
  return {
    cash,
    receivable: round(inv.reduce((s, d) => s + d.balance, 0)),
    overdueReceivable: round(inv.filter((d) => d.status === 'Overdue').reduce((s, d) => s + d.balance, 0)),
    payable: round(bills.reduce((s, d) => s + d.balance, 0)),
    ytd: profitLoss(`${y}-01-01`, `${y}-12-31`),
    months,
    banks: b.filter((a) => a.subtype === 'Bank'),
  };
}

// ---------- CRUD for simple entities ----------
const ENTITIES = {
  customers: ['name', 'email', 'phone', 'address', 'notes'],
  vendors: ['name', 'email', 'phone', 'address', 'notes'],
  accounts: ['code', 'name', 'type', 'subtype', 'description'],
};
const ACCOUNT_TYPES = ['Asset', 'Liability', 'Equity', 'Income', 'Expense'];

function saveEntity(t, body, id) {
  const cols = ENTITIES[t];
  if (!body.name) bad('Name is required');
  if (t === 'accounts') {
    if (!ACCOUNT_TYPES.includes(body.type)) bad('Invalid account type');
    if (!body.code) bad('Code is required');
    if (id && get('SELECT system FROM accounts WHERE id=?', id)?.system && body.type !== get('SELECT type FROM accounts WHERE id=?', id).type)
      bad('Cannot change the type of a system account');
  }
  const vals = cols.map((c) => body[c] ?? '');
  try {
    if (id) run(`UPDATE ${t} SET ${cols.map((c) => c + '=?').join(',')} WHERE id=?`, ...vals, id);
    else id = Number(run(`INSERT INTO ${t}(${cols}) VALUES (${cols.map(() => '?')})`, ...vals).lastInsertRowid);
  } catch (e) { if (/UNIQUE/.test(e.message)) bad('That code is already in use'); throw e; }
  return get(`SELECT * FROM ${t} WHERE id=?`, id);
}
function deleteEntity(t, id) {
  if (t === 'accounts') {
    if (get('SELECT system FROM accounts WHERE id=?', id)?.system) bad('System accounts cannot be deleted');
    if (get('SELECT 1 FROM journal_lines WHERE account_id=? LIMIT 1', id)) bad('Account has transactions; it cannot be deleted');
  }
  try { run(`DELETE FROM ${t} WHERE id=?`, id); }
  catch (e) { if (/FOREIGN KEY/.test(e.message)) bad('This record is used by transactions and cannot be deleted'); throw e; }
}

// ---------- router ----------
const routes = [];
const on = (method, pattern, fn, opts = {}) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn, opts });

for (const t of Object.keys(ENTITIES)) {
  on('GET', `/api/${t}`, () => all(`SELECT * FROM ${t} ORDER BY ${t === 'accounts' ? 'code' : 'name'}`));
  on('POST', `/api/${t}`, (p, b) => saveEntity(t, b));
  on('PUT', `/api/${t}/:id`, (p, b) => saveEntity(t, b, Number(p.id)));
  on('DELETE', `/api/${t}/:id`, (p) => (deleteEntity(t, Number(p.id)), { ok: true }));
}
for (const [kind, plural] of [['invoice', 'invoices'], ['bill', 'bills']]) {
  on('GET', `/api/${plural}`, () => listDocs(kind));
  on('GET', `/api/${plural}/:id`, (p) => getDoc(kind, Number(p.id)));
  on('POST', `/api/${plural}`, (p, b) => saveDoc(kind, b));
  on('PUT', `/api/${plural}/:id`, (p, b) => saveDoc(kind, b, Number(p.id)));
  on('DELETE', `/api/${plural}/:id`, (p) => (deleteDoc(kind, Number(p.id)), { ok: true }));
  on('POST', `/api/${plural}/:id/payments`, (p, b) => payDoc(kind, Number(p.id), b));
}
on('GET', '/api/expenses', () => all(`SELECT x.*, a.name account_name, c.name category_name FROM expenses x
  JOIN accounts a ON a.id=x.account_id JOIN accounts c ON c.id=x.category_id ORDER BY x.date DESC, x.id DESC`));
on('POST', '/api/expenses', (p, b) => saveExpense(b));
on('PUT', '/api/expenses/:id', (p, b) => saveExpense(b, Number(p.id)));
on('DELETE', '/api/expenses/:id', (p) => (tx(() => { unpost('expense', Number(p.id)); run('DELETE FROM expenses WHERE id=?', p.id); }), { ok: true }));

on('GET', '/api/journal', () => all('SELECT * FROM journal_entries ORDER BY date DESC, id DESC LIMIT 500').map((e) => ({
  ...e, lines: all('SELECT l.*, a.code, a.name account_name FROM journal_lines l JOIN accounts a ON a.id=l.account_id WHERE entry_id=?', e.id) })));
on('POST', '/api/journal', (p, b) => {
  if (!b.date) bad('Date is required');
  return { id: tx(() => postJournal({ date: b.date, memo: b.memo, source_type: 'manual' }, b.lines || [])) };
});
on('DELETE', '/api/journal/:id', (p) => {
  const e = get('SELECT * FROM journal_entries WHERE id=?', p.id);
  if (e && e.source_type !== 'manual') bad('Only manual entries can be deleted here; delete the source invoice/bill/expense instead');
  run('DELETE FROM journal_entries WHERE id=?', p.id); return { ok: true };
});

on('GET', '/api/dashboard', () => dashboard());
on('GET', '/api/reports/pl', (p, b, q) => profitLoss(q.get('from'), q.get('to')));
on('GET', '/api/reports/bs', (p, b, q) => balanceSheet(q.get('asOf')));
on('GET', '/api/reports/tb', (p, b, q) => balances(null, q.get('asOf')).filter((a) => a.dr || a.cr));
on('GET', '/api/reports/ar-aging', () => aging('invoice'));
on('GET', '/api/reports/ap-aging', () => aging('bill'));
on('GET', '/api/reports/ledger/:id', (p, b, q) => ledger(Number(p.id), q.get('from'), q.get('to')));
on('GET', '/api/settings', () => Object.fromEntries(all('SELECT key, value FROM settings').map((r) => [r.key, r.value])));
on('PUT', '/api/settings', (p, b) => { for (const [k, v] of Object.entries(b)) run('INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)', k, String(v)); return { ok: true }; });
on('GET', '/api/export', () => Object.fromEntries(['settings', 'accounts', 'customers', 'vendors', 'invoices', 'bills', 'doc_items', 'payments', 'bill_payments', 'expenses', 'journal_entries', 'journal_lines'].map((t) => [t, all(`SELECT * FROM ${t}`)])));

// ---------- feature modules ----------
// Each module gets the shared context and registers its own routes.
const ctx = { db, all, get, run, tx, round, bad, HttpError, postJournal, unpost, accountByCode, getDoc, payDoc, on, raw,
  setting: (k) => get('SELECT value FROM settings WHERE key=?', k)?.value,
  publicUrl: () => (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '') };
const auth = require('./lib/auth')(ctx);
require('./lib/qb-import')(ctx);
require('./lib/online')(ctx);

// ---------- HTTP ----------
// A handler returns a plain object (sent as JSON) or raw(status, body, headers).
function raw(status, body, headers = {}) { return { __raw: true, status, body, headers }; }
const MAX_BODY = 60 * 1024 * 1024;
const SECURITY_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' };
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const reply = (status, body, headers = {}) => {
    res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
    res.end(body);
  };
  const json = (status, data) => reply(status, JSON.stringify(data), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  const route = routes.find((r) => r.method === req.method && r.re.test(url.pathname));
  if (!route) {
    if (url.pathname.startsWith('/api/')) return json(404, { error: 'Not found' });
    return serveStatic(url.pathname, reply);
  }
  try {
    // Read the body (raw kept for Stripe signature checks).
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX_BODY) throw new HttpError(413, 'Upload too large'); chunks.push(c); }
    req.rawBody = Buffer.concat(chunks).toString('utf8');
    req.ip = (process.env.TRUST_PROXY ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '') || req.socket.remoteAddress;
    let body = {};
    const ctype = req.headers['content-type'] || '';
    if (req.rawBody && ctype.includes('application/json')) {
      try { body = JSON.parse(req.rawBody); } catch { return json(400, { error: 'Invalid JSON' }); }
    } else if (req.rawBody && ctype.includes('application/x-www-form-urlencoded')) body = Object.fromEntries(new URLSearchParams(req.rawBody));
    if (!route.opts.public) {
      req.user = auth.userFromRequest(req);
      if (!req.user) return json(401, { error: 'Please sign in' });
      // CSRF defence: state-changing API calls must be JSON (browsers can't send that cross-site without CORS).
      if (req.method !== 'GET' && !ctype.includes('application/json')) return json(415, { error: 'JSON required' });
    }
    const out = await route.fn(url.pathname.match(route.re).groups || {}, body, url.searchParams, req);
    if (out && out.__raw) return reply(out.status, out.body, out.headers);
    json(200, out ?? { ok: true });
  } catch (e) {
    if (!e.status) console.error(e);
    const msg = e.status ? e.message : 'Internal error: ' + e.message;
    if (url.pathname.startsWith('/api/')) json(e.status || 500, { error: msg });
    else reply(e.status || 500, `<p>${String(msg).replace(/</g, '&lt;')}</p>`, { 'Content-Type': 'text/html; charset=utf-8' });
  }
});

function serveStatic(pathname, reply) {
  const root = path.join(__dirname, 'public');
  const file = path.join(root, path.normalize(pathname === '/' ? '/index.html' : pathname));
  if (!file.startsWith(root + path.sep)) return reply(404, 'Not found');
  fs.readFile(file, (err, data) => {
    if (err) return reply(404, 'Not found');
    reply(200, data, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  });
}

if (require.main === module) server.listen(PORT, () => {
  console.log(`HtecBooks running at http://localhost:${PORT}`);
  if (process.env.PUBLIC_URL) console.log(`Public address: ${process.env.PUBLIC_URL}`);
});
module.exports = { server, db };

// ---------- startup helpers ----------
// Minimal .env loader: KEY=value lines; real environment variables win.
function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2]; if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

// Bring older databases up to the current schema.
function migrate() {
  const addColumn = (table, col, def) => {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  };
  for (const t of ['invoices', 'bills']) addColumn(t, 'imported', 'INTEGER DEFAULT 0');
  addColumn('invoices', 'public_token', 'TEXT');
  addColumn('invoices', 'sent_at', 'TEXT');
  addColumn('payments', 'stripe_ref', 'TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ix_pay_stripe ON payments(stripe_ref) WHERE stripe_ref IS NOT NULL');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ix_inv_token ON invoices(public_token) WHERE public_token IS NOT NULL');
  if (db.prepare('SELECT COUNT(*) n FROM accounts').get().n && !db.prepare("SELECT 1 FROM accounts WHERE code='1060'").get())
    db.prepare("INSERT INTO accounts(code,name,type,subtype,system) VALUES ('1060','Stripe Balance','Asset','Bank',1)").run();
}

// ---------- default chart of accounts ----------
function seed() {
  if (db.prepare('SELECT COUNT(*) n FROM accounts').get().n) return;
  const coa = [
    ['1000', 'Checking', 'Asset', 'Bank', 1], ['1010', 'Savings', 'Asset', 'Bank', 0], ['1050', 'Petty Cash', 'Asset', 'Bank', 0], ['1060', 'Stripe Balance', 'Asset', 'Bank', 1],
    ['1200', 'Accounts Receivable', 'Asset', 'Receivable', 1], ['1300', 'Inventory', 'Asset', 'Current', 0],
    ['1500', 'Equipment', 'Asset', 'Fixed', 0], ['1550', 'Accumulated Depreciation', 'Asset', 'Fixed', 0],
    ['2000', 'Accounts Payable', 'Liability', 'Payable', 1], ['2100', 'Credit Card', 'Liability', 'Credit Card', 0],
    ['2200', 'Sales Tax Payable', 'Liability', 'Current', 1], ['2300', 'Payroll Liabilities', 'Liability', 'Current', 0],
    ['2500', 'Loans Payable', 'Liability', 'Long-term', 0],
    ['3000', "Owner's Equity", 'Equity', 'Equity', 1], ['3100', "Owner's Draw", 'Equity', 'Equity', 0], ['3900', 'Opening Balance Equity', 'Equity', 'Equity', 1],
    ['4000', 'Sales', 'Income', 'Operating', 0], ['4100', 'Service Revenue', 'Income', 'Operating', 0], ['4900', 'Other Income', 'Income', 'Other', 0],
    ['5000', 'Cost of Goods Sold', 'Expense', 'COGS', 0],
    ['6000', 'Advertising & Marketing', 'Expense', 'Operating', 0], ['6100', 'Bank Fees', 'Expense', 'Operating', 0],
    ['6200', 'Insurance', 'Expense', 'Operating', 0], ['6300', 'Office Supplies', 'Expense', 'Operating', 0],
    ['6400', 'Professional Fees', 'Expense', 'Operating', 0], ['6500', 'Rent', 'Expense', 'Operating', 0],
    ['6600', 'Utilities', 'Expense', 'Operating', 0], ['6700', 'Wages & Salaries', 'Expense', 'Operating', 0],
    ['6800', 'Travel & Meals', 'Expense', 'Operating', 0], ['6900', 'Software & Subscriptions', 'Expense', 'Operating', 0],
    ['7000', 'Depreciation', 'Expense', 'Operating', 0], ['7100', 'Taxes & Licenses', 'Expense', 'Operating', 0],
  ];
  const s = db.prepare('INSERT INTO accounts(code,name,type,subtype,system) VALUES (?,?,?,?,?)');
  for (const a of coa) s.run(...a);
  db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES ('company_name','My Company'),('currency','USD')").run();
}
