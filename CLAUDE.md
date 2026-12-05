# DormBook PG & Hostel — project brief for Claude Code

A new, standalone product by DormBook (A&P Infotech Solutions Pvt Ltd) for **PG and hostel owners in India** who rent beds **monthly**. It is a separate system: its own repo, its own database, its own Railway service. It does **not** share code, database or deployment with the running DormBook (short-stay dormitory) app.

Owner: Amit, solo founder. Reference design: `docs/prototype.html` (open it in a browser — every screen and flow below is clickable there with sample data). Feature research: `docs/feature-checklist` link in the Sources section at the end.

---

## 0. Hard rules (read first, follow always)

1. **Never touch the existing DormBook repos or services** (`Prateek004/testing-dormbook`, `Prateek004/Dormbook-tested`, `Prateek004/updating-dormbook`, `prateek-mukund-commits/dormbook`, the Railway service `dormbook-production-india`). This project lives only in its own new repo.
2. **Work on a feature branch. Never push to `main`.** Amit reviews and merges himself.
3. **Plan before code.** For each milestone, show the plan (files, tables, screens) and wait for Amit's OK before writing it.
4. **Money and tenant data are sacred.** Nothing is ever silently deleted or overwritten. Every change is tested on a copy of realistic data before it is proposed.
5. **No secrets in the repo.** Keys go in Railway environment variables. Never print or commit `.env`.
6. **Bug-free and hard to break is the bar.** Every money rule in section 5 has an automated test. A feature without tests is not done.
7. Explain things to Amit in plain language; he is not a full-time developer.

---

## 1. What a PG is (and is not)

- **No bunker beds, no dormitory layout.** Structure is: **PG (property) → floors → rooms → beds**.
- Each **room** has: room number, floor, **number of beds (1–15 sharing)**, **AC or non-AC**, **balcony yes/no**, **attached or common bathroom**, rent per bed, electricity mode (sub-meter / fixed per bed / included).
- Beds are numbered inside the room: `101-1`, `101-2`, `101-3`.
- **No daily or nightly stays.** Billing is always **monthly**.
- Each tenant has an **agreement type**:
  - **Monthly** — rolling month to month, ended by the notice period.
  - **Yearly** — fixed term (default 11 months, configurable), with start date, end date, lock-in months, and a renewal flow.
- One owner can have **multiple PGs** (multi-property).

---

## 2. Suggested stack (confirm with Amit at milestone 0)

> **Decided 2026-12-05** (see `docs/decisions.md`): PostgreSQL 16, Render (not Railway), Preact + Vite, Node 22 + Express 5. Product name: **Apka PG**.

- **Backend:** Node.js + Express (same as DormBook, so Amit knows it).
- **Database:** **PostgreSQL** recommended for a new money system (transactions, concurrent users, row-level locking). SQLite (better-sqlite3) only if Amit wants identical tooling to DormBook. Decide at milestone 0.
- **Frontend:** Vanilla JS SPA (as DormBook) or a small framework — ask. Must work well on a phone; caretakers use phones.
- **Auth:** JWT, roles per user (section 4).
- **Hosting:** Railway, new service, new database. Files (ID photos) on Cloudflare R2 if available.
- **Tests:** Node test runner or Jest for unit tests; Playwright for end-to-end flows.

---

## 3. Data model (starting point)

All money is stored as **integer paise**. Never floats. Dates as `DATE` (local India date), timestamps as `TIMESTAMPTZ`.

