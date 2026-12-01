# Galla: hardware shop counter

Billing with GST invoices, returns and exchanges, stock, supplier invoices, expenses and profit reports for one hardware shop with one or more counters.

## What the shop gets

- **Billing**: barcode or name search, quantity and rate per line, bill discount (₹ or %), cash, UPI, card or split payment, change to return, hold bills, F2 / F9 shortcuts. The tax invoice shows CGST and SGST by rate, HSN codes and the amount in words. Bills print on A5, A4 or an 80 mm receipt printer, or download as a PDF.
- **Returns and exchange** against any bill. The refund is what was actually paid after discount. Damaged items stay out of stock.
- **Stock**: receive stock from suppliers, read a supplier invoice (photo, PDF, CSV or pasted text), low-stock list with an order sheet, and a movement log where every unit in or out has a date, time and name.
- **Money**: expenses, a dashboard, and a profit and loss report with GST by rate and the cash that should be in the drawer. CSV downloads for everything.
- **Staff**: the owner sees everything. Cashiers can bill, take returns and check prices, but never see costs, profit or expenses (the server does not send them).
- **Live on every counter**: a bill made on one counter updates stock on all the others at once.

## Security

- A computer or tablet must be **connected once with the owner password** before anyone can use it. After that, staff unlock with a **4-digit PIN**. From the open internet nobody can even see who works at the shop.
- 5 wrong PINs lock that person for 5 minutes. 8 wrong owner passwords lock that address for 15 minutes.
- Passwords and PINs are stored as scrypt hashes. Sessions use httpOnly cookies. Requests from other websites are refused.
- The owner can remove a lost counter or block a cashier, which signs them out everywhere immediately.
- All totals, GST, refunds and stock changes are calculated on the server inside one database transaction. Two counters can never sell the same last item twice, and bill numbers never repeat.

## Running it on a computer

You need Node.js 22.13 or newer (24 recommended).

```bash
npm install
npm run build
npm start                 # http://localhost:4310
```

The first visit asks for the shop name, the owner's PIN and the owner password.

To show a demo with a sample shop and 45 days of history (**this deletes the existing data**):

```bash
npm run seed:demo -- --reset
```

Demo logins: owner password `galla-demo-2026`. PINs: Ravi Kumar (owner) `1234`, Meena `1111`, Suresh `2222`.

During development, `npm run dev` runs the API with reload plus the Vite dev server on http://localhost:5310.

## Putting it live

The app is one Node process and one SQLite database file in `DATA_DIR`. Any host that keeps a disk works:

**Docker (any VPS: DigitalOcean, Hetzner, AWS Lightsail, Railway, Fly.io with a volume)**

```bash
docker build -t galla .
docker run -d --name galla --restart unless-stopped -p 4310:4310 \
  -v galla-data:/data -e ANTHROPIC_API_KEY=sk-ant-... galla
```

**Without Docker (Ubuntu VPS)**: `npm ci && npm run build`, then keep `npm start` running with systemd or pm2. Copy `.env.example` to `.env` first.

**HTTPS is required in production.** Put the app behind a reverse proxy that handles the certificate. Caddy is the simplest:

```
shop.example.com {
    reverse_proxy localhost:4310
}
```

`NODE_ENV=production` turns on secure cookies and trusts the proxy's address headers.

Do not use hosts that wipe the disk on every deploy (for example Vercel, Netlify, or Render's free tier without a disk). The database would be lost.

## Backups

- The server writes a copy of the whole database to `DATA_DIR/backups/galla-YYYY-MM-DD.db` once a day and keeps the last 30 (`BACKUP_KEEP_DAYS`).
- The owner can download a copy at any time: **Shop details > Download backup**.
- Copy the backups off the server regularly. To restore, stop the app, replace `DATA_DIR/galla.db` with a backup file (and delete `galla.db-wal` and `galla.db-shm` if present), then start it again.

## Reading supplier invoices with AI

Set `ANTHROPIC_API_KEY` to let the owner upload a photo or PDF of a supplier's bill. Claude reads the lines and matches them to the product list, and the owner confirms before anything changes. The key stays on the server. Without a key, pasted text and CSV invoices still work through the built-in reader. Set `GALLA_AI_MODEL` to use a different Claude model (default `claude-opus-5-5`).

## Tests

```bash
npm test            # bill maths + API: access, oversell races, returns, exchange, stats, backup
npm run typecheck
```

## Layout

```
server/   Fastify API, SQLite schema, sign-in, live updates, daily backups
shared/   bill maths used by both the server and the browser
web/      React screens (design kept from the original prototype)
scripts/  demo data, build helpers
tests/    automated tests
```
