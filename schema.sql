CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('Asset','Liability','Equity','Income','Expense')),
  subtype TEXT DEFAULT '', description TEXT DEFAULT '', system INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT, phone TEXT, address TEXT, notes TEXT);
CREATE TABLE IF NOT EXISTS vendors   (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT, phone TEXT, address TEXT, notes TEXT);

CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id),
  number TEXT, date TEXT NOT NULL, due_date TEXT, notes TEXT,
  tax_rate REAL DEFAULT 0, tax REAL DEFAULT 0, total REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS bills (
  id INTEGER PRIMARY KEY, vendor_id INTEGER NOT NULL REFERENCES vendors(id),
  number TEXT, date TEXT NOT NULL, due_date TEXT, notes TEXT,
  tax_rate REAL DEFAULT 0, tax REAL DEFAULT 0, total REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS doc_items (
  id INTEGER PRIMARY KEY, doc_type TEXT NOT NULL, doc_id INTEGER NOT NULL,
  description TEXT, account_id INTEGER NOT NULL REFERENCES accounts(id), qty REAL, rate REAL, amount REAL
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY, doc_id INTEGER NOT NULL REFERENCES invoices(id), date TEXT NOT NULL,
  amount REAL NOT NULL, account_id INTEGER NOT NULL REFERENCES accounts(id), reference TEXT
);
CREATE TABLE IF NOT EXISTS bill_payments (
  id INTEGER PRIMARY KEY, doc_id INTEGER NOT NULL REFERENCES bills(id), date TEXT NOT NULL,
  amount REAL NOT NULL, account_id INTEGER NOT NULL REFERENCES accounts(id), reference TEXT
);
CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, payee TEXT,
  account_id INTEGER NOT NULL REFERENCES accounts(id), category_id INTEGER NOT NULL REFERENCES accounts(id),
  amount REAL NOT NULL, memo TEXT
);

-- The general ledger: every transaction above posts a balanced entry here.
CREATE TABLE IF NOT EXISTS journal_entries (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, memo TEXT, source_type TEXT, source_id INTEGER
);
CREATE TABLE IF NOT EXISTS journal_lines (
  id INTEGER PRIMARY KEY, entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES accounts(id), debit REAL DEFAULT 0, credit REAL DEFAULT 0, memo TEXT
);
CREATE INDEX IF NOT EXISTS ix_lines_acct ON journal_lines(account_id);
CREATE INDEX IF NOT EXISTS ix_entries_src ON journal_entries(source_type, source_id);