| Table | Key fields |
| --- | --- |
| `owners` | id, name, mobile, email, password_hash |
| `users` | id, owner_id, name, mobile, role (`owner` / `manager` / `caretaker`), active |
| `properties` | id, owner_id, name, address, phone, gstin, upi_id, billing_cycle (`calendar` / `anniversary`, locked after first invoice), due_day (1–28), grace_days, late_fee, unit_rate, gst_pct, default_notice_days, yearly_agreement_months, food_veg, food_nonveg, laundry, parking |
| `floors` | id, property_id, name, sort_order |
| `rooms` | id, property_id, floor_id, room_no (unique per property), ac, balcony, attached_bath, rent_per_bed, elec_mode (`meter` / `fixed` / `none`), elec_fixed_per_bed |
| `beds` | id, room_id, label, archived (beds with history are archived, never deleted) |
| `tenants` | id, property_id, name, mobile, occupation, org, permanent_address, guardian_name, guardian_mobile, emergency_contact, id_type, id_number, id_photo_key, kyc_status, police_status, move_in, move_out, status (`active` / `left` / `cancelled`), notice_date, expected_out, notice_days, lock_in_months, agreement_type (`monthly` / `yearly`), agreement_start, agreement_end, agreement_signed, food_plan, laundry, parking, monthly_discount, deposit_agreed |
| `bed_stays` | id, tenant_id, bed_id, from_date, to_date (null = current). Bed shifts close one row and open another |
| `rent_history` | id, tenant_id, from_month (YYYY-MM), rent. Revisions apply only to months not yet invoiced |
| `meter_readings` | id, room_id, month, opening, closing, billed (locks the row) |
| `invoices` | id, property_id, tenant_id, invoice_no, month, period_start, period_end, due_date, total, gst_pct, created_at. **Unique (tenant_id, month)** |
| `invoice_lines` | id, invoice_id, kind (`rent` / `food` / `laundry` / `parking` / `elec` / `disc` / `gst`), label, full_month_amount, amount |
| `ledger` | id, property_id, tenant_id, bucket (`dues` / `deposit`), kind (`invoice` / `payment` / `latefee` / `charge` / `credit` / `depin` / `depadj` / `deprefund` / `refund` / `reversal`), amount (signed paise: + charge, − payment), entry_date, note, mode, reference, receipt_no, invoice_id, reverses_id, reversed, idempotency_key, created_by, created_at |
| `settlements` | id, tenant_id, move_out, items (json), balance_before, final_dues, deposit_held, adjusted, refund, still_owed, refund_mode, created_by, created_at |
| `complaints` | id, property_id, room_id, tenant_id, category, description, assignee, status (`open` / `in_progress` / `resolved`), dates |
| `visitors` | id, property_id, tenant_id, name, mobile, in_at, out_at |
| `notices` | id, property_id, text, posted_at |
| `expenses` | id, property_id, date, category, amount, note, voided, void_reason |
| `staff` | id, property_id, name, role, mobile, app_access |
| `audit_log` | id, property_id, user_id, role, action, detail, created_at |

---

## 4. Roles

| Role | Can do | Cannot do |
| --- | --- | --- |
| Owner | Everything | — |
| Manager | Everything except setup | PG settings, rooms, staff, import, reset |
| Caretaker | Overview, beds, tenants, collect payments, reminders, desk, notice | Billing generation, late fees, reversals, settlement, rent revision, discounts, expenses, reports |

Enforce on the **server**, not only by hiding buttons.

---

## 5. Money rules (each one needs automated tests)

1. **One ledger is the source of truth.** Balances are always computed from ledger rows, never typed in or stored as a number.
2. **No edits, no deletes on money.** A wrong payment or late fee is undone with a `reversal` row (with a reason). Both stay visible on the statement.
3. **Invoices are frozen once issued.** Rent revisions, bed shifts and rate changes apply only to months not yet invoiced.
4. **Integer paise only.** Pro-rata amounts round to whole rupees.
5. **Invoice generation is idempotent.** Unique `(tenant_id, month)`. Running it twice creates nothing new and says so.
6. **Generation is all-or-nothing in one DB transaction.** If any meter room is missing its reading, nothing is created and the owner is told which rooms.
7. **Meter reading locks once billed.** Electricity split: room units × rate, shared by **bed-days** across everyone who stayed in that room that calendar month (including bed shifts). Rounding remainder goes to the tenant with most days, so the shares add up exactly to the bill.
8. **Pro-rata:** `amount = full_month × days_stayed ÷ days_in_period`, for rent, food, laundry, parking and discount.
9. **Payments are idempotent.** Client sends an idempotency key; the server rejects a repeat. A duplicate UTR/reference is rejected.
10. **Payment allocation** is oldest-due-first (FIFO) to show each invoice as Paid / Partly paid / Unpaid / Overdue.
11. **Late fee** once per invoice, only after due date + grace days, only while unpaid. Waivable by reversal.
12. **Deposit is a separate ledger bucket** (`deposit`): collected, adjusted against dues, refunded, or kept as a cancellation charge.
13. **Settlement (move-out)** in one transaction:
    - credit for unused days on invoices that run past the move-out date,
    - pro-rata charge for any period not yet invoiced,
    - short-notice charge = rent × short days ÷ 30 (waivable),
    - final electricity and damages (with a note),
    - final dues = balance + all of the above,
    - deposit used against dues; refund = deposit − used (+ any advance); if dues exceed the deposit, the rest stays owed,
    - checklist must be ticked (room inspected, keys returned, belongings removed),
    - bed freed, settlement statement saved.
