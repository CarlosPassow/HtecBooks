# Installing HtecBooks

HtecBooks runs on a **Linux server** in the office (Ubuntu or Debian). Staff use it from their
**Windows PCs** in a web browser. Customers pay online at **https://pay.htecmarine.com** through
Stripe, and invoices are emailed from your IONOS mailbox. Your website and email stay at IONOS.

```
Windows PCs ──── http://<server>:3000 ────────────────────────────┐
                                                                   ▼
Customer ── email link ──► https://pay.htecmarine.com ─► router ─► Linux server: Caddy (HTTPS) ─► HtecBooks
```

The server must stay **on and connected**, or customers can't open payment links.

## 1. Copy HtecBooks to the server (from a Windows PC)

Windows 10/11 already includes `ssh` and `scp`. Open **PowerShell**:

```powershell
# download the code (or use GitHub's "Download ZIP" and unzip it)
git clone https://github.com/CarlosPassow/repo1.git htecbooks
scp -r htecbooks  youruser@<server-ip>:~/
ssh youruser@<server-ip>
```

Prefer clicking? **WinSCP** (free) copies folders to the server with drag and drop.

## 2. Run the installer (on the server)

```bash
cd ~/htecbooks
sudo bash deploy/install-linux.sh --domain pay.htecmarine.com
```

It installs Node.js 22, puts HtecBooks in `/opt/htecbooks`, starts it automatically at boot,
schedules a **daily backup** (23:30), and installs **Caddy**, which gets the HTTPS certificate
for pay.htecmarine.com by itself. Leave off `--domain …` to try it on the office network first.

When it finishes it prints the address. On a Windows PC open **http://\<server-ip\>:3000**,
create the administrator account, then fill in **Settings** (company name, address, currency).
Tip: in Edge, *⋯ → Apps → Install this site as an app* gives everyone a desktop icon.

**To update later:** copy the new HtecBooks folder over and run the same command again.
Your data, backups and settings are kept.

## 3. Email and Stripe settings

On the server: `sudo nano /opt/htecbooks/.env` (Ctrl+O saves, Ctrl+X exits), then
`sudo systemctl restart htecbooks`.

**IONOS email.** In the IONOS control panel create a mailbox, e.g. `billing@htecmarine.com`.
Put the address in `SMTP_USER` and its password in `SMTP_PASS`. Server `smtp.ionos.com`, port 587
(`smtp.ionos.co.uk` / `smtp.ionos.de` for UK / German IONOS accounts).
Check it with **Settings → Send test email**.

**Stripe.**
1. Open an account at https://dashboard.stripe.com; add business details and your bank account.
2. Developers → API keys → copy the **secret key** into `STRIPE_SECRET_KEY` (start with `sk_test_…`).
3. Settings → Payment methods: Cards on; optionally **ACH Direct Debit** (cheaper for large invoices).
4. Once step 4 below works: Developers → Webhooks → **Add endpoint**
   `https://pay.htecmarine.com/stripe/webhook`, events `checkout.session.completed` and
   `checkout.session.async_payment_succeeded`. Put its signing secret (`whsec_…`) in `STRIPE_WEBHOOK_SECRET`.
   Card payments are recorded without it; bank (ACH) payments need it because they clear days later.

Test with card `4242 4242 4242 4242`, any future date, any CVC. Then switch to the `sk_live_` key and
create the webhook again in live mode.

## 4. Make pay.htecmarine.com reach the server

1. Router: give the server a fixed local address (DHCP reservation), and **forward ports 80 and 443** (TCP) to it.
2. Your office internet address should be **static** (ask your provider). If it changes, set up dynamic DNS.
3. IONOS → Domains & SSL → htecmarine.com → **DNS** → add a record: type **A**, host **pay**,
   value = your office internet address. Don't change the MX (email) or website records.
4. Test from a phone **on mobile data**: open a payment link (Invoices → an invoice →
   *Copy payment link*). It should load with a padlock. Plain https://pay.htecmarine.com/ says "Not found".
   That is intended: from the internet only payment pages are reachable; the bookkeeping
   screens open only from the office network. For access from home, use a VPN into the office.

## 5. Backups

The daily backup writes to `/opt/htecbooks/backups` (newest 60 kept). Run one now with
`sudo systemctl start htecbooks-backup`. **Also keep copies off the server**: e.g. once a week,
WinSCP the `backups` folder to a PC that syncs to OneDrive, or to a USB drive. If the server's
disk dies and there is no outside copy, the books are gone.

## 6. Move from QuickBooks Desktop

The exports are done on the Windows PC that has QuickBooks. In HtecBooks open
**Import from QuickBooks** and follow the steps there, in order, on a fresh install. Each file shows a
preview before anything is saved. Afterwards compare the Balance Sheet and Profit & Loss with
QuickBooks for the same dates; they should match to the cent. Keep QuickBooks until you've
closed a month or two in HtecBooks.

## Handy commands (on the server)

| What | Command |
|---|---|
| Status | `systemctl status htecbooks` |
| Live log | `journalctl -u htecbooks -f` |
| Restart after changing `.env` | `sudo systemctl restart htecbooks` |
| Backup now | `sudo systemctl start htecbooks-backup` |
| HTTPS / Caddy log | `journalctl -u caddy -n 50` |
