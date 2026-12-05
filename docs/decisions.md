# Decisions

Choices made with Amit. Newest at the bottom. Change one only by adding a new entry.

## 2026-12-05 — Milestone 0: stack

| Topic    | Decision                                       | Why                                                                              |
| -------- | ---------------------------------------------- | -------------------------------------------------------------------------------- |
| Codebase | Fresh build, no DormBook code                  | Brief §0: separate system. Clean data model (floors → rooms → beds) from day one |
| Database | PostgreSQL 16                                  | Real transactions and locking for money with many users at once                  |
| Hosting  | Render (Singapore), staging first              | Same host as DormBook today; Render connector works                              |
| Frontend | Preact + Vite                                  | Small (≈7 KB) and fast on phones, with components for a large app                |
| Backend  | Node 22 + Express 5, zod validation            | Familiar; Express 5 passes async errors to the error handler                     |
| Tests    | Node test runner + real PostgreSQL; Playwright | Tests run against the real database, not mocks                                   |

## Database rules (apply to every milestone)

- Money is `paise` (BIGINT domain, whole paise, refuses amounts beyond ₹1,000 crore). Never floats.
- Calendar dates are `DATE` and reach the app as `'YYYY-MM-DD'` text: no timezone shifting.
- Sessions run in `Asia/Kolkata`.
- Money-changing work runs in `withTransaction()` (SERIALIZABLE, automatic retry on conflicts).
- Ledger, audit log and issued invoices are append-only (`forbid_change()` trigger in the database).
- Migrations are never edited after they run; the server refuses to start if one was changed.

## 2026-12-05 — Milestone 1: sign-in

| Topic           | Decision                                                                               | Why                                                         |
| --------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Sessions        | Server-side sessions in an http-only cookie (not JWT)                                  | Can be ended at once: switch off staff, sign out everywhere |
| Passwords       | scrypt (built into Node), min 8 characters, common ones refused                        | No native add-on to break installs                          |
| Guessing        | 5 wrong passwords → that mobile waits 15 min; 30/IP; sign-ups limited per IP           | Counts stored in the database, survive restarts             |
| Forgot password | Staff: owner resets. Owner: via support until OTP (P1)                                 | OTP needs a paid SMS/WhatsApp provider                      |
| Isolation       | Every query scoped to the account; staff ↔ PG links enforced by composite foreign keys | Another owner's data is unreachable, even by a buggy query  |
| Roles           | One permission list (`apps/api/src/auth/permissions.js`), tested route × role          | Later milestones add their actions there                    |

## 2026-12-05 — Milestone 2: rooms & beds

| Topic              | Decision                                                                              | Why                                                                          |
| ------------------ | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Removing things    | Deleted only if nothing points at it; otherwise retired (hidden, kept)                | History (tenants, invoices) must never lose its bed or room                  |
| Bed numbers        | `bed_no` unique in its room for ever; label `101-2` built from room number            | Renaming a room renames its beds; a retired bed comes back as the same bed   |
| Shrinking a room   | Removes the highest-numbered empty beds; occupied beds never touched                  | `apps/api/src/beds.js` answers "who is in which bed" (filled in milestone 3) |
| Room rent          | Only the starting rent for new tenants                                                | Money rule 3: existing rent and invoices never change silently               |
| Two people editing | Each room has a version number; a stale save is refused with "reload"                 | No silent overwrite                                                          |
| Adding many rooms  | Up to 50 at once, all-or-nothing, clashes listed                                      | A half-added row of rooms is confusing                                       |
| Limits             | 50 floors and 500 rooms per PG; rent ≤ ₹5,00,000, fixed electricity ≤ ₹50,000 per bed | Catches typing mistakes (an extra zero)                                      |

## 2026-12-05 — Milestone 3: tenants

| Topic            | Decision                                                                                                                              | Why                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Double booking   | `bed_stays` exclusion constraints: one stay per bed per day, one bed per tenant per day                                               | The database refuses it even when two people save at once |
| Stay dates       | `to_date` is the day they leave that bed; a shift ends one stay and starts the next that day                                          | Bed-days for electricity add up exactly later             |
| Mistakes         | Tenants are cancelled with a reason; stays voided; nothing deleted                                                                    | Money and tenant data are sacred                          |
| ID photos        | Private Cloudflare R2 when its 4 settings are set, else in the database; served only to signed-in staff of that PG; every view logged | Cheap, private, works before R2 is set up                 |
| Photo safety     | Phone re-saves as JPEG ≤1600 px; server checks real bytes (JPEG/PNG/WebP, ≤5 MB) and strips JPEG metadata                             | No fake files, no GPS location kept                       |
| Aadhaar          | Only the last 4 digits stored (database check), shown as XXXX XXXX 1234                                                               | Aadhaar rules for businesses                              |
| Caretaker rent   | Uses the room’s rent, no discount; owner / manager change it                                                                          | Brief §4                                                  |
| Deposit received | Not in this milestone — it is money, so it goes through the ledger (Milestone 4)                                                      | Money rule 1                                              |
| Import           | File read on the device; server checks every row with the same rules as "add tenant"; preview, then all-or-nothing                    | Owners see every problem at once                          |
| "Today"          | India’s date (UTC+5:30), not the server’s                                                                                             | Bookings and move-ins flip at Indian midnight             |

## 2026-12-05 — Milestone 4: money core

| Topic             | Decision                                                                                                                         | Why                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Balances          | Never stored; always the sum of `ledger` rows (dues bucket, deposit bucket)                                                      | Money rule 1                                                                         |
| No edits          | `ledger` refuses UPDATE / DELETE / TRUNCATE; a mistake gets a `reversal` row (unique `reverses_id` = reversed once)              | Money rule 2. Brief's `reversed` column is computed instead, since rows can't change |
| Signs and amounts | Database checks the sign per kind, never ₹0, at most ₹10,00,000 per entry, mode + UTR for UPI / bank / cheque                    | Money rule 4; catches an extra zero                                                  |
| Deposit           | Separate bucket; collected up to the agreed amount; a commit-time database check keeps it ≥ 0                                    | Money rule 12                                                                        |
| Saved together    | Entries made together (e.g. deposit kept as a cancellation charge: charge + 2 adjustments) share a `group_id`, reversed together | A half-undone cancellation would leave wrong balances                                |
| Double payments   | Each Save carries a key; the same key returns the first result. A UTR / cheque number used once per PG unless reversed           | Money rule 9                                                                         |
| Concurrency       | Money writes lock the tenant row, the receipt counter and the reference; READ COMMITTED so people wait instead of failing        | 50 simultaneous payments: numbers 1–50, no gaps (tested)                             |
| Receipt numbers   | `CODE/FY/0001`, restarting each 1 April; code = PG initials, changeable in PG settings                                           | Accountants and GST; FY from the payment date                                        |
| WhatsApp link     | 256-bit random code per receipt, opens only that receipt (no phone, ID or reversal reason), can be switched off                  | Shareable without sign-in, not guessable                                             |
| Back-dating       | No future dates; caretakers today or yesterday; owner and manager 60 days; opening balances any past date                        | Harder to hide money quietly                                                         |
| Roles             | Caretaker: collect and share. Owner / manager: also charges, credits, refunds, opening balances, reversals, deposit refund/keep  | Brief §4                                                                             |
| Cancelling        | A booking with dues or an advance must be settled first; a held deposit is refunded, kept, or split                              | No money left behind on a cancelled tenant                                           |
| Not yet           | Invoices, pro-rata, electricity, FIFO allocation, late fees, rent revision → Milestone 5; settlement → Milestone 6               | They need invoices                                                                   |