14. **Lock-in warning** if a yearly-agreement tenant leaves before lock-in ends.
15. **Tenant data isolation:** every query is scoped to the owner's property. A user can never read another owner's data.
16. **Every action is written to `audit_log`** (who, when, what).
17. **Daily database backup**, with a tested restore.

### Date edge cases to test
Move-in on the 31st, February, leap year, move-in and move-out in the same month, bed shift mid-month, anniversary cycle with move-in on the 29th–31st, settlement on the move-in day.

---

## 6. Features (from the competitor checklist)

### P0 — first release
- **Property setup:** multiple PGs, floors, rooms with AC / balcony / bath / sharing / rent / electricity mode, beds; Excel/CSV import of existing tenants (all-or-nothing, line-by-line error list).
- **Bed map:** every bed as a tile, coloured vacant / occupied / on notice / booked, with a dues marker; filters for AC, balcony, sharing, vacant only.
- **Tenant onboarding:** full profile, guardian and emergency contacts, ID type and number, ID photo upload, bed, move-in date (future date = booking), rent, deposit agreed and received, agreement type, lock-in, notice period, food plan, laundry, parking, discount.
- **Monthly billing:** meter readings screen, generate invoices, apply late fees, invoice view with company header.
- **Payments:** collect (cash / UPI / bank / card / cheque, reference), receipt with company header, WhatsApp share link, reversal with reason.
- **Deposits:** collect, register report.
- **Notice and move-out:** give notice with short-notice and lock-in warnings, withdraw notice, settlement with live preview, settlement statement.
- **Agreements:** monthly and yearly lists, end-date alerts (45 days), renew (yearly again or switch to monthly).
- **Bookings:** future move-ins, cancel with refund or cancellation charge.
- **Bed shift** and **rent revision**.
- **Dues and reminders:** list sorted by oldest due, WhatsApp reminder text with UPI ID, "mark reminded"; paperwork pending (KYC, police verification, agreement).
- **Desk:** complaints (assign, open → in progress → resolved), visitor log in/out, notice board.
- **Expenses:** by category, void with reason.
- **Reports:** invoiced vs collected (6 months), P&L, collection by mode, occupancy by room type, deposit register.
- **Staff and roles.**
- **Activity log.**

### P1 — next
Online rent collection (Razorpay / UPI payment links, webhook marks paid — webhooks must be idempotent), UPI AutoPay, tenant app or portal, Aadhaar e-KYC through a licensed provider, e-sign agreements, police verification form auto-fill, mess menu and attendance, student leave / late entry with parent alert, Tally / Zoho export.

### P2 — later
Parent view, QR check-in, vacancy listing page for leads, exit feedback, room inventory checklist, vendor role for complaints, Hindi and regional languages, AI features (photo ID auto-fill, WhatsApp dues follow-up, nightly owner summary — via an API model in one swappable layer).

---

## 7. Milestones (stop for Amit's OK after each)

0. Confirm stack and database. Create repo skeleton, lint, test runner, CI, Railway service on a **staging** environment.
1. Auth, owners, users, roles, multi-property.
2. Property setup: floors, rooms, beds, bed map.
3. Tenants: onboarding, bookings, bed shift, ID photo upload, import.
4. Ledger core + payments + receipts + reversals + deposits (with the full test suite for section 5).
5. Monthly billing: meter readings, invoice generation, late fees.
6. Notice, settlement, agreements and renewals.
7. Dues and reminders, desk, expenses, reports, activity log.
8. End-to-end Playwright tests of every flow in `docs/prototype.html`, phone-width checks, backup/restore drill, then production deploy.

---

## 8. Definition of done (every milestone)

- All unit and end-to-end tests pass; new money logic has tests for normal and edge cases.
- Works at 390 px phone width without sideways scrolling.
- No console errors; server never crashes on bad input (validate every field, return clear messages).
- Screenshots of new screens shown to Amit.
- On a feature branch, pushed, with a short summary of what changed and how to test it. Amit merges.

---

## Sources

- Feature checklist doc (competitor research: RentOk, PG Manager, TrackMyPG, RentOS, SpaceBasic, Fretbox, Homly): https://claude.ai/artifact/CgXEjAt2MDD9MoVxtJhqjF
- Clickable prototype (same as `docs/prototype.html`): https://claude.ai/artifact/K6DdckeoGhXb4wJb4p6pUE
