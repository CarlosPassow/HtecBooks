# Installing HtecBooks on the office computer

This puts HtecBooks on your own computer, sends invoices from your IONOS mailbox, and lets
customers pay online at **https://pay.htecmarine.com** through Stripe. Your main website
and email stay at IONOS untouched; you only add one DNS record.

```
Customer ──email link──► https://pay.htecmarine.com ──► your router ──► Caddy (HTTPS) ──► HtecBooks :3000
                                                                                         ▲
Office staff ──────────────────────────────── http://<computer-name>:3000 ───────────────┘
```

> The computer must be **on and online** for customers to open payment links. Turn off sleep mode.

## 1. Install HtecBooks

1. Install **Node.js 22 LTS** (or newer) from https://nodejs.org.
2. Copy the HtecBooks folder to the computer, e.g. `C:\HtecBooks` (Windows) or `/opt/htecbooks` (Linux).
3. In that folder run:
   ```
   npm install --omit=dev
   npm start
   ```
4. Open http://localhost:3000 and create the administrator account.
   Then **Settings**: company name, address, currency.
5. Stop it (Ctrl+C) and continue below.

## 2. Settings file (`.env`)

Copy `.env.example` to `.env` and fill it in.

**IONOS email.** Use a real mailbox, e.g. create `billing@htecmarine.com` in the IONOS control panel
(Email → create mailbox). Put the full address in `SMTP_USER` and its password in `SMTP_PASS`.
Server `smtp.ionos.com`, port `587` (use `smtp.ionos.co.uk` / `smtp.ionos.de` if your IONOS account is UK / German).
After restarting, use **Settings → Send test email**.

**Stripe.**
1. Create an account at https://dashboard.stripe.com and complete the business details and bank account.
2. Developers → API keys → copy the **secret key** into `STRIPE_SECRET_KEY` (start with `sk_test_…`).
3. Settings → Payment methods: turn on Cards and, if you want cheaper bank payments, **ACH Direct Debit**.
4. After step 3 below is working: Developers → Webhooks → **Add endpoint**
   `https://pay.htecmarine.com/stripe/webhook`, events `checkout.session.completed` and
   `checkout.session.async_payment_succeeded`. Copy the signing secret (`whsec_…`) into `STRIPE_WEBHOOK_SECRET`.
   (Card payments are recorded even without it; bank/ACH payments need it because they clear days later.)

Test with card `4242 4242 4242 4242`, any future date, any CVC. When happy, swap in the `sk_live_` key
and create the webhook again in live mode.

## 3. Make pay.htecmarine.com reach the computer

### Option A (recommended): router port-forward + Caddy

1. Give the computer a fixed address on your network (router setting: "DHCP reservation").
2. On the router, forward ports **80 and 443** (TCP) to that computer.
3. Find your office internet address (search "what is my IP"). It should be **static**; ask your
   internet provider. If it changes, use a dynamic-DNS updater (IONOS offers DynDNS through its API).
4. IONOS → Domains & SSL → htecmarine.com → **DNS** → Add record:
   type **A**, host **pay**, points to your office IP. Do not touch the MX (email) or website records.
5. Install **Caddy** (https://caddyserver.com/download). It gets the HTTPS certificate automatically.
   Create a file named `Caddyfile`:
   ```
   pay.htecmarine.com {
       # Customers and Stripe can reach only the payment pages.
       @public path /pay/* /stripe/webhook
       handle @public {
           reverse_proxy localhost:3000
       }
       # The bookkeeping screens only from inside the office network.
       @office remote_ip private_ranges
       handle @office {
           reverse_proxy localhost:3000
       }
       respond "Not found" 404
   }
   ```
   Run `caddy run` in that folder (or install it as a service: `caddy service install` on Windows
   via the docs, `systemctl enable --now caddy` on Linux with the file at `/etc/caddy/Caddyfile`).
6. Check: from a phone **on mobile data**, open an invoice's payment link (Invoices → open one →
   *Copy payment link*). It should load with a padlock. https://pay.htecmarine.com/ itself should say "Not found".

Staff use HtecBooks at `http://<computer-name>:3000` (or its IP) from office computers.
To reach the full app from outside the office, use a VPN into the office rather than opening it up.

### Option B: Cloudflare Tunnel (no router changes)

If you can't forward ports, Cloudflare Tunnel works without opening anything on the router, but it
requires moving htecmarine.com's DNS to Cloudflare (your IONOS email and website keep working if
every DNS record, especially MX, is copied over). Ask before doing this; it touches your email.

## 4. Run it automatically

**Windows:** install NSSM (https://nssm.cc), then in an administrator command prompt:
```
nssm install HtecBooks "C:\Program Files\nodejs\node.exe" "--no-warnings C:\HtecBooks\server.js"
nssm set HtecBooks AppDirectory C:\HtecBooks
nssm start HtecBooks
```
Power settings: never sleep. Windows Update: set active hours so it restarts at night.

**Linux (systemd):** `/etc/systemd/system/htecbooks.service`
```
[Unit]
Description=HtecBooks
After=network-online.target
[Service]
WorkingDirectory=/opt/htecbooks
ExecStart=/usr/bin/node --no-warnings server.js
Restart=always
User=htecbooks
[Install]
WantedBy=multi-user.target
```
then `sudo systemctl enable --now htecbooks`.

## 5. Backups (do not skip)

Your books live in one file, `data/htecbooks.db`. `npm run backup` makes a safe copy in
`backups/` while HtecBooks is running (keeps the latest 60). Schedule it daily (Windows Task
Scheduler / cron) **and** copy the `backups` folder off the computer (OneDrive, Google Drive,
IONOS HiDrive, or a USB drive). A dead disk without an off-site copy means lost books.

## 6. Move from QuickBooks

In HtecBooks open **Import from QuickBooks** and follow the steps on that page, in order, on a fresh
install. Each file shows a preview before anything is saved. Afterwards compare HtecBooks'
Balance Sheet and Profit & Loss with the same reports in QuickBooks for the same dates; they
should match to the cent. Keep QuickBooks (read-only) until you've closed a month or two in HtecBooks.
