// QuickBooks Desktop import.
//  1. Lists (.IIF): chart of accounts, customers, vendors  (File > Utilities > Export > Lists to IIF Files)
//     .IIF transaction files (TRNS/SPL blocks) are imported as journal entries too.
//  2. Balances, either
//       a. full history: the "Journal" report saved as CSV, or
//       b. a starting point: the "Trial Balance" report saved as CSV, posted on one cut-over date.
//  3. Open items: "Open Invoices" and "Unpaid Bills Detail" reports saved as CSV, so
//     customers can be emailed and pay them, and bills can be paid, in HtecBooks.
// Every import can be previewed first (dryRun): it runs inside a transaction that is rolled back.

module.exports = function qbImport({ all, get, run, tx, round, bad, postJournal, accountByCode, on }) {
  // ---------- parsing ----------
  function parseCSV(text) {
    text = text.replace(/^﻿/, '');
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.map((r) => r.map((c) => c.trim()));
  }

  // IIF: tab-separated; "!TYPE" lines name the columns for rows of TYPE.
  function parseIIF(text) {
    const headers = {}, records = [];
    for (const line of text.replace(/^﻿/, '').split(/\r?\n/)) {
      if (!line.trim()) continue;
      const cells = line.split('\t').map((c) => c.replace(/^"(.*)"$/, '$1').replace(/""/g, '"').trim());
      if (cells[0].startsWith('!')) { headers[cells[0].slice(1)] = cells; continue; }
      const h = headers[cells[0]];
      if (!h) continue;
      const rec = { _type: cells[0] };
      h.forEach((name, i) => { if (i) rec[name] = cells[i] ?? ''; });
      records.push(rec);
    }
    return records;
  }

  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  function findHeader(rows, required) {
    for (let i = 0; i < Math.min(rows.length, 30); i++) {
      const map = {};
      rows[i].forEach((c, j) => { const k = norm(c); if (k && !(k in map)) map[k] = j; });
      if (required.every((r) => r in map)) return { index: i, map };
    }
    bad(`This doesn't look like the right report: couldn't find the columns ${required.join(', ')}. Export it from QuickBooks with "Export > Create a comma separated values (.csv) file".`);
  }
  function money(s) {
    s = String(s ?? '').trim(); if (!s) return 0;
    const neg = /^\(.*\)$/.test(s) || s.startsWith('-');
    const n = Number(s.replace(/[^0-9.]/g, '')) || 0;
    return round(neg ? -n : n);
  }
  function isoDate(s) {
    s = String(s || '').trim();
    let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (m) { const y = m[3].length === 2 ? (Number(m[3]) > 50 ? '19' : '20') + m[3] : m[3]; return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; }
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? m[0] : null;
  }

  // ---------- accounts ----------
  const IIF_TYPES = {
    BANK: ['Asset', 'Bank'], AR: ['Asset', 'Receivable'], OCASSET: ['Asset', 'Current'], FIXASSET: ['Asset', 'Fixed'], OASSET: ['Asset', 'Other'],
    AP: ['Liability', 'Payable'], CCARD: ['Liability', 'Credit Card'], OCLIAB: ['Liability', 'Current'], LTLIAB: ['Liability', 'Long-term'],
    EQUITY: ['Equity', 'Equity'], INC: ['Income', 'Operating'], EXINC: ['Income', 'Other'], COGS: ['Expense', 'COGS'],
    EXP: ['Expense', 'Operating'], EXEXP: ['Expense', 'Other'],
  };
  const BASE = { Asset: 1700, Liability: 2600, Equity: 3200, Income: 4500, Expense: 8000 };

  const alias = (name, id) => run('INSERT OR REPLACE INTO account_aliases(alias, account_id) VALUES (?,?)', name, id);
  function resolveAccount(name) {
    name = String(name || '').trim();
    if (!name) return null;
    const byAlias = (n) => get('SELECT account_id id FROM account_aliases WHERE alias=?', n)?.id;
    const byName = (n) => get('SELECT id FROM accounts WHERE name=? COLLATE NOCASE', n)?.id;
    // With account numbers on, QuickBooks shows "1000 · Checking".
    const m = name.match(/^(\S+)\s*[·•]\s*(.+)$/);
    if (m) {
      const byCode = get('SELECT id FROM accounts WHERE code=?', m[1])?.id;
      return byAlias(name) || byCode || resolveAccount(m[2]);
    }
    const leaf = name.split(':').pop().trim();
    return byAlias(name) || byName(name) || byAlias(leaf) || byName(leaf) || null;
  }
  function nextCode(type) {
    for (let c = BASE[type]; c < BASE[type] + 2000; c++) if (!get('SELECT 1 FROM accounts WHERE code=?', String(c))) return String(c);
    bad('Ran out of account codes');
  }
  function importAccount(rec, s) {
    const name = rec.NAME;
    const t = IIF_TYPES[rec.ACCNTTYPE];
    if (!name || !t) { s.skipped.push(`${name || '?'} (${rec.ACCNTTYPE || 'no type'})`); return; }
    const [type, subtype] = t;
    let id;
    if (rec.ACCNTTYPE === 'AR' && !get("SELECT 1 FROM account_aliases a JOIN accounts x ON x.id=a.account_id WHERE x.code='1200'")) id = accountByCode('1200');
    else if (rec.ACCNTTYPE === 'AP' && !get("SELECT 1 FROM account_aliases a JOIN accounts x ON x.id=a.account_id WHERE x.code='2000'")) id = accountByCode('2000');
    else if (type === 'Equity' && /opening bal/i.test(name)) id = accountByCode('3900');
    else if (type === 'Liability' && /sales tax payable/i.test(name)) id = accountByCode('2200');
    else {
      const existing = resolveAccount(name);
      if (existing && get('SELECT type FROM accounts WHERE id=?', existing).type === type) id = existing;
    }
    if (id) { alias(name, id); s.matched++; return; }
    let code = rec.ACCNUM && !get('SELECT 1 FROM accounts WHERE code=?', rec.ACCNUM) ? rec.ACCNUM : nextCode(type);
    id = Number(run('INSERT INTO accounts(code, name, type, subtype, description) VALUES (?,?,?,?,?)',
      code, name.replace(/:/g, ' : '), type, subtype, rec.DESC || '').lastInsertRowid);
    alias(name, id); s.created++;
  }

  function importParty(table, rec, s) {
    const name = rec.NAME; if (!name) return;
    if (get(`SELECT 1 FROM ${table} WHERE name=? COLLATE NOCASE`, name)) { s.existing++; return; }
    const addr = (p) => [1, 2, 3, 4, 5].map((i) => rec[p + i]).filter(Boolean).join('\n');
    run(`INSERT INTO ${table}(name, email, phone, address, notes) VALUES (?,?,?,?,?)`,
      name, rec.EMAIL || '', rec.PHONE1 || '', addr(table === 'customers' ? 'BADDR' : 'ADDR'), rec.NOTE || '');
    s.created++;
  }

  function ensureParty(table, name, s) {
    const ex = get(`SELECT id FROM ${table} WHERE name=? COLLATE NOCASE`, name);
    if (ex) return ex.id;
    s.partiesCreated++;
    return Number(run(`INSERT INTO ${table}(name) VALUES (?)`, name).lastInsertRowid);
  }

  // Posts journal entries from groups of {key, date, memo, lines:[{account, debit, credit, memo}]}
  function postGroups(groups, sourceType, s) {
    const unknown = new Set();
    for (const g of groups) for (const l of g.lines) if (!(l.account_id = resolveAccount(l.account))) unknown.add(l.account);
    if (unknown.size) bad(`These QuickBooks accounts aren't in HtecBooks yet: ${[...unknown].slice(0, 25).join(', ')}${unknown.size > 25 ? ` and ${unknown.size - 25} more` : ''}. Import the chart of accounts (.IIF) first.`);
    for (const g of groups) {
      if (g.key != null && get('SELECT 1 FROM journal_entries WHERE source_type=? AND source_id=?', sourceType, g.key)) { s.duplicates++; continue; }
      if (!g.date) bad(`Transaction ${g.key ?? g.memo} has no date`);
      const dr = round(g.lines.reduce((a, l) => a + l.debit, 0)), cr = round(g.lines.reduce((a, l) => a + l.credit, 0));
      if (dr !== cr) bad(`Transaction ${g.key ?? ''} (${g.memo}) doesn't balance: debits ${dr}, credits ${cr}`);
      if (!dr) { s.empty++; continue; }
      postJournal({ date: g.date, memo: g.memo, source_type: sourceType, source_id: g.key }, g.lines);
      s.entries++;
    }
  }

  // ---------- importers ----------
  function importIIF(text) {
    const recs = parseIIF(text);
    if (!recs.length) bad('No records found. Is this an .IIF file exported from QuickBooks Desktop?');
    const s = { accounts: { created: 0, matched: 0, skipped: [] }, customers: { created: 0, existing: 0 }, vendors: { created: 0, existing: 0 }, transactions: { entries: 0, duplicates: 0, empty: 0 }, ignored: {} };
    for (const r of recs.filter((r) => r._type === 'ACCNT')) importAccount(r, s.accounts);
    for (const r of recs) {
      if (r._type === 'CUST') importParty('customers', r, s.customers);
      else if (r._type === 'VEND') importParty('vendors', r, s.vendors);
      else if (!['ACCNT', 'TRNS', 'SPL', 'ENDTRNS'].includes(r._type)) s.ignored[r._type] = (s.ignored[r._type] || 0) + 1;
    }
    // TRNS ... SPL ... ENDTRNS blocks; positive AMOUNT = debit.
    const groups = []; let cur = null;
    for (const r of recs) {
      if (r._type === 'TRNS') cur = { key: null, date: isoDate(r.DATE), memo: `QuickBooks ${r.TRNSTYPE || ''} ${r.DOCNUM || ''} ${r.NAME || ''}`.replace(/\s+/g, ' ').trim(), lines: [] };
      if ((r._type === 'TRNS' || r._type === 'SPL') && cur) {
        const amt = money(r.AMOUNT);
        cur.lines.push({ account: r.ACCNT, debit: amt > 0 ? amt : 0, credit: amt < 0 ? -amt : 0, memo: r.MEMO || r.NAME || '' });
      }
      if (r._type === 'ENDTRNS' && cur) { groups.push(cur); cur = null; }
    }
    if (groups.length) postGroups(groups, 'qb_iif', s.transactions);
    return s;
  }

  function importJournal(text) {
    const rows = parseCSV(text);
    const { index, map } = findHeader(rows, ['account', 'debit', 'credit']);
    const col = (r, k) => (map[k] != null ? r[map[k]] ?? '' : '');
    const groups = new Map(); let carry = {}, auto = 0;
    for (const r of rows.slice(index + 1)) {
      const account = col(r, 'account');
      if (r.find((c) => c)?.toUpperCase().startsWith('TOTAL')) continue;
      const trans = col(r, 'trans'), type = col(r, 'type'), date = col(r, 'date'), num = col(r, 'num');
      // A new transaction starts where "Trans #" is filled in (or, without that column, where Type/Date are).
      const starts = map.trans != null ? !!trans : !!(type || date);
      if (starts) carry = { type, date: isoDate(date) || carry.date, num, name: col(r, 'name'), key: /^\d+$/.test(trans) ? Number(trans) : `auto${++auto}` };
      if (!account) continue;
      const k = carry.key ?? `auto${auto}`;
      if (!groups.has(k)) groups.set(k, { key: typeof k === 'number' ? k : null, date: carry.date, memo: `QuickBooks ${carry.type || ''} ${carry.num || ''} ${carry.name || ''}`.replace(/\s+/g, ' ').trim(), lines: [] });
      const debit = money(col(r, 'debit')), credit = money(col(r, 'credit'));
      groups.get(k).lines.push({ account, debit: debit < 0 ? 0 : debit + (credit < 0 ? -credit : 0), credit: credit < 0 ? 0 : credit + (debit < 0 ? -debit : 0), memo: col(r, 'memo') || col(r, 'name') });
    }
    if (!groups.size) bad('No transactions found in this file');
    const s = { entries: 0, duplicates: 0, empty: 0 };
    postGroups([...groups.values()], 'qb', s);
    return s;
  }

  function importTrialBalance(text, date) {
    if (!isoDate(date)) bad('Choose the cut-over date (the "as of" date of the trial balance)');
    const rows = parseCSV(text);
    const { index, map } = findHeader(rows, ['debit', 'credit']);
    const lines = [];
    for (const r of rows.slice(index + 1)) {
      const name = map.account != null ? r[map.account] : r.find((c, j) => c && j !== map.debit && j !== map.credit);
      if (!name || /^total/i.test(name)) continue;
      const debit = money(r[map.debit]), credit = money(r[map.credit]);
      if (debit || credit) lines.push({ account: name, debit: Math.max(debit, 0) + Math.max(-credit, 0), credit: Math.max(credit, 0) + Math.max(-debit, 0), memo: 'Opening balance from QuickBooks' });
    }
    if (!lines.length) bad('No balances found in this file');
    const s = { entries: 0, duplicates: 0, empty: 0 };
    postGroups([{ key: null, date: isoDate(date), memo: `Opening balances from QuickBooks trial balance as of ${isoDate(date)}`, lines }], 'qb_tb', s);
    return s;
  }

  function importOpen(kind, text) {
    const isInv = kind === 'invoice';
    const rows = parseCSV(text);
    const { index, map } = findHeader(rows, ['type', 'date', 'num', 'openbalance']);
    const s = { created: 0, duplicates: 0, partiesCreated: 0, skipped: [] };
    const table = isInv ? 'invoices' : 'bills', partyTable = isInv ? 'customers' : 'vendors', partyCol = isInv ? 'customer_id' : 'vendor_id';
    const placeholder = accountByCode(isInv ? '4000' : '6300');
    let party = null;
    for (const r of rows.slice(index + 1)) {
      const type = r[map.type];
      if (!type) {
        // Group heading rows carry the customer / vendor name.
        const label = r.find((c) => c);
        if (label && !/^total/i.test(label)) party = label;
        continue;
      }
      const balance = money(r[map.openbalance]);
      if (type.toLowerCase() !== kind) { s.skipped.push(`${type} ${r[map.num] || ''} (${party}): ${balance}`); continue; }
      if (!party) bad('Could not tell which customer/vendor a row belongs to. Export the report with its default grouping.');
      if (balance <= 0) continue;
      const pid = ensureParty(partyTable, party, s);
      const number = r[map.num] || '';
      if (number && get(`SELECT 1 FROM ${table} WHERE imported=1 AND number=? AND ${partyCol}=?`, number, pid)) { s.duplicates++; continue; }
      const date = isoDate(r[map.date]);
      const due = isoDate(map.duedate != null ? r[map.duedate] : '') || date;
      const id = Number(run(`INSERT INTO ${table}(${partyCol}, number, date, due_date, notes, tax_rate, tax, total, imported) VALUES (?,?,?,?,?,0,0,?,1)`,
        pid, number, date, due, '', balance).lastInsertRowid);
      run('INSERT INTO doc_items(doc_type, doc_id, description, account_id, qty, rate, amount) VALUES (?,?,?,?,1,?,?)',
        kind, id, `Balance of QuickBooks ${isInv ? 'invoice' : 'bill'} #${number}`, placeholder, balance, balance);
      s.created++;
    }
    return s;
  }

  // ---------- routes ----------
  const IMPORTERS = {
    iif: (b) => importIIF(b.text),
    journal: (b) => importJournal(b.text),
    'trial-balance': (b) => importTrialBalance(b.text, b.date),
    'open-invoices': (b) => importOpen('invoice', b.text),
    'unpaid-bills': (b) => importOpen('bill', b.text),
  };
  on('POST', '/api/import/:kind', (p, b) => {
    const fn = IMPORTERS[p.kind];
    if (!fn) bad('Unknown import type');
    if (!b.text) bad('Choose a file');
    const DRY = Symbol('dry');
    try {
      return tx(() => {
        const summary = fn(b);
        if (b.dryRun) throw { [DRY]: summary };
        run('INSERT INTO import_log(kind, filename, summary) VALUES (?,?,?)', p.kind, b.filename || '', JSON.stringify(summary));
        return { summary, imported: true };
      });
    } catch (e) {
      if (e && e[DRY]) return { summary: e[DRY], imported: false };
      throw e;
    }
  });
  on('GET', '/api/import/log', () => all('SELECT * FROM import_log ORDER BY id DESC'));

  return { parseCSV, parseIIF };
};
