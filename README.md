# HtecBooks

A self-hosted, double-entry bookkeeping app for internal use: invoices, bills, expenses,
chart of accounts, journal entries and financial reports.

## Run

Requires **Node.js 22.5+**. No `npm install` needed: there are no dependencies.

```bash
npm start            # http://localhost:3000
PORT=8080 npm start  # another port
npm test             # accounting tests against a temporary database
```

Data is stored in `data/htecbooks.db` (SQLite). Back up by copying that file
(or set `DB_FILE=/path/to/file.db`). Settings → *Download JSON export* also dumps everything.

## Features

| Area | What you get |
|---|---|
| **Sales** | Customers; invoices with line items, sales tax, due dates; partial or full payments; status (Open / Partial / Overdue / Paid); printable invoice |
| **Purchases** | Vendors; bills and bill payments; direct expenses paid from bank or credit card |
| **Accounting** | Editable chart of accounts with a sensible default list; manual journal entries (opening balances, depreciation, transfers); a register for every account with running balance |
| **Reports** | Profit & Loss, Balance Sheet, Trial Balance, A/R aging, A/P aging; print or export to CSV |
| **Dashboard** | Cash, receivables, payables, year-to-date net income, monthly income vs expenses chart |

## How the books work

Every transaction posts a balanced journal entry; reports are computed only from the journal.

| Transaction | Debit | Credit |
|---|---|---|
| Invoice | Accounts Receivable | Income account(s) + Sales Tax Payable |
| Payment received | Bank | Accounts Receivable |
| Bill | Expense / asset account(s) | Accounts Payable |
| Bill payment | Accounts Payable | Bank |
| Expense | Expense account | Bank / credit card |

Editing or deleting an invoice, bill or expense removes and re-posts its entry, so the
the books always match the documents. Unbalanced entries are rejected.

**Getting started:** Settings (company name, currency) → post an opening-balance journal entry
(Dr Checking, Cr Opening Balance Equity) → add customers/vendors → start invoicing.

## Not included (yet)

User logins (run it on a trusted network or behind a VPN / reverse proxy with auth),
bank feed import, payroll, inventory quantity tracking, multi-currency, emailing invoices.
