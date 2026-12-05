# Apka PG

Monthly PG & hostel management for owners in India. Project brief: [`CLAUDE.md`](CLAUDE.md).
Clickable design: [`docs/prototype.html`](docs/prototype.html). Stack and rules: [`docs/decisions.md`](docs/decisions.md).

## Status

- **Milestone 0 — skeleton:** server, migrations, web app shell, tests, CI.
- **Milestone 1 — accounts:** owner sign-up, sign-in, sign out (here / everywhere), change password,
  several PGs per owner, staff logins (manager / caretaker) with PG access, roles checked on the server,
  activity log of sign-ins and changes.
- **Milestone 2 — rooms & beds:** floors (add, rename, reorder, remove), rooms (one or many in a row,
  1–15 sharing, AC, balcony, bathroom, rent per bed, electricity mode), beds made automatically
  (`101-1`, `101-2`…), bed map with filters and vacant beds by room type, occupancy on Home.
- **Milestone 3 — tenants:** add a tenant in 4 steps (draft kept on the phone), bookings (future
  move-in), tenant page with call / WhatsApp, edit, bed shift, cancel with reason, private ID photos
  (R2 or database), Excel / CSV import with preview (all-or-nothing), PG defaults for notice,
  agreement length and lock-in.
- **Milestone 4 — money core:** one append-only ledger; collect payments and deposits (cash / UPI /
  bank / card / cheque), receipts numbered `CODE/26-27/0001` with print / PDF and a private WhatsApp
  link, reversals with a reason, charges, credits, advance refunds, opening balances, deposit register,
  booking cancellation with deposit refund or cancellation charge, dues marker on the bed map.
- **Milestone 5 — monthly billing:** PG billing rules (calendar month or from move-in date, due day,
  grace days, late fee, electricity rate, GST), meter readings per room, preview then make a month's
  bills in one go (rent, food, laundry, parking, discount, electricity), bills numbered
  `CODE/INV/26-27/0001` with print / PDF and a private WhatsApp link, status per bill (paid, part paid,
  unpaid, overdue) paying the oldest bill first, late fees, cancel a wrong bill, change rent from a
  month not yet billed, overdue marker on the bed map.
- **Milestone 6 — notice & move-out:** give, change or withdraw notice (short-notice warning before
  saving), monthly or fixed-term agreements with lock-in and renewals, a Notice & move-out page (on
  notice, agreements ending in 45 days, left with dues), move-out settlement with a live preview
  (unused or unbilled days, electricity read on the move-out day and shared by bed-days, short-notice
  charge that can be waived with a reason, damages), deposit pays the dues first and the rest is
  refunded, a 3-item checklist, a printable statement with a private WhatsApp link, and undo by the
  owner with a reason.

## Run it on your computer

You need Node 22 and PostgreSQL 16.

```bash
cp .env.example .env          # then edit DATABASE_URL and JWT_SECRET
createdb apka_pg_dev
npm install
npm run build                 # builds the web app
npm start                     # http://localhost:3000
```

For live editing, run `npm run dev:api` and `npm run dev:web` (then open http://localhost:5173).

## Checks

| Command                | What it does                                              |
| ---------------------- | --------------------------------------------------------- |
| `npm test`             | API tests, each on its own throw-away PostgreSQL database |
| `npm run e2e`          | Real browser at phone (390 px) and laptop width           |
| `npm run lint`         | Code mistakes                                             |
| `npm run format:check` | Code layout                                               |
| `npm run check`        | All of the above, in order                                |

Tests need `TEST_DATABASE_ADMIN_URL` (default `postgres://postgres:postgres@localhost:5432/postgres`).

## Layout

```
apps/api/     Node 22 + Express 5 server (src/), tests (test/)
apps/web/     Preact + Vite web app
db/migrations numbered SQL files — add new ones, never edit old ones
e2e/          browser tests
docs/         prototype and decisions
```

## Deploy (staging on Render)

1. Render → **New → Blueprint** → choose this repo. It reads `render.yaml` and creates
   `apka-pg-staging` (web, Singapore) and `apka-pg-staging-db` (PostgreSQL 16).
2. `JWT_SECRET` and `DATABASE_URL` are filled in by Render. Nothing to paste.
3. Every merge to `main` deploys after GitHub CI passes. Migrations run when the server starts.

Cost on Render: web service Starter + PostgreSQL Basic-256MB (check Render's current prices).
