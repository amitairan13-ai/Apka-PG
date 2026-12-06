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
- **Milestone 7 — daily running:** dues list oldest-first with a WhatsApp reminder (with your UPI ID)
  and "reminded" recorded, pending paperwork (KYC, police verification, agreement), front desk
  (complaints open → in progress → resolved, visitor in/out, notice board), expenses by category
  (void with a reason, never deleted), reports (billed vs collected for 6 months, profit and loss,
  collection by mode, occupancy by room type), activity log, and a live summary on Home.
- **Milestone 8 — ready for production:** browser tests of every flow, every screen checked at
  390 px in light and dark mode, a tested backup and restore (`npm run backup` / `npm run restore`),
  and a production service on Render that only deploys when you press the button.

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

| Command                | What it does                                                 |
| ---------------------- | ------------------------------------------------------------ |
| `npm test`             | API tests, each on its own throw-away PostgreSQL database    |
| `npm run e2e`          | Real browser at phone (390 px) and laptop width              |
| `npm run lint`         | Code mistakes                                                |
| `npm run backup`       | Full copy of the database, with a fingerprint of the data    |
| `npm run restore`      | Puts a copy into a new, empty database and proves it matches |
| `npm run format:check` | Code layout                                                  |
| `npm run check`        | All of the above, in order                                   |

Tests need `TEST_DATABASE_ADMIN_URL` (default `postgres://postgres:postgres@localhost:5432/postgres`).

## Layout

```
apps/api/     Node 22 + Express 5 server (src/), tests (test/)
apps/web/     Preact + Vite web app
db/migrations numbered SQL files — add new ones, never edit old ones
e2e/          browser tests
docs/         prototype and decisions
```

## Deploy on Railway

`railway.json` holds the build, start and health-check settings, so Railway needs only these
clicks:

1. Railway → **New Project → Deploy from GitHub repo** → choose `Apka-PG`. In the service's
   **Settings → Source**, set the branch to `main`, and turn on **Wait for CI** so a change deploys
   only after the GitHub checks pass.
2. In the same project: **+ New → Database → PostgreSQL**.
3. App service → **Variables**, add:
   - `DATABASE_URL` = `${{Postgres.DATABASE_URL}}` (Railway fills in the real address; it uses
     Railway's private network, so no SSL setting is needed)
   - `JWT_SECRET` = `${{secret(64)}}` (Railway generates a random secret; never type your own)
   - `NODE_ENV` = `production`
   - Optional, for ID photos: the four `R2_…` values (all four or none).
   - For your founder panel (`/founder`): `FOUNDER_MOBILE` = your 10-digit mobile and
     `FOUNDER_PASSWORD` = a long password only you know (at least 10 characters; both or
     neither). Optional `FOUNDER_NAME`. Changing the password here signs out every founder
     session on the next start.
   - For problem alerts on your phone: `ALERT_WEBHOOK_URL`. Easiest is Discord (free, has a phone
     app with notifications): make a server just for you → channel settings → **Integrations →
     Webhooks → New Webhook → Copy Webhook URL**, and paste it here (never in a chat). Slack and
     Telegram addresses work too. Without it, problems still show in the founder panel.
4. App service → **Settings → Networking → Generate Domain**. Open it: `/api/health` should say
   `ok`. Migrations run each time the server starts; if one fails, the new version doesn't start
   and the old one keeps running.

Cost: the Hobby plan includes $5 of usage a month; one small app plus PostgreSQL usually costs
a little more than that. Railway → **Usage** shows the live figure.

**Backups on Railway:** turn on scheduled backups for the Postgres volume (Postgres service →
**Backups**) if your plan offers them. Your own copy works the same as below: use the Postgres
service's `DATABASE_PUBLIC_URL` (Variables tab) as `DATABASE_URL` for `npm run backup`.

## Deploy on Render

1. Render → **New → Blueprint** → choose this repo. It reads `render.yaml` and creates:
   - `apka-pg-staging` + `apka-pg-staging-db`: deploys every merge to `main` after GitHub CI passes.
   - `apka-pg-prod` + `apka-pg-prod-db`: **never deploys by itself.**
2. `JWT_SECRET` and `DATABASE_URL` are filled in by Render. Nothing to paste. ID photos: fill the
   four `R2_…` values in each service's Environment tab (or leave them empty to keep photos in the
   database).
3. Check the change on staging. Then: Render → `apka-pg-prod` → **Manual Deploy → Deploy latest
   commit**. Migrations run when the server starts; a failing migration stops the start, and the
   old version keeps running.

Cost on Render: staging web Starter + PostgreSQL Basic-256MB; production web Standard + PostgreSQL
Basic-1GB (check Render's current prices).

## Backups

- **Every day, automatically:** the paid Render PostgreSQL plan keeps backups with
  point-in-time recovery (how many days back depends on your Render plan) (Render → `apka-pg-prod-db` → Recovery).
- **Your own copy (weekly is good):** in Render → `apka-pg-prod-db` → Networking, allow your
  computer's IP for a few minutes, copy the **External Database URL**, then on your computer:

  ```bash
  DATABASE_URL='<external url>' npm run backup
  ```

  It saves `backups/apka-pg-<date>.dump` and a `.json` fingerprint next to it. Keep both together,
  somewhere other than Render (Google Drive, a pen drive). Remove your IP afterwards.

- **Restore (and the drill):** create a NEW, empty database, then

  ```bash
  RESTORE_DATABASE_URL='<new empty database url>' npm run restore -- backups/apka-pg-<date>.dump
  ```

  It refuses any database that already has data, restores everything in one go, and checks every
  table row by row against the fingerprint. `npm test` runs this drill on every change.

## Go-live checklist

- [ ] Merge the pull request into `main`; CI is green.
- [ ] Railway (or Render) set up; the app opens and `/api/health` says `ok`.
- [ ] On staging: sign up, add a room, a tenant, a payment, make bills, settle a test move-out.
- [ ] Production deployed by hand; sign up the real owner account on production.
- [ ] (Optional) R2 values set for ID photos on production.
- [ ] First `npm run backup` of production taken and restored once into a scratch database.
