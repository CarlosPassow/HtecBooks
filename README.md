# HtecBooks

A self-hosted, double-entry bookkeeping app for internal use: invoices, bills, expenses,
chart of accounts, journal entries and financial reports.

## Run

Requires **Node.js 22.5+**.

```bash
npm install          # one dependency: nodemailer (email)
npm start            # http://localhost:3000, then create the admin account
npm test             # accounting, import and payment tests against temporary databases
npm run backup       # safe copy of the database into backups/
```

Configuration (email, Stripe, public address) goes in a `.env` file; see `.env.example`.
**Installing on the Linux server (used from Windows PCs) and putting it online: see [DEPLOY.md](DEPLOY.md).**

Data is stored in `data/htecbooks.db` (SQLite). Back up by copying that file
(or set `DB_FILE=/path/to/file.db`). Settings → *Download JSON export* also dumps everything.

## Features

| Area | What you get |
|---|---|
| **Sales** | Customers; invoices with line items, sales tax, due dates; partial or full payments; status (Open / Partial / Overdue / Paid); printable invoice |
| **Purchases** | Vendors; bills and bill payments; direct expenses paid from bank or credit card |
| **Accounting** | Editable chart of accounts with a sensible default list; manual journal entries (opening balances, depreciation, transfers); a register for every account with running balance |
| **Reports** | Profit & Loss, Balance Sheet, Trial Balance, A/R aging, A/P aging; print or export to CSV |
| **Online invoicing** | Email invoices from your IONOS mailbox; each invoice has a private link where the customer can view, print and pay by card or bank (Stripe). Payments, and Stripe's fee, are recorded automatically and a receipt is emailed |
| **QuickBooks Desktop import** | Chart of accounts, customers, vendors (.IIF); full transaction history (Journal report) or opening balances (Trial Balance); open invoices and unpaid bills. Every import is previewed first |
| **Users** | Sign-in required; add users, change passwords; repeated wrong passwords lock that login for 15 minutes |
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
| Online (Stripe) payment | Stripe Balance | Accounts Receivable |
| Stripe fee | Bank Fees | Stripe Balance |

When Stripe pays out to your bank, record a journal entry: Dr Checking, Cr Stripe Balance.

Editing or deleting an invoice, bill or expense removes and re-posts its entry, so the
the books always match the documents. Unbalanced entries are rejected.

**Getting started:** Settings (company name, currency) → post an opening-balance journal entry
(Dr Checking, Cr Opening Balance Equity) → add customers/vendors → start invoicing.

## Not included (yet)

Bank feed import, payroll, inventory quantity tracking, multi-currency, user roles/permissions,
PDF attachments on invoice emails (customers get a link instead), automatic payment reminders.
QuickBooks items/products, estimates, sales receipts' item detail, attachments and payroll
records are not imported (their accounting effect is, through the Journal report).
