# Restaurant Kart

Dev: `export JWT_SECRET=<32+ chars>; npm run dev`, then `node tools/token.mjs` and paste the token into / (POS) or /admin.html (manager). Seeded demo tenant, in-memory.
Prod: set DATABASE_URL + JWT_SECRET (your auth provider HS256 secret; `sub` = user id), run `npm run migrate`, then `node dev.mjs`.
First login of a new user: POST /api/org {name, outlet_name, prefix} (no UI yet).

Auth provider (e.g. Supabase Auth): set AUTH_URL + AUTH_ANON_KEY (login page uses its email/password endpoints), and JWKS_URL for asymmetric keys (or JWT_SECRET for HS256). Optional JWT_AUDIENCE (Supabase: authenticated).
Pages: /login.html (sign in/up, then restaurant setup), / (POS), /admin.html (inventory, menu+recipes, staff, accounts).

Roles: owner/manager -> /admin.html, cashier -> / (POS), chef -> /kot.html (kitchen board). Invite staff by email from the Team section; they join automatically when they sign in with that email (your auth provider must verify emails).
Offline invoices: each POS device registers once and numbers bills {prefix}-D{device}-{n}; confirm with your accountant that per-device series suit your GST invoicing.

Invites: owner/manager gets a single-use link (/login.html?invite=CODE); email auto-join only happens when the token says email_verified.
Tables: POS "Table" field -> Send to kitchen (KOT per round) -> pay to settle the tab; kitchen board shows tickets; managers can void a ticket with a reason (audited).
Invoices: set legal name, GSTIN, FSSAI, GST% in /admin.html; /invoice.html prints a tax invoice; "Check invoice gaps" lists missing numbers per device series.

QR ordering: /tables.html (manager) creates tables and printable QR codes; guests scan -> /order.html (no login). Set PUBLIC_URL (the https address guests reach) before printing QRs, and QR_SECRET if you use JWKS_URL. A table first guest order waits for staff to Confirm on /dashboard.html; later ones go straight to the kitchen. Guests can request the bill; staff then bill the table in the POS (table field).

Guest UPI payment: set your UPI ID in /admin.html (Invoice settings). Guest taps Pay now -> sees a QR/UPI link for the exact total (incl. GST) that pays YOUR UPI ID directly; the platform never holds the money. UPI gives no automatic success signal, so after the guest taps "I paid" staff check their UPI app/bank and tap "Received: bill it" on /dashboard.html, which issues the invoice. For automatic confirmation you need a payment gateway with merchant onboarding (not built).

## Deploy to Vercel (from GitHub)
1. Create a Postgres database (Supabase works well; use its *Transaction pooler* connection string). In Supabase, turn the Data API off for this project: the API server is the only client of these tables.
2. Run the schema once: add `DATABASE_URL` as a GitHub repository secret and run the **migrate** workflow, or run `DATABASE_URL=... node migrate.mjs` locally. Re-run it after every new file in `db/migrations`.
3. In Vercel: Add New Project -> import this GitHub repo (framework: Other, no build command). Add the variables from `.env.example`. Deploy.
4. Open `https://your-app.vercel.app/login.html`, sign up, create your restaurant, set GSTIN and UPI ID, add tables, print QR codes (set `PUBLIC_URL` first).
Checks: `npm test` (in-memory), `npm run test:pg` (real Postgres; not as root). Never set `SEED_DEMO` in production.

## Test mode (login and signup switched off)
Set `AUTH_DISABLED=1` (plus `DATABASE_URL`, and `PUBLIC_URL` for QR codes). Everyone who opens the site is the owner of a seeded "Demo Cafe", the login page is skipped, a yellow TEST MODE banner shows, and the database is migrated automatically on start.
Remove `AUTH_DISABLED` before real use: with it on, anyone who has the link has full access.
Without `DATABASE_URL` on Vercel the in-memory database resets constantly, so always set one (a free Supabase or Neon Postgres is enough).

## Local browser storage mode (no database, no login)
If the server has no settings (or you open any page with `?mode=local`), the app runs entirely inside the browser: the same SQL and business code run on PGlite (Postgres in WebAssembly) and save to this browser's IndexedDB. You are the owner of a seeded "Demo Cafe". POS, inventory, recipes, staff, payroll, expenses, P&L, GST export, invoices, table tabs and the kitchen board all work.
- Data stays on that one browser and device. Clearing site data deletes it. Reset it with `?reset=1`. Use `?mode=server` to go back to the server.
- One tab at a time can open the data. Other devices (kitchen screen, guests' phones) cannot see it, so table QR ordering and guest UPI payments are online-only.
- First load downloads about 14 MB (the engine); later loads come from cache.
- The build step `npm run vendor` (run automatically by Vercel via vercel.json) copies the engine into `public/vendor`. For local static use run it once yourself.

## Dine-in flow
1. Guest scans the table QR, orders, taps Submit: the order appears on the kitchen board straight away (turn on "Staff must confirm a table's first guest order" in Manager settings if you worry about pranks).
2. The counter (Live dashboard) sees each table's running total and a BILL REQUESTED badge if the guest asked.
3. When the guest finishes, staff tap "Print bill" (a provisional bill, 80 mm receipt size), take it to the table, collect payment, then tap Cash / UPI / Card on the dashboard. That issues the GST invoice, which they can print too.

## Speed notes
- Static files are cached by a service worker (pages: network first; css/js: instant then refreshed; the 14 MB local engine: cached after the first download) and by Vercel cache headers.
- `vercel.json` pins functions to `dub1` (Dublin), next to the Supabase project (eu-west-1), so the server-to-database hop is tiny. If you ever move the database, change `regions` to match it.
- Live pages stop polling while their tab is hidden; the Manager page loads its data in parallel.

## Supabase project "Restaurant Kart"
Project ref `tbhemndtsqzhkqtctvga` (eu-west-1). Put the values from `.env.example` in Vercel, add your database password in `DATABASE_URL`, redeploy. With `AUTO_MIGRATE=1` the tables are created on first start.
In Supabase > Authentication: set Site URL to your Vercel address; for testing you can switch off "Confirm email" (otherwise sign-up waits for an email, and the built-in sender allows only a few per hour).

## Manager pages
The sidebar "Manager" item opens a dropdown (on phones: an overview page) with six standalone pages under `/manager/`: Inventory, Menu, Team, Invoice settings, Staff, Accounts. They share `public/mgr.js`.

## Online first, browser storage only as a fallback
Every page first asks `/api/health` (can the server reach Supabase?). If yes, everything is saved in Supabase. If not, the app saves to this browser instead and a banner says why, with a "Try the online server again" link (`?retry=1`). Browser data is never copied to Supabase automatically.
`/api/health` should return `{"ok":true}` once Vercel has the environment variables and the database password is right.

QR codes: set PUBLIC_URL to your site address (https://...). If it is typed without https:// the server adds it. Guests always use the online server; they never fall back to browser storage.
