# Going live on Railway — step by step

Do these in order. Every step says where to click and what you should see. Nothing here needs a
password or key to be pasted into a chat: you type them only into Railway yourself.

## 0. Before you start

- [ ] All branches are merged into `main` (see "Merge order" at the end). GitHub shows a green
      tick on the latest `main` commit.

## 1. A fresh, clean database

The old staging database password and `JWT_SECRET` were shared in a chat once, so treat them as
known to others. Production starts on a new database with new secrets.

1. Railway → your project → **+ New → Database → PostgreSQL**. Name it `Postgres-prod`.
   Then Postgres-prod → **Settings → Deploy → Regions**: choose **the same region as the app**
   (the app runs in Southeast Asia, Singapore). The old production database is in US East
   (Virginia): every query crossed the Pacific, and a simple check took about 1.8 seconds instead
   of 0.03.
2. Keep the old database for now. Remove it only after production is working and you have checked
   there is nothing in it you need (it only holds test data).

## 2. The app service

1. App service → **Settings → Source**: branch `main`, **Wait for CI** on. (Today both
   `apka-pg-prod` and `apka-pg-staging` deploy from `claude/affectionate-einstein-5kndk3`, and
   staging has Wait for CI off. Switch both to `main`; turn Wait for CI on for both.)
2. App service → **Variables**. Set exactly these (use **Raw Editor** if easier):

   | Variable            | Value                                  | Notes                                                       |
   | ------------------- | -------------------------------------- | ----------------------------------------------------------- |
   | `DATABASE_URL`      | `${{Postgres-prod.DATABASE_URL}}`      | Railway fills in the address. Never paste it.               |
   | `JWT_SECRET`        | `${{secret(64)}}`                      | Railway makes a new random secret. Signs everyone out once. |
   | `NODE_ENV`          | `production`                           |                                                             |
   | `FOUNDER_MOBILE`    | your 10-digit mobile                   | Type it yourself.                                           |
   | `FOUNDER_PASSWORD`  | a long password only you know (10+)    | Type it yourself. Never in a chat.                          |
   | `ALERT_WEBHOOK_URL` | optional — Discord/Slack/Telegram hook | Problems ping your phone.                                   |
   | `R2_…` (four)       | optional — all four or none            | ID photos in Cloudflare R2.                                 |

   **Do not set `DATABASE_SSL`** with Railway's own database (it uses the private network).
   Delete any old `DATABASE_SSL`, `DATABASE_URL` or `JWT_SECRET` value that was typed by hand.

3. Click **Deploy**. Watch **Deployments → View logs**.

## 3. Check it started

- [ ] The log shows `listening` and the deploy turns green.
- [ ] Open `https://<your-domain>/api/health` → `{"ok":true,"db":"ok",…}`.

If the deploy fails, the log has one line starting `startup failed:` that says what and what to do:

| The line says                              | Do this                                                                            |
| ------------------------------------------ | ---------------------------------------------------------------------------------- |
| `Cannot reach the database`                | `DATABASE_URL` must be `${{Postgres-prod.DATABASE_URL}}`; is the database running? |
| `rejected the password`                    | Same: use the `${{…}}` reference, never a pasted address.                          |
| `does not use SSL. Set DATABASE_SSL=false` | Remove `DATABASE_SSL` (or set it to `false`).                                      |
| `needs SSL. Set DATABASE_SSL=true`         | Only for an outside database (Render, Neon…): set it to `true`.                    |
| `JWT_SECRET …`                             | Set `JWT_SECRET` to `${{secret(64)}}`.                                             |
| `FOUNDER_…`                                | Both `FOUNDER_MOBILE` and `FOUNDER_PASSWORD`, or neither.                          |
| `Migration … was changed after it ran`     | Send me the line; a file was edited. Nothing in the data changed.                  |
| `Migration … failed and was rolled back`   | Send me the line. The database is exactly as before.                               |

A failed start never changes data: each migration runs all-or-nothing, and the old version keeps
running until the new one is healthy.

## 4. Try it end to end (10 minutes)

- [ ] Sign up the real owner account. Set up the PG (welcome screens, services).
- [ ] Add a room, a test tenant, a payment; make this month's bills; check the totals.
- [ ] Settle the test tenant's move-out; check the refund/dues figure.
- [ ] Open `/founder` and sign in with your founder mobile and password.

## 5. Backups — before the first real tenant

1. **Automatic:** Postgres-prod service → **Backups** → turn on a **daily** schedule (if your
   Railway plan shows it). Railway keeps the copies.
2. **Your own copy (weekly):** Postgres-prod → **Variables** → copy `DATABASE_PUBLIC_URL` straight
   into your computer's terminal (never into a chat):

   ```bash
   DATABASE_URL='<DATABASE_PUBLIC_URL>' npm run backup
   ```

   Keep the `.dump` and `.json` files together, outside Railway (Google Drive, pen drive).

3. **Restore drill (once now, then every 3 months):** make a scratch database
   (**+ New → Database → PostgreSQL**, name it `restore-drill`), copy its `DATABASE_PUBLIC_URL`:

   ```bash
   RESTORE_DATABASE_URL='<restore-drill public url>' npm run restore -- backups/<the file>.dump
   ```

   It must end with every table matching. Then remove `restore-drill`.

## 6. After go-live

- Every merge to `main` deploys by itself once CI is green.
- Problems show in `/founder` and on your phone (if `ALERT_WEBHOOK_URL` is set).
- Weekly: your own backup. Monthly: glance at Railway → **Usage**.

## Merge order

One pull request, `claude/production-ready` → `main`, holds everything (services 5.2a, the
startup messages and this guide). Merge it once its checks are green; Railway deploys `main`.

## Tenant app (after this is merged)

1. In Railway, **New service → GitHub repo → amitairan13-ai/apka-pg-tenant** (branch `main`).
2. On it, set `API_URL` to the Apka PG app's address (e.g. `https://apka-pg-prod-production.up.railway.app`).
3. Generate a domain for it (Settings → Networking).
4. On the **apka-pg-prod** service, set `TENANT_APP_URL` to that new domain (with `https://`).
5. Open a tenant's page → **Send app link** → open it on your phone to check.
