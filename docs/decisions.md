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
