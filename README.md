# HouzzLens: hardware shop counter

Billing with GST invoices, stock, suppliers, prices and owner analytics for hardware shops, each with one or more counters. One server runs many shops (companies); a **platform console** at `/platform` controls them all. The name lives in `web/src/brand.tsx`; change `BRAND` there to rename the app.

## Platform and plans

- **Platform console** (`/platform`, for the people who run HouzzLens, not for shops): overview (companies by status and plan, monthly recurring revenue, renewals due, read-only and suspended shops), companies (create, edit, plan, renewal date, price, counter and staff limits, suspend, reactivate, close, reset the owner's password or PIN, download a shop's backup), billing (record payments, which can extend the renewal; CSV export), plans (prices, limits, grace days, support contact), settings (WhatsApp), platform admins, two-step sign-in with an authenticator app, and an audit log of every change.
- **Each shop has its own database file**, so shops never see each other's data. A browser is tied to one shop by its **shop code**, asked once per computer. Then, as before, the owner password connects the counter and staff unlock it with their PIN.
- **Subscription status:** after the renewal date a shop keeps full access for the grace period (7 days by default), then becomes **read-only**: everything can be viewed, nothing can be changed. A **suspended** shop cannot be opened at all.
- **Plans:**

  | | Standard | Pro |
  |---|---|---|
  | Everything in "What the shop gets" below | ✓ | ✓ |
  | WhatsApp: share a bill / order / reminder (opens WhatsApp on the counter) | ✓ | ✓ |
  | Counters / staff (default, changeable per plan and per shop) | 3 / 10 | unlimited |
  | **Automatic WhatsApp**: bill to the customer, daily closing summary to the owner, payment reminders | | ✓ |
  | **Customer credit (khata)**: credit and part-credit bills, payments received, balances, statements, credit limits, reminders | | ✓ |
  | **Quotations**: quote from the billing screen, turn it into a bill later at today's prices | | ✓ |
  | **GST returns**: GSTR-1 ready B2B, B2C, HSN, credit notes and document summary, CSV export | | ✓ |

  Pro pages show in every shop's menu with a "Pro" tag; on Standard they explain the feature instead. The server enforces the plan on every request.

### First start of a platform server

1. Set `PLATFORM_ADMIN_EMAIL` and `PLATFORM_ADMIN_PASSWORD` (10+ characters) in `.env` and start the server. The first admin is created once; then remove the password from `.env`.
2. Sign in at `https://<your-domain>/platform`, turn on two-step sign-in under **Account**, set prices and the support phone under **Plans**.
3. **Companies > New company** creates a shop with its owner. Give the owner the handover card: the site address, the **shop code**, the owner password (shown once) and their PIN.
4. A shop that already ran on this server (`DATA_DIR/galla.db`) is registered automatically as shop code `main` (`LEGACY_COMPANY_CODE`) on the Pro plan, and its counters keep working without entering a code.

Locked out of the console? On the server: `npm run platform:admin -- list | add <email> [password] | reset-password <email> [password] | disable-totp <email>` (runs `dist/platform-admin.mjs`; in Docker: `docker exec -it rivetra node dist/platform-admin.mjs list`).

### WhatsApp

- **Every plan** gets click-to-chat links (`wa.me`): the counter's WhatsApp opens with the bill, supplier order or reminder already typed. Nothing to set up. The **WhatsApp** button on a bill saves the bill PDF and opens that customer's chat with a thank-you message typed in; the cashier attaches the PDF and presses Send.
- **Pro, automatic sending**, through the WhatsApp Business Cloud API (Meta). One business number, set up once by the platform, sends for all Pro shops:
  1. Create a Meta Business account (business.facebook.com) and finish business verification (otherwise 250 conversations a day).
  2. At developers.facebook.com create a **Business** app and add the **WhatsApp** product.
  3. Under WhatsApp > API Setup add and verify a phone number that is not on the WhatsApp app; copy its **Phone number ID**.
  4. Business Settings > System users: create an admin system user, assign the app and the WhatsApp account, generate a **permanent token** with `whatsapp_business_messaging` and `whatsapp_business_management`. Add a payment method to the WhatsApp account.
  5. In WhatsApp Manager create four templates, category **Utility**, language **English (en)**, with exactly this text:
     - `bill_pdf` (**Header: Document**; HouzzLens attaches each bill's PDF): `Hi {{1}}, thank you for shopping at {{2}}! Your bill {{3}} for Rs {{4}} dated {{5}} is attached. We look forward to seeing you again.`
     - `bill_receipt`: `Hi {{1}}, thank you for shopping at {{2}}. Your bill {{3}} for Rs {{4}} dated {{5}}.`
     - `daily_summary`: `{{1}} closing for {{2}}: {{3}} bills, sales Rs {{4}}, cash Rs {{5}}, UPI Rs {{6}}. Low stock: {{7}}.`
     - `payment_reminder`: `Hi {{1}}, a gentle reminder from {{2}}: Rs {{3}} is due on your account. Please pay at your convenience. Thank you.`
  6. Platform console > **Settings > WhatsApp**: enter the phone number ID and token, **Send test** (uses Meta's built-in `hello_world`, so it works before your templates are approved), then switch sending on.
  7. Each Pro shop's owner chooses in **Shop details > WhatsApp**: send every bill to the customer automatically (as the bill PDF with the thank-you message; if `bill_pdf` is not approved yet, the text bill goes instead), and/or a daily closing summary to the owner's number at a chosen hour. Every message is listed in the shop's WhatsApp log.

  The token is never shown again or sent to any browser. The server needs outbound HTTPS to `graph.facebook.com`. If sending fails or isn't set up, the screens fall back to the `wa.me` link.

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

`NODE_ENV=production` turns on secure cookies. Behind Caddy or nginx set `TRUST_PROXY=true` so sign-in limits see each visitor's real address (only then; without a proxy leave it unset). Do not use hosts that wipe the disk on every deploy (Vercel, Netlify, Render free tier without a disk).

## Backups

- Every day each shop is copied to `DATA_DIR/backups/<shop code>/<shop code>-YYYY-MM-DD.db`, and the platform itself to `DATA_DIR/backups/platform/`. The last 30 of each are kept (`BACKUP_KEEP_DAYS`). Copy the `backups` folder off the server regularly.
- A shop owner can download their shop at any time (**Shop details > Download backup**); a platform admin can download any shop from its page in the console.
- Files: `DATA_DIR/platform.db` (companies, plans, payments, admins, audit), `DATA_DIR/companies/<id>.db` (one per shop; the id is shown on the shop's console page), `DATA_DIR/galla.db` (a shop from before the platform, if any).
- To restore a shop: stop the app, replace its `.db` file with a backup, delete the matching `-wal` and `-shm` files, then start the app.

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
