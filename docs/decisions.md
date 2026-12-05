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
