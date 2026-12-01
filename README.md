# Rivetra: hardware shop counter

Billing with GST invoices, stock, suppliers, prices and owner analytics for one hardware shop with one or more counters. The name lives in `web/src/brand.tsx`; change `BRAND` there to rename the app.

## What the shop gets

**At the counter**
- **Billing:** the whole catalogue is on screen as cards with category chips. Typing filters it as you type, a barcode scan or Enter adds the top match, and `3*code` adds three. The bill builds on the right: quantity and rate per line, discount (₹ or %), and cash, UPI, card or split payment with change to return. Bills can be held. F2 jumps to search, F9 completes the bill.
- **Invoices:** with a shop GSTIN, the bill is a tax invoice showing CGST/SGST by rate, HSN codes and the amount in words. Without a GSTIN, it is a plain bill. Bills print on A5, A4 or an 80 mm receipt printer, or download as a PDF.
- **Returns and exchange** against any bill. The refund is what was actually paid after discount. Damaged items stay out of stock.

**For the owner**
- **Dashboard:**
  - Today, the last 7 days and this month, each against the period before.
  - Profit after expenses, stock value and items to restock.
  - **Suggestions** in plain words, for example "Order 3 items this week", "Saturday is your busiest day", "Paints are up 40%", "₹33,200 is stuck in stock that is not selling", "14 prices need a look", and "Last year January was 20% busier".
  - The 12-month trend, busiest weekdays and hours, category growth, top products, payment mix and sales per cashier.
- **Inventory:** stock value at cost and retail, and for every item how much sells a day and how many days of stock are left. Items are flagged as low, out, running out this week, slow, or not selling. A suggested order quantity covers the "keep stock for N days" setting. The order list can go straight to Receive stock, to a CSV, or to the supplier on WhatsApp.
- **Low-stock alerts:** a bell with the list, and a desktop notification on the owner's computer the moment any counter's sale pushes an item low.
- **Suppliers:** name, contact person, phones, address, GSTIN and notes. Each one shows the products they supply with the last cost and date, every delivery, and the total bought. There are Call and WhatsApp buttons, and an order message for their low items.
- **Stock in:** receive stock manually, or **import the supplier's bill**:
  - Formats: a photo, scan, PDF, Excel or CSV.
  - Photos are read on the counter computer itself (in-browser OCR, which removes table borders first), or by Claude when an API key is set.
  - Lines are matched to products, and the app remembers each supplier's wording for next time. Unknown lines can become new products with a suggested price.
  - Stock counts go up and supplier costs are updated. If a cost rose, the app offers new prices that keep the same margin.
- **Prices:** edit prices one by one or in bulk (± %, a margin on cost, or the suggested price). Every change is kept in each product's price history. New prices reach every counter at once.
- **Expenses**, a **profit and loss** report, **GST by rate**, cash that should be in the drawer, and CSV downloads.
- **Staff:** cashiers bill, take returns and check prices. They never see costs, profit, suppliers or expenses (the server does not send them).

## Security

- A computer must be **connected once with the owner password**. Then staff unlock it with a **4-digit PIN**. From the open internet, nobody can even see who works at the shop.
- 5 wrong PINs lock that person for 5 minutes. 8 wrong owner passwords lock that address for 15 minutes.
- Passwords and PINs are stored as scrypt hashes. Sessions use httpOnly cookies. Requests from other websites are refused. A strict Content-Security-Policy is applied.
- The owner can remove a lost counter or block a cashier, which signs them out everywhere at once.
- Totals, GST, refunds and stock changes are calculated on the server inside one database transaction. Two counters can never sell the same last item twice, and bill numbers never repeat.

## Running it on a computer

Node.js 22.13 or newer (24 recommended).

```bash
npm install
npm run build        # also copies the OCR engine into the site
npm start            # http://localhost:4310
```

The first visit asks for the shop name, the owner's PIN and the owner password.

**Demo shop** with 64 products, 5 suppliers and 13 months of seasonal history (**this deletes existing data**):

```bash
npm run seed:demo -- --reset
```

Owner password `galla-demo-2026`. PINs: Ravi Kumar (owner) `1234`, Meena `1111`, Suresh `2222`.

`npm run dev` runs the API with reload plus the Vite dev server on http://localhost:5310.

## Settings the owner sets later

Under **Shop details**:
- Shop name, address and phone.
- The GSTIN. Leave it empty until registered: bills then print as a plain "Bill".
- The bill number prefix and the footer line.
- The bill paper size.
- The **GST rate for new products**. Each product's own rate is set on the product.
- The **target margin** used to suggest prices for new products.
- How many days of stock to keep, which drives the reorder quantities.

## Putting it live

One Node process and one SQLite file in `DATA_DIR`. Any host that keeps a disk works:

```bash
docker build -t rivetra .
docker run -d --name rivetra --restart unless-stopped -p 4310:4310 \
  -v rivetra-data:/data -e ANTHROPIC_API_KEY=sk-ant-... rivetra
```

Without Docker (Ubuntu VPS): run `npm ci && npm run build`, then keep `npm start` running with systemd or pm2. Copy `.env.example` to `.env` first.

**HTTPS is required in production.** Put the app behind a proxy that handles certificates; Caddy is simplest:

```
shop.example.com {
    reverse_proxy localhost:4310
}
```

`NODE_ENV=production` turns on secure cookies. Do not use hosts that wipe the disk on every deploy (Vercel, Netlify, Render free tier without a disk).

## Backups

- A copy of the whole database is written to `DATA_DIR/backups/galla-YYYY-MM-DD.db` every day, and the last 30 are kept (`BACKUP_KEEP_DAYS`).
- The owner can download one at any time: **Shop details > Download backup**.
- To restore: stop the app, replace `DATA_DIR/galla.db` with a backup, delete any `galla.db-wal` and `galla.db-shm`, then start the app.

## Reading supplier bills

- **Without any key:**
  - Photos and scanned PDFs are read in the browser (Tesseract OCR, served from the site itself, no outside service).
  - Text PDFs, Excel and CSV files are read directly.
  - Best results come from a photo taken straight on, in good light.
- **With `ANTHROPIC_API_KEY`:** photos and PDFs go to Claude on the server, which reads handwritten and unusual layouts too. The key never reaches a browser. `GALLA_AI_MODEL` changes the model (default `claude-opus-5-5`).

## Tests

```bash
npm test            # bill maths, OCR line parsing, access, oversell races, returns, exchange,
                    # suppliers, bill import with new products, prices, analytics, backup
npm run typecheck
```

## Layout

```
server/   Fastify API, SQLite schema and migrations, sign-in, live updates, analytics, daily backups
shared/   bill maths, invoice-line parsing and price rules, used by server and browser
web/      React screens; web/src/readers.ts reads bill photos, PDFs and sheets in the browser
scripts/  demo data, build helpers
tests/    automated tests
```
