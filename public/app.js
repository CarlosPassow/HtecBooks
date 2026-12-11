// HtecBooks front-end: vanilla JS single-page app.
const $ = (s, el = document) => el.querySelector(s);
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
let settings = { currency: 'USD', company_name: 'My Company' };
const money = (n) => { const v = Number(n || 0); const s = v.toLocaleString(undefined, { style: 'currency', currency: settings.currency || 'USD' }); return v < 0 ? `<span class="neg">${s}</span>` : s; };

async function api(path, opts = {}) {
  const res = await fetch('/api' + path, { method: opts.method || 'GET', headers: { 'Content-Type': 'application/json' }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await res.json().catch(() => ({ error: `Server error (${res.status})` }));
  if (res.status === 401 && !path.startsWith('/auth/')) { showLogin(); throw new Error('Please sign in'); }
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}
function toast(msg, err) { const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); clearTimeout(t._h); t._h = setTimeout(() => t.classList.add('hidden'), 3500); }
function modal(html, small) { const b = $('#modal-box'); b.className = 'modal-box' + (small ? ' small' : ''); b.innerHTML = html; $('#modal').classList.remove('hidden'); return b; }
function closeModal() { $('#modal').classList.add('hidden'); }
$('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(); });
const formData = (form) => Object.fromEntries(new FormData(form).entries());
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };
const opts = (list, sel, label = (x) => x.name) => list.map((x) => `<option value="${x.id}" ${String(x.id) === String(sel) ? 'selected' : ''}>${esc(label(x))}</option>`).join('');
const acctLabel = (a) => `${a.code} · ${a.name}`;

// ---------------- router ----------------
const views = {};
async function route() {
  const [, name = 'dashboard', ...rest] = location.hash.split('/');
  document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#/${name}`));
  app.innerHTML = '<p class="muted">Loading…</p>';
  try { await (views[name] || views.dashboard)(...rest); } catch (e) { app.innerHTML = `<p class="neg">${esc(e.message)}</p>`; }
}
window.addEventListener('hashchange', route);

// ---------------- dashboard ----------------
views.dashboard = async () => {
  const d = await api('/dashboard');
  const max = Math.max(1, ...d.months.flatMap((m) => [m.income, m.expenses]));
  app.innerHTML = `<h1>Dashboard</h1>
  <div class="kpis">
    <div class="card kpi"><div class="label">Cash in bank</div><div class="value">${money(d.cash)}</div></div>
    <div class="card kpi"><div class="label">Owed to you (A/R)</div><div class="value">${money(d.receivable)}</div><div class="muted">${money(d.overdueReceivable)} overdue</div></div>
    <div class="card kpi"><div class="label">You owe (A/P)</div><div class="value">${money(d.payable)}</div></div>
    <div class="card kpi"><div class="label">Net income (YTD)</div><div class="value">${money(d.ytd.netIncome)}</div><div class="muted">${money(d.ytd.totalIncome)} in · ${money(d.ytd.totalExpenses)} out</div></div>
  </div>
  <div class="card"><b>Income vs expenses — ${new Date().getFullYear()}</b>
    <div class="legend" style="margin-top:6px"><span><i style="background:var(--accent)"></i>Income</span><span><i style="background:#c9a227"></i>Expenses</span></div>
    <div class="bars">${d.months.map((m) => `<div class="m" title="${m.month}: income ${m.income}, expenses ${m.expenses}"><div class="pair">
      <div class="b i" style="height:${(m.income / max) * 100}%"></div><div class="b e" style="height:${(m.expenses / max) * 100}%"></div></div>
      <div class="lbl">${new Date(m.month + '-02').toLocaleString(undefined, { month: 'short' })}</div></div>`).join('')}</div>
  </div>
  <div class="card"><b>Bank accounts</b>
    <table><tr><th>Account</th><th class="num">Balance</th></tr>
    ${d.banks.map((b) => `<tr class="click" onclick="location.hash='#/ledger/${b.id}'"><td>${esc(acctLabel(b))}</td><td class="num">${money(b.balance)}</td></tr>`).join('')}</table>
  </div>`;
};

// ---------------- customers / vendors ----------------
function partyView(kind, title) {
  return async () => {
    const [rows, docs] = await Promise.all([api('/' + kind), api(kind === 'customers' ? '/invoices' : '/bills')]);
    const owed = {}; for (const d of docs) owed[d.party_name] = (owed[d.party_name] || 0) + d.balance;
    app.innerHTML = `<h1>${title}<span class="spacer"></span><button class="primary" id="add">New ${title.slice(0, -1).toLowerCase()}</button></h1>
    <table><tr><th>Name</th><th>Email</th><th>Phone</th><th class="num">Open balance</th></tr>
    ${rows.map((r) => `<tr class="click" data-id="${r.id}"><td>${esc(r.name)}</td><td>${esc(r.email)}</td><td>${esc(r.phone)}</td><td class="num">${money(owed[r.name])}</td></tr>`).join('') || '<tr><td colspan=4 class="muted">None yet.</td></tr>'}</table>`;
    const edit = (r = {}) => {
      const b = modal(`<h2>${r.id ? 'Edit' : 'New'} ${title.slice(0, -1).toLowerCase()}</h2><form>
        <label>Name<input name="name" required value="${esc(r.name)}"></label>
        <div class="grid2"><label>Email<input name="email" type="email" value="${esc(r.email)}"></label><label>Phone<input name="phone" value="${esc(r.phone)}"></label></div>
        <label>Address<textarea name="address">${esc(r.address)}</textarea></label><label>Notes<textarea name="notes">${esc(r.notes)}</textarea></label>
        <div class="actions">${r.id ? '<button type="button" class="danger" id="del">Delete</button><span style="flex:1"></span>' : ''}<button type="button" onclick="closeModal()">Cancel</button><button class="primary">Save</button></div></form>`, true);
      $('form', b).onsubmit = guard(async (e) => { e.preventDefault(); await api(`/${kind}${r.id ? '/' + r.id : ''}`, { method: r.id ? 'PUT' : 'POST', body: formData(e.target) }); closeModal(); toast('Saved'); route(); });
      if (r.id) $('#del', b).onclick = guard(async () => { if (!confirm('Delete?')) return; await api(`/${kind}/${r.id}`, { method: 'DELETE' }); closeModal(); route(); });
    };
    $('#add').onclick = () => edit();
    app.querySelectorAll('tr[data-id]').forEach((tr) => (tr.onclick = () => edit(rows.find((r) => r.id == tr.dataset.id))));
  };
}
views.customers = partyView('customers', 'Customers');
views.vendors = partyView('vendors', 'Vendors');

// ---------------- invoices / bills ----------------
function docView(kind) {
  const isInv = kind === 'invoices';
  const T = isInv ? 'Invoice' : 'Bill', partyKey = isInv ? 'customer_id' : 'vendor_id', partyList = isInv ? 'customers' : 'vendors';
  return async (id) => {
    if (id) return showDoc(kind, id);
    const [rows] = await Promise.all([api('/' + kind)]);
    let filter = 'All';
    const draw = () => {
      const list = rows.filter((r) => filter === 'All' || (filter === 'Unpaid' ? r.balance > 0 : r.status === filter));
      app.innerHTML = `<h1>${T}s<span class="spacer"></span><button class="primary" id="add">New ${T.toLowerCase()}</button></h1>
      <div class="tabs">${['All', 'Unpaid', 'Overdue', 'Paid'].map((f) => `<button class="${f === filter ? 'on' : ''}" data-f="${f}">${f}</button>`).join('')}</div>
      <table><tr><th>Date</th><th>No.</th><th>${isInv ? 'Customer' : 'Vendor'}</th><th>Due</th><th class="num">Total</th><th class="num">Balance</th><th>Status</th></tr>
      ${list.map((r) => `<tr class="click" onclick="location.hash='#/${kind}/${r.id}'"><td>${r.date}</td><td>${esc(r.number)}</td><td>${esc(r.party_name)}</td><td>${r.due_date}</td><td class="num">${money(r.total)}</td><td class="num">${money(r.balance)}</td><td><span class="badge ${r.status}">${r.status}</span></td></tr>`).join('') || '<tr><td colspan=7 class="muted">Nothing here.</td></tr>'}</table>`;
      app.querySelectorAll('[data-f]').forEach((b) => (b.onclick = () => { filter = b.dataset.f; draw(); }));
      $('#add').onclick = guard(() => editDoc(kind));
    };
    draw();
  };

  async function showDoc(kind, id) {
    const d = await api(`/${kind}/${id}`);
    app.innerHTML = `<h1><a href="#/${kind}" class="btn">←</a> ${T} #${esc(d.number)} <span class="badge ${d.status}">${d.status}</span><span class="spacer"></span>
      ${d.balance > 0 ? `<button class="primary" id="pay">${isInv ? 'Receive payment' : 'Pay bill'}</button>` : ''}
      ${isInv ? '<button id="send">Email to customer</button><button id="link">Copy payment link</button>' : ''}
      ${d.imported ? '' : '<button id="edit">Edit</button>'}<button onclick="window.print()">Print</button><button class="danger" id="del">Delete</button></h1>
      ${d.imported ? '<p class="muted">Open balance imported from QuickBooks.</p>' : ''}
      ${isInv && d.sent_at ? `<p class="muted">Last emailed ${new Date(d.sent_at).toLocaleString()}</p>` : ''}
      <div class="card doc-print" id="printable">
        <div class="grid2"><div><b>${esc(settings.company_name)}</b><br><span class="muted">${esc(settings.company_address || '')}</span></div>
          <div style="text-align:right"><b style="font-size:20px">${T.toUpperCase()}</b><br>No. ${esc(d.number)}<br>Date: ${d.date}<br>Due: ${d.due_date}</div></div>
        <p><span class="muted">${isInv ? 'Bill to' : 'From'}:</span><br><b>${esc(d.party_name)}</b><br>${esc(d.party_address || '').replace(/\n/g, '<br>')}</p>
        <table><tr><th>Description</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amount</th></tr>
        ${d.items.map((i) => `<tr><td>${esc(i.description)}</td><td class="num">${i.qty}</td><td class="num">${money(i.rate)}</td><td class="num">${money(i.amount)}</td></tr>`).join('')}
        ${d.tax ? `<tr><td colspan=3 class="num">Subtotal</td><td class="num">${money(d.total - d.tax)}</td></tr><tr><td colspan=3 class="num">Tax (${d.tax_rate}%)</td><td class="num">${money(d.tax)}</td></tr>` : ''}
        <tr class="total"><td colspan=3 class="num">Total</td><td class="num">${money(d.total)}</td></tr>
        <tr><td colspan=3 class="num">Paid</td><td class="num">${money(d.paid)}</td></tr>
        <tr class="total"><td colspan=3 class="num">Balance due</td><td class="num">${money(d.balance)}</td></tr></table>
        ${d.notes ? `<p>${esc(d.notes)}</p>` : ''}
      </div>
      <h2>Payments</h2><table><tr><th>Date</th><th>Account</th><th>Reference</th><th class="num">Amount</th></tr>
      ${d.payments.map((p) => `<tr><td>${p.date}</td><td>${esc(p.account_name)}</td><td>${esc(p.reference)}</td><td class="num">${money(p.amount)}</td></tr>`).join('') || '<tr><td colspan=4 class="muted">No payments yet.</td></tr>'}</table>`;
    if ($('#edit')) $('#edit').onclick = guard(() => editDoc(kind, d));
    if (isInv) {
      $('#link').onclick = guard(async () => {
        const { url } = await api(`/invoices/${id}/link`);
        try { await navigator.clipboard.writeText(url); toast('Payment link copied'); } catch { prompt('Payment link for the customer:', url); }
      });
      $('#send').onclick = guard(async () => {
        const st = await api('/online/status');
        const b = modal(`<h2>Email invoice #${esc(d.number)}</h2>
          ${st.email ? '' : '<p class="neg">Email is not set up yet: see Settings → Online invoicing.</p>'}
          ${st.stripe ? '' : '<p class="muted">Online payments are not set up, so the email will link to the invoice without a Pay button.</p>'}
          <form><label>To<input name="to" value="${esc(d.party_email || '')}" required placeholder="customer@example.com"></label>
          <label>Subject<input name="subject" value="Invoice #${esc(d.number)} from ${esc(settings.company_name)}"></label>
          <label>Message<textarea name="message">Hello,

Please find invoice #${esc(d.number)} for ${money(d.balance).replace(/<[^>]+>/g, '')}, due ${d.due_date}. You can view and pay it online using the link below.

Thank you for your business.</textarea></label>
          <div class="actions"><button type="button" onclick="closeModal()">Cancel</button><button class="primary">Send</button></div></form>`, true);
        $('form', b).onsubmit = guard(async (e) => { e.preventDefault(); const r = await api(`/invoices/${id}/send`, { method: 'POST', body: formData(e.target) }); closeModal(); toast('Sent to ' + r.to); route(); });
      });
    }
    $('#del').onclick = guard(async () => { if (!confirm(`Delete this ${T.toLowerCase()} and its payments?`)) return; await api(`/${kind}/${id}`, { method: 'DELETE' }); location.hash = '#/' + kind; });
    if ($('#pay')) $('#pay').onclick = guard(async () => {
      const banks = (await api('/accounts')).filter((a) => a.subtype === 'Bank' || a.subtype === 'Credit Card');
      const b = modal(`<h2>${isInv ? 'Receive payment' : 'Pay bill'}</h2><form>
        <div class="grid2"><label>Date<input type="date" name="date" value="${today()}" required></label><label>Amount<input type="number" step="0.01" name="amount" value="${d.balance}" required></label></div>
        <label>${isInv ? 'Deposit to' : 'Paid from'}<select name="account_id">${opts(banks, null, acctLabel)}</select></label>
        <label>Reference / check no.<input name="reference"></label>
        <div class="actions"><button type="button" onclick="closeModal()">Cancel</button><button class="primary">Save payment</button></div></form>`, true);
      $('form', b).onsubmit = guard(async (e) => { e.preventDefault(); await api(`/${kind}/${id}/payments`, { method: 'POST', body: formData(e.target) }); closeModal(); toast('Payment recorded'); route(); });
    });
  }

  async function editDoc(kind, d) {
    const [parties, accounts] = await Promise.all([api('/' + partyList), api('/accounts')]);
    if (!parties.length) { toast(`Add a ${isInv ? 'customer' : 'vendor'} first`, true); location.hash = '#/' + partyList; return; }
    const lineAccts = accounts.filter((a) => (isInv ? a.type === 'Income' : ['Expense', 'Asset'].includes(a.type) && a.subtype !== 'Bank' && a.subtype !== 'Receivable'));
    d = d || { date: today(), due_date: addDays(today(), 30), items: [{ qty: 1, rate: 0, account_id: lineAccts[0]?.id }], tax_rate: settings.default_tax_rate || 0 };
    const line = (i = { qty: 1, rate: 0 }) => `<tr><td><input name="description" value="${esc(i.description)}" placeholder="Description"></td>
      <td><select name="account_id">${opts(lineAccts, i.account_id, acctLabel)}</select></td>
      <td style="width:80px"><input name="qty" type="number" step="any" value="${i.qty}"></td><td style="width:110px"><input name="rate" type="number" step="0.01" value="${i.rate}"></td>
      <td class="num amt" style="width:110px"></td><td><button type="button" class="link rm">✕</button></td></tr>`;
    const b = modal(`<h2>${d.id ? 'Edit' : 'New'} ${T.toLowerCase()}</h2><form>
      <div class="grid4"><label>${isInv ? 'Customer' : 'Vendor'}<select name="party">${opts(parties, d[partyKey])}</select></label>
        <label>Number<input name="number" value="${esc(d.number)}" placeholder="Auto"></label>
        <label>Date<input type="date" name="date" value="${d.date}" required></label><label>Due date<input type="date" name="due_date" value="${d.due_date}"></label></div>
      <table class="lines"><tr><th>Description</th><th>${isInv ? 'Income account' : 'Expense account'}</th><th>Qty</th><th>Rate</th><th class="num">Amount</th><th></th></tr>
      <tbody id="lines">${d.items.map(line).join('')}</tbody></table>
      <p><button type="button" id="addline">+ Add line</button></p>
      <div class="grid2"><label>Notes<textarea name="notes">${esc(d.notes)}</textarea></label>
        <div>${isInv ? `<label>Sales tax %<input name="tax_rate" type="number" step="0.001" value="${d.tax_rate || 0}"></label>` : ''}<div style="text-align:right;font-size:18px">Total: <b id="tot"></b></div></div></div>
      <div class="actions"><button type="button" onclick="closeModal()">Cancel</button><button class="primary">Save</button></div></form>`);
    const tbody = $('#lines', b);
    const recalc = () => {
      let t = 0; tbody.querySelectorAll('tr').forEach((tr) => { const a = (+$('[name=qty]', tr).value || 0) * (+$('[name=rate]', tr).value || 0); t += a; $('.amt', tr).innerHTML = money(a); });
      const tax = isInv ? t * (+$('[name=tax_rate]', b).value || 0) / 100 : 0; $('#tot', b).innerHTML = money(t + tax);
    };
    b.addEventListener('input', recalc);
    tbody.addEventListener('click', (e) => { if (e.target.classList.contains('rm') && tbody.children.length > 1) { e.target.closest('tr').remove(); recalc(); } });
    $('#addline', b).onclick = () => { tbody.insertAdjacentHTML('beforeend', line()); recalc(); };
    recalc();
    $('form', b).onsubmit = guard(async (e) => {
      e.preventDefault();
      const f = formData(e.target);
      const items = [...tbody.querySelectorAll('tr')].map((tr) => ({ description: $('[name=description]', tr).value, account_id: $('[name=account_id]', tr).value, qty: $('[name=qty]', tr).value, rate: $('[name=rate]', tr).value }));
      const body = { [partyKey]: f.party, number: f.number, date: f.date, due_date: f.due_date, notes: f.notes, tax_rate: f.tax_rate, items };
      const saved = await api(`/${kind}${d.id ? '/' + d.id : ''}`, { method: d.id ? 'PUT' : 'POST', body });
      closeModal(); toast('Saved'); location.hash = `#/${kind}/${saved.id}`; route();
    });
  }
}
views.invoices = docView('invoices');
views.bills = docView('bills');

// ---------------- expenses ----------------
views.expenses = async () => {
  const [rows, accounts] = await Promise.all([api('/expenses'), api('/accounts')]);
  app.innerHTML = `<h1>Expenses<span class="spacer"></span><button class="primary" id="add">New expense</button></h1>
  <p class="muted">Money paid straight from a bank or card account (no bill). For things you'll pay later, use Bills.</p>
  <table><tr><th>Date</th><th>Payee</th><th>Category</th><th>Paid from</th><th>Memo</th><th class="num">Amount</th></tr>
  ${rows.map((r) => `<tr class="click" data-id="${r.id}"><td>${r.date}</td><td>${esc(r.payee)}</td><td>${esc(r.category_name)}</td><td>${esc(r.account_name)}</td><td>${esc(r.memo)}</td><td class="num">${money(r.amount)}</td></tr>`).join('') || '<tr><td colspan=6 class="muted">No expenses yet.</td></tr>'}</table>`;
  const banks = accounts.filter((a) => a.subtype === 'Bank' || a.subtype === 'Credit Card');
  const cats = accounts.filter((a) => a.type === 'Expense' || (a.type === 'Asset' && a.subtype === 'Fixed') || a.code === '3100');
  const edit = (r = { date: today() }) => {
    const b = modal(`<h2>${r.id ? 'Edit' : 'New'} expense</h2><form>
      <div class="grid2"><label>Date<input type="date" name="date" value="${r.date}" required></label><label>Payee<input name="payee" value="${esc(r.payee)}"></label>
      <label>Paid from<select name="account_id">${opts(banks, r.account_id, acctLabel)}</select></label><label>Category<select name="category_id">${opts(cats, r.category_id, acctLabel)}</select></label></div>
      <label>Amount<input type="number" step="0.01" name="amount" value="${r.amount ?? ''}" required></label><label>Memo<input name="memo" value="${esc(r.memo)}"></label>
      <div class="actions">${r.id ? '<button type="button" class="danger" id="del">Delete</button><span style="flex:1"></span>' : ''}<button type="button" onclick="closeModal()">Cancel</button><button class="primary">Save</button></div></form>`, true);
    $('form', b).onsubmit = guard(async (e) => { e.preventDefault(); await api(`/expenses${r.id ? '/' + r.id : ''}`, { method: r.id ? 'PUT' : 'POST', body: formData(e.target) }); closeModal(); toast('Saved'); route(); });
    if (r.id) $('#del', b).onclick = guard(async () => { if (!confirm('Delete?')) return; await api('/expenses/' + r.id, { method: 'DELETE' }); closeModal(); route(); });
  };
  $('#add').onclick = () => edit();
  app.querySelectorAll('tr[data-id]').forEach((tr) => (tr.onclick = () => edit(rows.find((r) => r.id == tr.dataset.id))));
};

// ---------------- chart of accounts ----------------
views.accounts = async () => {
  const [rows, tb] = await Promise.all([api('/accounts'), api('/reports/tb')]);
  const bal = Object.fromEntries(tb.map((a) => [a.id, a.balance]));
  const types = ['Asset', 'Liability', 'Equity', 'Income', 'Expense'];
  app.innerHTML = `<h1>Chart of Accounts<span class="spacer"></span><button class="primary" id="add">New account</button></h1>
  <table><tr><th>Code</th><th>Name</th><th>Type</th><th>Detail</th><th class="num">Balance</th><th></th></tr>
  ${types.map((t) => `<tr class="sub"><td colspan=6>${t}</td></tr>` + rows.filter((r) => r.type === t).map((r) => `<tr><td>${esc(r.code)}</td>
    <td><a href="#/ledger/${r.id}">${esc(r.name)}</a>${r.system ? ' <span class="muted">(system)</span>' : ''}</td><td>${r.type}</td><td>${esc(r.subtype)}</td>
    <td class="num">${money(bal[r.id])}</td><td><button class="link" data-id="${r.id}">Edit</button></td></tr>`).join('')).join('')}</table>`;
  const edit = (r = { type: 'Expense' }) => {
    const b = modal(`<h2>${r.id ? 'Edit' : 'New'} account</h2><form>
      <div class="grid2"><label>Code<input name="code" value="${esc(r.code)}" required></label><label>Name<input name="name" value="${esc(r.name)}" required></label>
      <label>Type<select name="type">${types.map((t) => `<option ${t === r.type ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>Detail type<input name="subtype" list="subtypes" value="${esc(r.subtype)}" placeholder="e.g. Bank, Credit Card, Operating"></label></div>
      <datalist id="subtypes">${['Bank', 'Credit Card', 'Current', 'Fixed', 'Long-term', 'Operating', 'Other', 'COGS', 'Equity'].map((s) => `<option>${s}</option>`).join('')}</datalist>
      <p class="muted">Use detail type <b>Bank</b> or <b>Credit Card</b> for accounts you pay from or deposit to.</p>
      <label>Description<input name="description" value="${esc(r.description)}"></label>
      <div class="actions">${r.id && !r.system ? '<button type="button" class="danger" id="del">Delete</button><span style="flex:1"></span>' : ''}<button type="button" onclick="closeModal()">Cancel</button><button class="primary">Save</button></div></form>`, true);
    $('form', b).onsubmit = guard(async (e) => { e.preventDefault(); await api(`/accounts${r.id ? '/' + r.id : ''}`, { method: r.id ? 'PUT' : 'POST', body: formData(e.target) }); closeModal(); toast('Saved'); route(); });
    if ($('#del', b)) $('#del', b).onclick = guard(async () => { if (!confirm('Delete account?')) return; await api('/accounts/' + r.id, { method: 'DELETE' }); closeModal(); route(); });
  };
  $('#add').onclick = () => edit();
  app.querySelectorAll('button[data-id]').forEach((x) => (x.onclick = () => edit(rows.find((r) => r.id == x.dataset.id))));
};

// ---------------- account register / ledger ----------------
views.ledger = async (id) => {
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  const from = q.get('from') || '', to = q.get('to') || '';
  const d = await api(`/reports/ledger/${parseInt(id)}?from=${from}&to=${to}`);
  const link = (r) => r.source_type === 'invoice' ? `#/invoices/${r.source_id}` : r.source_type === 'bill' ? `#/bills/${r.source_id}` : r.source_type === 'expense' ? '#/expenses' : '#/journal';
  app.innerHTML = `<h1><a href="#/accounts" class="btn">←</a> ${esc(acctLabel(d.account))} <span class="muted" style="font-size:14px">${d.account.type}</span></h1>
  <form class="row no-print" id="f" style="margin-bottom:12px"><label>From <input type="date" name="from" value="${from}"></label><label>To <input type="date" name="to" value="${to}"></label><button>Apply</button></form>
  <table><tr><th>Date</th><th>Description</th><th>Memo</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr>
  ${from ? `<tr><td colspan=5><i>Opening balance</i></td><td class="num">${money(d.opening)}</td></tr>` : ''}
  ${d.rows.map((r) => `<tr class="click" onclick="location.hash='${link(r)}'"><td>${r.date}</td><td>${esc(r.entry_memo)}</td><td>${esc(r.memo)}</td><td class="num">${r.debit ? money(r.debit) : ''}</td><td class="num">${r.credit ? money(r.credit) : ''}</td><td class="num">${money(r.balance)}</td></tr>`).join('') || '<tr><td colspan=6 class="muted">No transactions.</td></tr>'}</table>`;
  $('#f').onsubmit = (e) => { e.preventDefault(); const f = formData(e.target); location.hash = `#/ledger/${parseInt(id)}?from=${f.from}&to=${f.to}`; };
};

// ---------------- journal entries ----------------
views.journal = async () => {
  const [rows, accounts] = await Promise.all([api('/journal'), api('/accounts')]);
  app.innerHTML = `<h1>Journal Entries<span class="spacer"></span><button class="primary" id="add">New journal entry</button></h1>
  <p class="muted">Every invoice, bill, payment and expense posts here automatically. Use manual entries for opening balances, depreciation, adjustments, transfers, etc.</p>
  <table><tr><th>Date</th><th>#</th><th>Memo / account</th><th class="num">Debit</th><th class="num">Credit</th><th></th></tr>
  ${rows.map((e) => `<tr class="sub"><td>${e.date}</td><td>${e.id}</td><td>${esc(e.memo)} <span class="muted">(${e.source_type})</span></td><td></td><td></td>
    <td>${e.source_type === 'manual' ? `<button class="link danger" data-del="${e.id}">Delete</button>` : ''}</td></tr>` +
    e.lines.map((l) => `<tr><td></td><td></td><td style="padding-left:${l.credit ? 34 : 14}px">${esc(l.code)} ${esc(l.account_name)} <span class="muted">${esc(l.memo)}</span></td><td class="num">${l.debit ? money(l.debit) : ''}</td><td class="num">${l.credit ? money(l.credit) : ''}</td><td></td></tr>`).join('')).join('') || '<tr><td colspan=6 class="muted">No entries yet.</td></tr>'}</table>`;
  app.querySelectorAll('[data-del]').forEach((x) => (x.onclick = guard(async () => { if (!confirm('Delete entry?')) return; await api('/journal/' + x.dataset.del, { method: 'DELETE' }); route(); })));
  $('#add').onclick = () => {
    const line = () => `<tr><td><select name="account_id"><option value="">—</option>${opts(accounts, null, acctLabel)}</select></td><td><input name="memo"></td>
      <td style="width:120px"><input name="debit" type="number" step="0.01"></td><td style="width:120px"><input name="credit" type="number" step="0.01"></td></tr>`;
    const b = modal(`<h2>New journal entry</h2><form><div class="grid2"><label>Date<input type="date" name="date" value="${today()}" required></label><label>Memo<input name="memo"></label></div>
      <table class="lines"><tr><th>Account</th><th>Line memo</th><th>Debit</th><th>Credit</th></tr><tbody id="jl">${line() + line() + line()}</tbody>
      <tr><td></td><td class="num"><b>Totals</b></td><td class="num" id="dt"></td><td class="num" id="ct"></td></tr></table>
      <p><button type="button" id="al">+ Add line</button></p>
      <div class="actions"><button type="button" onclick="closeModal()">Cancel</button><button class="primary">Post entry</button></div></form>`);
    const recalc = () => { let dt = 0, ct = 0; b.querySelectorAll('#jl tr').forEach((tr) => { dt += +$('[name=debit]', tr).value || 0; ct += +$('[name=credit]', tr).value || 0; });
      $('#dt', b).innerHTML = money(dt); $('#ct', b).innerHTML = money(ct); $('#ct', b).style.color = Math.abs(dt - ct) > 0.001 ? 'var(--red)' : ''; };
    b.addEventListener('input', recalc); recalc();
    $('#al', b).onclick = () => $('#jl', b).insertAdjacentHTML('beforeend', line());
    $('form', b).onsubmit = guard(async (e) => {
      e.preventDefault(); const f = formData(e.target);
      const lines = [...b.querySelectorAll('#jl tr')].map((tr) => ({ account_id: $('[name=account_id]', tr).value, memo: $('[name=memo]', tr).value, debit: $('[name=debit]', tr).value, credit: $('[name=credit]', tr).value })).filter((l) => l.account_id);
      await api('/journal', { method: 'POST', body: { date: f.date, memo: f.memo, lines } }); closeModal(); toast('Entry posted'); route();
    });
  };
};

// ---------------- reports ----------------
views.reports = async (which = 'pl') => {
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  const y = new Date().getFullYear();
  const from = q.get('from') || `${y}-01-01`, to = q.get('to') || today();
  which = which.split('?')[0];
  const tabs = [['pl', 'Profit & Loss'], ['bs', 'Balance Sheet'], ['tb', 'Trial Balance'], ['ar', 'A/R Aging'], ['ap', 'A/P Aging']];
  const head = `<h1>Reports<span class="spacer"></span><button onclick="window.print()">Print</button><button id="csv">Export CSV</button></h1>
    <div class="tabs no-print">${tabs.map(([k, n]) => `<button class="${k === which ? 'on' : ''}" onclick="location.hash='#/reports/${k}?from=${from}&to=${to}'">${n}</button>`).join('')}</div>
    <form class="row no-print" id="f" style="margin-bottom:12px">${which === 'pl' ? `<label>From <input type="date" name="from" value="${from}"></label>` : ''}
    ${['pl', 'bs', 'tb'].includes(which) ? `<label>${which === 'pl' ? 'To' : 'As of'} <input type="date" name="to" value="${to}"></label><button>Run</button>` : ''}</form>
    <div class="card"><div style="text-align:center;margin-bottom:10px"><b>${esc(settings.company_name)}</b><br>${tabs.find((t) => t[0] === which)[1]}<br>
    <span class="muted">${which === 'pl' ? `${from} to ${to}` : which === 'ar' || which === 'ap' ? `As of ${today()}` : `As of ${to}`}</span></div>`;
  const rowsHtml = (list) => list.map((a) => `<tr${a.id ? ` class="click" onclick="location.hash='#/ledger/${a.id}'"` : ''}><td style="padding-left:24px">${esc(a.code)} ${esc(a.name)}</td><td class="num">${money(a.balance)}</td></tr>`).join('');
  let body = '';
  if (which === 'pl') {
    const r = await api(`/reports/pl?from=${from}&to=${to}`);
    body = `<table><tr class="sub"><td>Income</td><td></td></tr>${rowsHtml(r.income)}<tr class="total"><td>Total income</td><td class="num">${money(r.totalIncome)}</td></tr>
      <tr class="sub"><td>Expenses</td><td></td></tr>${rowsHtml(r.expenses)}<tr class="total"><td>Total expenses</td><td class="num">${money(r.totalExpenses)}</td></tr>
      <tr class="total"><td>Net income</td><td class="num">${money(r.netIncome)}</td></tr></table>`;
  } else if (which === 'bs') {
    const r = await api(`/reports/bs?asOf=${to}`);
    const ok = Math.abs(r.totalAssets - r.totalLiabilities - r.totalEquity) < 0.01;
    body = `<table><tr class="sub"><td>Assets</td><td></td></tr>${rowsHtml(r.assets)}<tr class="total"><td>Total assets</td><td class="num">${money(r.totalAssets)}</td></tr>
      <tr class="sub"><td>Liabilities</td><td></td></tr>${rowsHtml(r.liabilities)}<tr class="total"><td>Total liabilities</td><td class="num">${money(r.totalLiabilities)}</td></tr>
      <tr class="sub"><td>Equity</td><td></td></tr>${rowsHtml(r.equity)}<tr class="total"><td>Total equity</td><td class="num">${money(r.totalEquity)}</td></tr>
      <tr class="total"><td>Total liabilities &amp; equity</td><td class="num">${money(r.totalLiabilities + r.totalEquity)}</td></tr></table>
      <p class="${ok ? 'muted' : 'neg'}">${ok ? '✓ Balanced' : '⚠ Out of balance'}</p>`;
  } else if (which === 'tb') {
    const r = await api(`/reports/tb?asOf=${to}`);
    const net = r.map((a) => ({ ...a, d: a.dr - a.cr > 0 ? a.dr - a.cr : 0, c: a.cr - a.dr > 0 ? a.cr - a.dr : 0 }));
    body = `<table><tr><th>Account</th><th class="num">Debit</th><th class="num">Credit</th></tr>
      ${net.map((a) => `<tr class="click" onclick="location.hash='#/ledger/${a.id}'"><td>${esc(a.code)} ${esc(a.name)}</td><td class="num">${a.d ? money(a.d) : ''}</td><td class="num">${a.c ? money(a.c) : ''}</td></tr>`).join('')}
      <tr class="total"><td>Total</td><td class="num">${money(net.reduce((s, a) => s + a.d, 0))}</td><td class="num">${money(net.reduce((s, a) => s + a.c, 0))}</td></tr></table>`;
  } else {
    const r = await api(`/reports/${which}-aging`);
    const cols = [['current', 'Current'], ['d1_30', '1–30'], ['d31_60', '31–60'], ['d61_90', '61–90'], ['d90', '90+'], ['total', 'Total']];
    body = `<table><tr><th>${which === 'ar' ? 'Customer' : 'Vendor'}</th>${cols.map((c) => `<th class="num">${c[1]}</th>`).join('')}</tr>
      ${r.map((x) => `<tr><td>${esc(x.name)}</td>${cols.map((c) => `<td class="num">${money(x[c[0]])}</td>`).join('')}</tr>`).join('')}
      <tr class="total"><td>Total</td>${cols.map((c) => `<td class="num">${money(r.reduce((s, x) => s + x[c[0]], 0))}</td>`).join('')}</tr></table>`;
  }
  app.innerHTML = head + body + '</div>';
  $('#f').onsubmit = (e) => { e.preventDefault(); const f = formData(e.target); location.hash = `#/reports/${which}?from=${f.from || from}&to=${f.to || to}`; };
  $('#csv').onclick = () => {
    const csv = [...app.querySelectorAll('.card table tr')].map((tr) => [...tr.children].map((c) => `"${c.textContent.trim().replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = `${which}-${to}.csv`; a.click();
  };
};

// ---------------- settings ----------------
views.settings = async () => {
  settings = await api('/settings');
  app.innerHTML = `<h1>Settings</h1><form class="card" id="f" style="max-width:560px">
    <label>Company name<input name="company_name" value="${esc(settings.company_name)}"></label>
    <label>Company address<textarea name="company_address">${esc(settings.company_address)}</textarea></label>
    <div class="grid2"><label>Currency (ISO code)<input name="currency" value="${esc(settings.currency)}" maxlength="3"></label>
    <label>Default sales tax %<input name="default_tax_rate" type="number" step="0.001" value="${esc(settings.default_tax_rate || 0)}"></label></div>
    <div class="actions"><button class="primary">Save</button></div></form>
    <div class="card" style="max-width:560px"><b>Backup</b><p class="muted">All data lives in <code>data/htecbooks.db</code> (SQLite). Copy that file to back up, or download a JSON export.</p>
    <a class="btn" href="/api/export" download="htecbooks-export.json">Download JSON export</a></div>
    <div class="card" style="max-width:560px" id="online"></div>
    <div class="card" style="max-width:560px" id="users"></div>`;
  const st = await api('/online/status');
  const yes = (ok, t) => `<span class="badge ${ok ? 'Paid' : 'Overdue'}">${ok ? '✓' : '✕'}</span> ${t}`;
  $('#online').innerHTML = `<b>Online invoicing</b><p class="muted">These are set in the <code>.env</code> file on the HtecBooks computer (see DEPLOY.md). Restart HtecBooks after changing it.</p>
    <p>${yes(st.publicUrlSet, `Public address: <code>${esc(st.publicUrl)}</code>`)}</p>
    <p>${yes(st.email, st.email ? `Email via ${esc(st.smtpHost)} as ${esc(st.emailFrom)}` : 'Email: add SMTP_USER and SMTP_PASS (IONOS mailbox)')}</p>
    <p>${yes(st.stripe, st.stripe ? `Stripe connected (${st.stripeMode} mode)` : 'Stripe: add STRIPE_SECRET_KEY')}</p>
    <p>${yes(st.webhook, st.webhook ? 'Stripe webhook secret set' : 'Stripe webhook: add STRIPE_WEBHOOK_SECRET (recommended, needed for bank/ACH payments)')}</p>
    ${st.email ? '<form class="row" id="te"><input name="to" type="email" placeholder="you@htecmarine.com" style="flex:1" required><button>Send test email</button></form>' : ''}`;
  if ($('#te')) $('#te').onsubmit = guard(async (e) => { e.preventDefault(); await api('/online/test-email', { method: 'POST', body: formData(e.target) }); toast('Test email sent'); });
  const users = await api('/users');
  $('#users').innerHTML = `<b>Users</b><table style="margin:8px 0">${users.map((u) => `<tr><td>${esc(u.username)}</td><td>${esc(u.name)}</td><td class="num">${u.id === me?.id ? '<span class="muted">you</span>' : `<button class="link danger" data-u="${u.id}">Remove</button>`}</td></tr>`).join('')}</table>
    <div class="row"><button id="adduser">Add user</button><button id="chpw">Change my password</button><button id="logout">Sign out</button></div>`;
  $('#users').querySelectorAll('[data-u]').forEach((x) => (x.onclick = guard(async () => { if (!confirm('Remove this user?')) return; await api('/users/' + x.dataset.u, { method: 'DELETE' }); route(); })));
  $('#logout').onclick = guard(async () => { await api('/auth/logout', { method: 'POST', body: {} }); showLogin(); });
  $('#adduser').onclick = () => {
    const b = modal(`<h2>Add user</h2><form><label>Username<input name="username" required></label><label>Full name<input name="name"></label>
      <label>Password (10+ characters)<input name="password" type="password" minlength="10" required></label>
      <div class="actions"><button type="button" onclick="closeModal()">Cancel</button><button class="primary">Add</button></div></form>`, true);
    $('form', b).onsubmit = guard(async (e) => { e.preventDefault(); await api('/users', { method: 'POST', body: formData(e.target) }); closeModal(); toast('User added'); route(); });
  };
  $('#chpw').onclick = () => {
    const b = modal(`<h2>Change password</h2><form><label>Current password<input name="current" type="password" required></label>
      <label>New password (10+ characters)<input name="password" type="password" minlength="10" required></label>
      <div class="actions"><button type="button" onclick="closeModal()">Cancel</button><button class="primary">Change</button></div></form>`, true);
    $('form', b).onsubmit = guard(async (e) => { e.preventDefault(); await api('/users/me/password', { method: 'POST', body: formData(e.target) }); closeModal(); toast('Password changed'); });
  };
  $('#f').onsubmit = guard(async (e) => { e.preventDefault(); await api('/settings', { method: 'PUT', body: formData(e.target) }); await boot(); toast('Settings saved'); });
};

// ---------------- QuickBooks import ----------------
views.import = async () => {
  const log = await api('/import/log');
  const steps = [
    ['iif', '1. Lists: chart of accounts, customers, vendors', '.iif',
      'In QuickBooks Desktop: <b>File → Utilities → Export → Lists to IIF Files</b>. Tick <i>Chart of Accounts</i>, <i>Customer List</i> and <i>Vendor List</i>, and save. Import this first.'],
    ['journal', '2a. Balances, full history: Journal report', '.csv',
      '<b>Reports → Accountant &amp; Taxes → Journal</b>. Set <i>Dates</i> to <b>All</b>, then <b>Excel → Create New Worksheet → Create a comma separated values (.csv) file</b>. Brings in every transaction, so all past reports match QuickBooks.'],
    ['trial-balance', '2b. Or balances only: Trial Balance', '.csv',
      'Use this <b>instead of 2a</b> to start fresh from a cut-over date. <b>Reports → Accountant &amp; Taxes → Trial Balance</b>, set the date (e.g. the last day of last month), export to .csv, and enter the same date below.'],
    ['open-invoices', '3. Unpaid customer invoices: Open Invoices report', '.csv',
      '<b>Reports → Customers &amp; Receivables → Open Invoices</b>, export to .csv. These become invoices you can email and get paid online. (Their amounts are already in the balances from step 2, so they are not posted again.)'],
    ['unpaid-bills', '4. Unpaid vendor bills: Unpaid Bills Detail report', '.csv',
      '<b>Reports → Vendors &amp; Payables → Unpaid Bills Detail</b>, export to .csv.'],
  ];
  app.innerHTML = `<h1>Import from QuickBooks Desktop</h1>
    <p class="muted">Do the steps in order. Each import shows a preview first; nothing is saved until you confirm. Re-importing the same journal or open invoices skips what's already there.<br>
    <b>Do step 2a or 2b, not both.</b> Best done on a fresh HtecBooks database, before entering anything by hand.</p>
    ${steps.map(([k, t, ext, help]) => `<div class="card"><b>${t}</b><p class="muted" style="margin:6px 0 10px">${help}</p>
      <form class="row" data-k="${k}"><input type="file" name="file" accept="${ext},.txt" required style="flex:1">
      ${k === 'trial-balance' ? '<label>Cut-over date <input type="date" name="date" required></label>' : ''}<button class="primary">Preview</button></form></div>`).join('')}
    <h2>Import history</h2><table><tr><th>When</th><th>Type</th><th>File</th><th>Result</th></tr>
    ${log.map((l) => `<tr><td>${esc(l.at)}</td><td>${esc(l.kind)}</td><td>${esc(l.filename)}</td><td class="muted" style="font-size:12px">${esc(l.summary)}</td></tr>`).join('') || '<tr><td colspan=4 class="muted">Nothing imported yet.</td></tr>'}</table>`;
  const describe = (s) => `<pre style="white-space:pre-wrap;background:#fafbfc;padding:10px;border-radius:6px;max-height:340px;overflow:auto">${esc(JSON.stringify(s, null, 2))}</pre>`;
  app.querySelectorAll('form[data-k]').forEach((f) => (f.onsubmit = guard(async (e) => {
    e.preventDefault();
    const file = f.file.files[0]; const text = await file.text();
    const body = { text, filename: file.name, date: f.date?.value };
    const pre = await api('/import/' + f.dataset.k, { method: 'POST', body: { ...body, dryRun: true } });
    const b = modal(`<h2>Preview: ${esc(file.name)}</h2><p>This is what will be imported:</p>${describe(pre.summary)}
      <div class="actions"><button type="button" onclick="closeModal()">Cancel</button><button class="primary" id="go">Import</button></div>`);
    $('#go', b).onclick = guard(async () => { const r = await api('/import/' + f.dataset.k, { method: 'POST', body }); closeModal(); toast('Imported'); route(); });
  })));
};

// ---------------- sign-in ----------------
let me = null;
async function showLogin() {
  const { setupNeeded } = await api('/auth/me');
  document.body.classList.add('signed-out');
  app.innerHTML = `<div class="card" style="max-width:380px;margin:60px auto"><h1>${setupNeeded ? 'Welcome to HtecBooks' : 'Sign in'}</h1>
    ${setupNeeded ? '<p class="muted">Create the first administrator account.</p>' : ''}
    <form id="lf"><label>Username<input name="username" autocomplete="username" required></label>
    ${setupNeeded ? '<label>Full name<input name="name"></label>' : ''}
    <label>Password${setupNeeded ? ' (10+ characters)' : ''}<input name="password" type="password" autocomplete="${setupNeeded ? 'new-password' : 'current-password'}" required></label>
    <button class="primary" style="width:100%">${setupNeeded ? 'Create account' : 'Sign in'}</button></form></div>`;
  $('#lf').onsubmit = guard(async (e) => {
    e.preventDefault();
    const r = await api(setupNeeded ? '/auth/setup' : '/auth/login', { method: 'POST', body: formData(e.target) });
    me = r.user; document.body.classList.remove('signed-out'); await boot(); route();
  });
}

async function boot() {
  settings = { ...settings, ...(await api('/settings')) };
  $('#brand').textContent = settings.company_name || 'HtecBooks';
  document.title = `${settings.company_name} · HtecBooks`;
}
api('/auth/me').then(async (r) => {
  if (!r.user) return showLogin();
  me = r.user; await boot(); route();
});
