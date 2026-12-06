# DormBook PG & Hostel — project brief for Claude Code

A new, standalone product by DormBook (A&P Infotech Solutions Pvt Ltd) for **PG and hostel owners in India** who rent beds **monthly**. It is a separate system: its own repo, its own database, its own Railway service. It does **not** share code, database or deployment with the running DormBook (short-stay dormitory) app.

Owner: Amit, solo founder. Reference design: `docs/prototype.html` (open it in a browser — every screen and flow below is clickable there with sample data). Feature research: `docs/feature-checklist` link in the Sources section at the end.

**This file was last updated on 6 Dec 2026.** Sections 0–8 are the original brief from 5 Dec, with the changes of 6 Dec built in. Parts 1–4 at the end hold the full detail of the 6 Dec additions. Where a Part and an earlier section disagree, **the Part wins**. A later Part wins over an earlier one.

**What changed on 6 Dec (summary):**
1. **Team access and multiple PGs** (Part 1): owner gives access to admins, managers, caretakers per PG; "All PGs" combined dashboard plus per-PG view on the phone. Replaces section 4 "Roles".
2. **Tenant app, laundry, Aadhaar verification, food & meals** (Part 2): tenant web app is now **first release**, with "raise a request or complaint" with camera photos; food menu, meal options, advance meal requests and extras on demand; laundry is a full service (**new — not in the 5 Dec prototype**); optional paid Aadhaar verification of tenants (owner Aadhaar verification **skipped for now**); desktop app noted for **later only**.
3. **Full Settings** (Part 3): every setting viewable and editable; notification settings (a new complaint alerts the team instantly). Replaces the prototype's single "Setup" tab.
4. **Complaint form** (Part 4): in-app and QR-code form, thread, statuses, escalation, reports.
5. **Feature checklist** (Part 5): at registration the owner ticks which features the PG uses (food, laundry, tenant app, etc.); anything not ticked is hidden in the owner app and tenant app, and can be turned on later.

**Open decisions for Amit:**
- KYC provider for Aadhaar via DigiLocker (Cashfree, Digio, Setu, HyperVerge) — before milestone 3 (tenant checks).
- Lawyer check on storing Aadhaar-derived tenant data and the retention period — before go-live.
- Desktop `.exe` (Electron) — later, only when Amit says.

---

## 0. Hard rules (read first, follow always)

1. **Never touch the existing DormBook repos or services** (`Prateek004/testing-dormbook`, `Prateek004/Dormbook-tested`, `Prateek004/updating-dormbook`, `prateek-mukund-commits/dormbook`, the Railway service `dormbook-production-india`). This project lives only in its own new repo.
2. **Work on a feature branch. Never push to `main`.** Amit reviews and merges himself.
3. **Plan before code.** For each milestone, show the plan (files, tables, screens) and wait for Amit's OK before writing it. Screens that are not in `docs/prototype.html` (everything new in Parts 1–4) need mockups or screenshots shown to Amit first.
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
- One owner can have **multiple PGs** (multi-property), with a combined "All PGs" view and a per-PG view (Part 1).

---

## 2. Stack (database decided; confirm the rest at milestone 0)

- **Backend:** Node.js + Express (same as DormBook, so Amit knows it).
- **Database:** **PostgreSQL — decided by Amit (6 Dec).** Use transactions for every money operation, row-level locking where two people could act on the same tenant or counter, and migrations checked into the repo. Do not use SQLite.
- **Frontend:** Vanilla JS SPA (as DormBook) or a small framework — ask. Must work well on a phone; caretakers use phones. Installable as a web app (PWA) on phones.
- **Auth:** JWT; staff permissions per user per PG (Part 1); tenants log in with mobile OTP (Part 2).
- **Hosting:** Railway, new service, new database. Files (ID photos, complaint photos) on Cloudflare R2 if available.
- **KYC:** Aadhaar via DigiLocker through a licensed provider, behind one swappable `kyc` service layer (Part 2 G).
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

**Changes from 6 Dec** (full detail in the Parts):
- `users`: remove the single `role` column; add `is_primary_owner`, `token_version`, `last_login_at`. New `property_access` and `invites` tables. `properties`: add `code`, `archived_at`, per-PG invoice/receipt counters. `owners`: add `subscription_status` — Part 1 C, Part 2 G5.
- Tenant app: `tenant_sessions`, `otp_requests`, `complaint_messages`, `tenant_requests`, `notifications`, `push_subscriptions`, `notification_prefs` — Part 2 D.
- Laundry: `laundry_orders` and laundry settings — Part 2 B2.
- Verification: `kyc_checks`; `tenants.id_number` must **never** hold a full Aadhaar number — Part 2 G5.
- Settings: `settings`, `settings_history`, `categories`, `message_templates`, `notification_rules`, `notification_deliveries`, `user_sessions` — Part 3 §5.
- Complaints: extended `complaints`, plus `complaint_followers`, `complaint_events` — Part 4.6 (and Part 2 D).

---

## 4. Roles

**Replaced by Part 1 (Team access and multiple PGs).** In short: primary owner, admin (co-owner), manager, caretaker and custom roles; access is given **per PG**; each role is a preset of permission switches the owner can change; enforced on the **server**, default deny. The old Manager and Caretaker limits below are now the default presets:

| Role | Can do | Cannot do |
| --- | --- | --- |
| Owner | Everything | — |
| Manager | Everything except setup | PG settings, rooms, staff, import, reset |
| Caretaker | Overview, beds, tenants, collect payments, reminders, desk, notice | Billing generation, late fees, reversals, settlement, rent revision, discounts, expenses, reports |

Tenants have their own separate login and can only see their own data (Part 2 A).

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
15. **Data isolation:** every query is scoped to the PGs the current user can access (Part 1). A user can never read another owner's data, or a PG they have no access to. A tenant can only read their own data (Part 2).
16. **Every action is written to `audit_log`** (who, when, what).
17. **Daily database backup**, with a tested restore.
18. **Laundry orders, paid meal requests and food extras** are billed exactly once (only when delivered/served), on the next invoice, and locked after invoicing (Part 2 B, H).
19. **Tenants can never change money.** No tenant route writes to `ledger`, `invoices` or `settlements` (Part 2 A4).
20. **Invoice, receipt and complaint numbers are per PG** with a PG prefix and never repeat (Part 1 B5, Part 4).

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
- **Added 6 Dec:** team access per PG and "All PGs" dashboard (Part 1); **tenant app** (moved up from P1) with instant alerts to the PG team (Part 2 A); **laundry service** (Part 2 B); optional **Aadhaar verification of tenants** via DigiLocker (Part 2 G); **full Settings** with notification settings (Part 3); **complaint form** with QR poster, thread and escalation (Part 4); **food & meals** with menu, meal options, advance requests and extras on demand (Part 2 H); **feature checklist** so each PG only sees what it uses (Part 5).

### P1 — next
Online rent collection (Razorpay / UPI payment links, webhook marks paid — webhooks must be idempotent), UPI AutoPay, e-sign agreements, police verification form auto-fill, mess attendance (who is eating which meal), student leave / late entry with parent alert, Tally / Zoho export, WhatsApp provider for notifications.

### P2 — later
Parent view, QR check-in, vacancy listing page for leads, exit feedback, room inventory checklist, Hindi and regional languages, AI features (photo ID auto-fill, WhatsApp dues follow-up, nightly owner summary — via an API model in one swappable layer), **desktop app** (Part 2 C — parked until Amit says).

---

## 7. Milestones (stop for Amit's OK after each)

This list includes all 6 Dec changes. The milestone notes inside Parts 1–4 are folded in here.

0. Confirm the rest of the stack (database is PostgreSQL, decided). Create repo skeleton, lint, test runner, CI, Railway service on a **staging** environment.
1. Auth, accounts, users; **feature checklist at registration and Settings → Features** (Part 5); **invites, per-PG access and permissions, PG switcher, add/copy/archive PG** (Part 1); **owner mobile OTP at sign-up** (Part 2 G2); **Account settings and My settings** (Part 3 §1, §4). Tests Part 1 D1–D4, D7. *Mockups first:* Team & access, Add/Edit person, PG switcher, Account vs PG settings, Settings home.
2. Property setup: floors, rooms, beds, bed map; per-PG numbering prefixes; **PG details and floors/rooms/beds settings with edit and archive** (Part 3 §2).
3. Tenants: onboarding, bookings, bed shift, ID photo upload, import; **tenant Aadhaar verification on the spot and by link, manual fallback, KYC statuses** (Part 2 G3).
4. Ledger core + payments + receipts + reversals + deposits (with the full test suite for section 5); **rent & billing, deposit & move-out, payments, receipts & invoices settings** (Part 3 §2).
5. Monthly billing: meter readings, invoice generation, late fees; **laundry settings, laundry orders and laundry lines on invoices** (Part 2 B); **electricity, food, laundry, other charges settings**.
6. Notice, settlement, agreements and renewals.
7. Dues and reminders, desk, expenses, reports, activity log; **All-PGs dashboard, cross-PG alerts and search, combined reports with PG filter** (Part 1 B); **notifications (in-app + web push), escalation, delivery log, all notification settings** (Part 2 A3, Part 3 §3); **complaint form, QR poster, complaint thread and complaint reports** (Part 4); complaints & desk, reminders and templates, expense categories, house rules, tenant onboarding settings; **food menu, meal options, advance requests and extras for staff** (Part 2 H). Tests Part 1 D5, D6, D8–D10. *Mockups first:* All-PGs dashboard, Notification settings table, complaint form and detail, Desk list.
7b. **Tenant app:** OTP login, home, bills/receipts, issues with photos and thread, notices, laundry requests, move-out and profile requests, tenant completes verification in the app, **food screens (menu, choose option, request meal, order extras)**, tenant app settings and tenant notification preferences (Part 2 A, G7; Part 3; Part 4). Tests Part 2 E1–E9.
8. End-to-end Playwright tests of every flow in `docs/prototype.html` and every new flow in Parts 1–4, phone-width checks, **PWA install on phone and offline "as of" dashboard checked on a real phone**, backup/restore drill, Aadhaar retention job and lawyer-reviewed consent texts, then production deploy.

**Parked:** desktop app (Part 2 C) and test Part 2 E10. Not part of milestones 0–8. Start only when Amit says so.

---

## 8. Definition of done (every milestone)

- All unit and end-to-end tests pass; new money logic has tests for normal and edge cases.
- Works at 390 px phone width without sideways scrolling.
- No console errors; server never crashes on bad input (validate every field, return clear messages).
- Every permission is checked on the server; a user without access gets 404 for other PGs' data.
- Screenshots of new screens shown to Amit.
- On a feature branch, pushed, with a short summary of what changed and how to test it. Amit merges.

---

## Sources

- Feature checklist doc (competitor research: RentOk, PG Manager, TrackMyPG, RentOS, SpaceBasic, Fretbox, Homly): https://claude.ai/artifact/CgXEjAt2MDD9MoVxtJhqjF
- Clickable prototype (same as `docs/prototype.html`): https://claude.ai/artifact/K6DdckeoGhXb4wJb4p6pUE
- Aadhaar authentication by private entities (Aadhaar Good Governance Amendment Rules, 2025): https://uidai.gov.in/images/Press_Release-Aadhaar_Authentication_Good_Governace.pdf
- DigiLocker-based Aadhaar verification (example provider): https://www.cashfree.com/docs/secure-id/digilocker/digilocker

---

# Detail of the 6 Dec additions

## Part 1 — Team access and multiple PGs

This part **replaces section 4 "Roles"** and extends sections 3, 6 and 7.

Two additions from Amit:

1. **Team access.** The owner must be able to give app access to other people (an admin/co-owner, managers, caretakers) and decide exactly what each person can see and do.
2. **Multiple PGs.** One owner can run several PGs (5, 6 or more). On the phone the owner must be able to see **all PGs together in one dashboard**, and also open **each PG separately**.

Do not change the reference prototype. These screens are new: show Amit mockups or screenshots before building them (hard rule 3, section 0).

---

### A. Team access (Settings → Team & access)

#### A1. Who can be in the app

| Role | Meant for | Default access |
| --- | --- | --- |
| **Primary owner** | Amit's customer, the account holder. Exactly one per account. | Everything in every PG, including subscription, adding/archiving PGs and team access. |
| **Admin (co-owner)** | Partner, family member, trusted person | Everything in the PGs assigned to them, including PG settings, rooms and staff. **Cannot**: change subscription, archive a PG, remove or change the primary owner, or make anyone else an admin. |
| **Manager** | Runs a PG day to day | Same as "Manager" in section 4. |
| **Caretaker** | On-site staff | Same as "Caretaker" in section 4. |
| **Custom** | Anything in between (e.g. an accountant who only sees reports) | Owner ticks permissions one by one. |

Staff who never log in (cook, cleaner) stay in the `staff` table with no app access.

#### A2. Access is per PG

- A person can be given access to **one, some, or all** PGs.
- The role is **per PG**: the same person can be Manager at PG A and Caretaker at PG B.
- Option "**All PGs, including ones added later**" for admins, so the owner doesn't have to re-grant every time a PG is added.

#### A3. Permissions (role = a preset; owner can tick/untick)

Each role is just a preset of these switches. When the owner edits a person, they see the preset and can change individual switches (the role then shows as "Custom").

| Group | Permissions |
| --- | --- |
| View | dashboard, bed map, tenants, **tenant ID photos/KYC**, **money totals & reports**, activity log |
| Tenants | add/edit tenant, bookings, bed shift, give/withdraw notice |
| Money | collect payment, reverse payment, generate invoices, meter readings, late fees, discounts, rent revision, deposits, move-out settlement, expenses |
| Desk | complaints, visitors, notices, send reminders, food menu, kitchen orders |
| Setup | PG settings, rooms & beds, import, staff list |
| Team | manage team & access (admin and primary owner only) |
| Data | export / download reports |

#### A4. Invite and login flow

1. Owner taps **Add person** → name, mobile, role, which PGs → **Send invite**.
2. Invite goes by WhatsApp/SMS link, valid 48 hours, single use.
3. Person opens link, sets password (or OTP login), lands in the app seeing only their PGs.
4. Owner can **resend**, **cancel invite**, **change access**, **deactivate**.

#### A5. Safety rules (each needs an automated test)

1. **Enforced on the server, default deny.** Every API call checks: is this user active, do they have access to this `property_id`, do they have this permission. Hidden buttons are only cosmetic.
2. **Changes apply immediately.** Permissions are read from the database on each request (cache at most per request). The login token carries only user id + `token_version`. Deactivating a user or removing access bumps `token_version`, so their phone is logged out on the next request.
3. **Other PGs are invisible.** A user asking for a PG, tenant, invoice or file they have no access to gets **404 Not Found** (not 403), so they can't even learn it exists.
4. **People are never deleted**, only deactivated, so the audit log and receipts keep the right name.
5. **No lock-out:** the primary owner can't be deactivated or downgraded. Ownership transfer needs OTP confirmation from both the current and new owner.
6. **No privilege escalation:** nobody can grant a permission they don't have themselves. Only the primary owner can create admins.
7. **Every access change is in `audit_log`** (who changed whose access, from what to what).
8. **Login protection:** rate-limit login and OTP attempts; lock for 15 minutes after 5 wrong tries.

---

### B. Multiple PGs

#### B1. PG switcher (top of every screen)

- A switcher showing **"All PGs"** plus each PG the user can access. The app remembers the last choice on that phone.
- If a user has access to only one PG, the switcher is hidden and they go straight into that PG.

#### B2. "All PGs" dashboard (phone-first)

For the PGs the user can access (owner sees all; a manager with 2 PGs sees those 2 combined):

**Totals card (top):** total beds, occupied, vacant, on notice, occupancy %, this month invoiced, collected, dues outstanding, overdue tenants, deposits held, expenses this month, net (collected − expenses).
Money figures show only if the user has the "money totals & reports" permission.

**One card per PG (below):** name, occupancy % with occupied/total beds, collected vs invoiced this month, dues, vacant beds, alerts count. Sort by: dues (default), occupancy, name. **Tap a card → opens that PG.**

**Alerts across all PGs:** overdue rent, agreements ending in 45 days, KYC/police pending, open complaints, rooms missing this month's meter reading, upcoming move-ins/move-outs. Each alert shows which PG and opens it there.

**Search across PGs:** find a tenant by name or mobile in all PGs at once; result opens inside that tenant's PG.

#### B3. Single PG view

Exactly the screens in sections 0–8 and the prototype, scoped to the selected PG.

#### B4. Rules for "All PGs" mode

1. **All PGs is read-only.** Any action that writes (collect payment, add tenant, generate invoices, settle) requires one PG to be selected first. If started from All PGs, the app asks "Which PG?" or uses the tenant's PG. No write can ever land in the wrong PG.
2. **Combined numbers must equal the sum of the per-PG numbers**, to the paisa. Automated test.
3. **Reports** get a PG filter: one PG, several, or all. Combined reports also show a per-PG breakdown. Exports include a PG column.

#### B5. Settings split

- **Account settings** (primary owner, some for admin): business/company name and logo, owner profile, team & access, subscription, list of PGs (add, rename, archive).
- **PG settings** (per PG, as in the `properties` table, section 3): address, phone, GSTIN, UPI ID, billing cycle, due day, grace days, late fee, unit rate, GST %, notice days, food/laundry/parking rates, receipt header.
- **Add new PG → "Copy settings from"** another PG (copies settings only, never tenants or money).
- **Invoice and receipt numbers are per PG** with a short PG prefix (e.g. `SH-INV-0042`), so numbers never clash between PGs.
- **Archive, never delete** a PG. An archived PG is read-only, its history stays, and it drops out of the switcher and totals (with a "show archived" option in reports). A PG can't be archived while it has active tenants or unpaid dues.

#### B6. Phone app

- v1 ships as an **installable web app (PWA)**: "Add to Home screen", own icon, opens full-screen like an app. Native Android app is a later decision.
- The All-PGs dashboard must load in **under 2 seconds on a 4G phone** for 10 PGs × 100 beds. Use one aggregated query grouped by `property_id`, not one request per PG. Test with seeded data of that size.
- If the phone is offline, show the last loaded dashboard with a clear "as of 10:42 am, offline" label. **All writes need a connection** (money safety); show a clear message, never a silent failure.

---

### C. Data model changes (extends section 3)

| Table | Change |
| --- | --- |
| `owners` | Treat as the **account**. Add `subscription_status`. |
| `users` | id, owner_id (account), name, mobile (unique), password_hash, **is_primary_owner**, **active**, **token_version**, last_login_at. Remove the single `role` column. |
| `property_access` (new) | id, user_id, property_id (**null = all PGs incl. future**, admins only), role (`admin` / `manager` / `caretaker` / `custom`), permissions (json, the switches in A3), granted_by, granted_at. Unique (user_id, property_id). |
| `invites` (new) | id, owner_id, mobile, name, access (json), token_hash, expires_at, used_at, cancelled_at, created_by |
| `properties` | Add **code** (short prefix for numbers), **archived_at**, invoice/receipt counters per property. |
| `staff` | `app_access` is no longer used for permissions; link to `users.id` if the staff member logs in. |
| `audit_log` | Add access-change actions; keep property_id null for account-level actions. |

Every existing table already has `property_id`; every query must filter by the properties the current user can access (money rule 15, now per user, not just per owner).

---

### D. Tests to add (must all pass before merge)

1. **Access sweep:** for every API route, a user with access only to PG A gets 404 for PG B's ids. Fails the build if any route leaks.
2. Each A3 permission: allowed with it, refused without it (server side).
3. Deactivated user and removed access: next request is rejected.
4. Cannot grant a permission you don't have; cannot create an admin unless primary owner; cannot deactivate the primary owner.
5. All-PGs totals equal the sum of per-PG totals, with random seeded data.
6. Manager with 2 of 5 PGs sees only those 2 in All PGs, search and reports.
7. No write endpoint accepts a request without a single, accessible `property_id`.
8. Invoice/receipt numbers never collide across PGs, including two payments at the same moment in two PGs.
9. Archived PG: read-only, excluded from totals, blocked while dues or active tenants exist.
10. Dashboard performance test at 10 PGs × 100 beds.

---

### E. Milestone changes (updates section 7)

- **Milestone 1** now = auth, accounts, users, **invites, per-PG access and permissions, PG switcher, add/copy/archive PG**, plus tests D1–D4 and D7.
- **Milestone 2** adds per-PG numbering prefixes.
- **Milestone 7** adds the **All-PGs dashboard, cross-PG alerts and search, combined reports with PG filter**, plus tests D5, D6, D8, D9, D10.
- **Milestone 8** adds PWA install and offline "as of" dashboard, checked on a real phone.

Show Amit mockups of these screens before milestone 1 and milestone 7 code: Team & access list, Add/Edit person (with permission switches), PG switcher, All-PGs dashboard, Account vs PG settings.


---

## Part 2 — Tenant app, laundry, Aadhaar verification, desktop app (later)

Contents: A. Tenant app · B. Laundry · C. Desktop (parked) · D. Data model · E. Tests · F. Milestones · **G. Tenant verification (Aadhaar); owner verification skipped for now**


Three additions from Amit:

1. **Tenant web app.** Tenants get their own app to see their bills and notices and to raise issues. Every issue **automatically notifies** the owner and the staff who handle that PG.
2. **Laundry service.** Laundry must be a proper option, not only a fixed monthly add-on.
3. **Desktop app — later.** Noted for the future only; not in the current build (see section C).

**Laundry is new.** The code and prototype made on 5 Dec 2026 do not have it. Section B must be built; do not assume it already exists.

These are new screens: show Amit mockups before building them (hard rule 3, section 0).

---

### A. Tenant web app

The tenant app was P1 in section 6. **It is now part of the first release.**

#### A1. Login

- Tenant logs in with **mobile number + OTP**. No password to forget.
- Only mobiles of **active or booked tenants** can log in. The owner never has to create accounts by hand: adding a tenant makes them eligible.
- Optional: owner taps **Send app link** on the tenant's profile (WhatsApp link to the tenant app).
- Installable on the phone (PWA, "Add to Home screen"), same as the owner app.

#### A2. What the tenant sees and can do

| Screen | Tenant can |
| --- | --- |
| **Home** | See PG name, room and bed, current dues, next due date, latest notices, open requests |
| **Bills & payments** | See every invoice and its lines, payments, receipts; download/share receipt PDF; see deposit held. (Online "Pay now" via UPI link comes with P1 online collection.) |
| **Raise a request or complaint** | One button on Home. Choose **Request** (something needed: extra bedsheet, key copy, room cleaning, bulb change, etc.) or **Complaint** (something wrong). Pick category, write a short description, **take a photo with the phone camera** or pick from the gallery (up to 3 photos, or one 30-second video), mark "urgent". Goes **straight to the owner/admin team and that PG's staff** with the photos attached, so they see exactly what is broken. Track status: Open → In progress → Resolved; reply in the thread; reopen within 7 days; rate the fix (optional). Full detail in Part 4. |
| **Notices** | Read the PG notice board; unread ones highlighted |
| **Food** | Only if the PG has the Food feature on (Part 5). Today's menu on Home; full week; **choose an option** where a meal has 2–3 choices; **request a particular meal in advance** before the cut-off; **order extras / snacks on demand** if the PG offers them. See Part 2 H |
| **Laundry** | Only if the PG has the Laundry feature on (Part 5). Request pickup, see status and charges (section B) |
| **My stay** | Agreement type, start/end dates, lock-in, notice period, deposit, food plan |
| **Request move-out** | Send a move-out request with a date. This is only a **request**: staff confirm it, and only then the normal notice flow (sections 0–8, with short-notice and lock-in warnings) starts. Tenant sees the warnings before sending. |
| **Profile** | View own details; request a correction (staff approve). Tenant cannot change ID, rent or deposit. |

#### A3. Automatic notifications to the PG team

When a tenant raises an issue, requests laundry, or requests move-out:

1. It appears instantly in the owner app (Desk / Laundry / Move-outs) for that PG.
2. Everyone who has the matching permission **for that PG** (Part 1) gets notified: owner, admins, and the manager/caretaker of that PG. Nobody at other PGs is notified.
3. Channels:
   - **In-app bell** with unread count (always).
   - **Phone/desktop push notification** via web push (always, if the person allowed notifications).
   - **WhatsApp message** to the assigned staff — when the WhatsApp provider is connected (P1; design the code so it plugs in without changes).
4. **Escalation:** if nobody acknowledges an issue within 2 hours (urgent: 30 minutes; both configurable per PG), notify the owner and admins again.
5. The tenant is notified when the status changes or staff reply.
6. Each person can mute categories in their own settings, except urgent issues and escalations.

#### A4. Safety rules (each needs an automated test)

1. **A tenant only ever sees their own data.** Tenant tokens are a separate type from staff tokens and can only call `/tenant/*` routes. Any other id returns 404.
2. **Tenants can never change money.** No tenant route writes to `ledger`, `invoices` or `settlements`.
3. When a tenant moves out, their app becomes **read-only** (bills and receipts) for 90 days, then login is blocked. History stays in the database.
4. **Rate limits:** OTP (5 tries, then 15-minute lock), max 10 new issues per tenant per day.
5. **Photos:** images only, max 5 MB each, re-encoded on upload, stored privately (R2), shown only through short-lived signed links.
6. Notifications never contain ID numbers, amounts of other tenants, or anything beyond the tenant's own name, room and issue title.
7. Every tenant action goes into `audit_log`.

---

### B. Laundry service

The 5 Dec brief has laundry only as a fixed monthly add-on. Make it a full option, chosen **per PG** (PG settings → Laundry):

| Mode | How it bills |
| --- | --- |
| **Not offered** | Laundry hidden everywhere for that PG |
| **Included in rent** | No charge; requests still tracked |
| **Fixed monthly plan** | Monthly charge per tenant who opted in (existing behaviour; pro-rata as in money rule 8). Optional limit, e.g. "4 washes a month", extra washes charged per use |
| **Pay per use** | Rate per **piece**, **kg** or **bag/load** (owner picks), plus optional express and ironing-only rates |

#### B1. Flow

1. Tenant (in tenant app) or staff (in owner app, on behalf of a tenant) creates a **laundry request**: items or weight/bags, service (wash / wash + iron / iron only / dry clean), express yes/no, note.
2. Staff mark: **Picked up → Washing → Ready → Delivered**. Tenant gets a notification at Ready.
3. On **Delivered**, the charge is final. Staff can correct the count/weight before Delivered only.
4. Charges are added as a **pending charge** and go onto the **next monthly invoice** as `invoice_lines` kind `laundry` with one line per order (date + order number). Once invoiced, the order is locked (money rule 3).
5. A wrong charge after invoicing is fixed with a credit/reversal, never by editing (money rule 2).
6. Optional **laundry vendor**: name, mobile, rate the vendor charges the PG; owner sees laundry income vs vendor cost in reports.

#### B2. Data model

| Table | Fields |
| --- | --- |
| `laundry_settings` (or columns on `properties`) | mode, rate_unit (`piece` / `kg` / `bag`), rates per service (json), express_extra, monthly_plan_amount, monthly_free_washes, vendor_name, vendor_mobile, vendor_rate |
| `laundry_orders` | id, property_id, tenant_id, order_no, service, quantity, unit, express, status, amount (paise), created_by (`tenant` / user id), picked_at, delivered_at, invoice_id (null until billed), note |

#### B3. Reports

Laundry orders by month, income, vendor cost, pending (not delivered) orders, tenants with most orders.

---

### C. Desktop app — LATER, not in the current build

**Do not build this section now.** Amit will say when. It is written down here only so it isn't forgotten. Until then, just don't make choices that would block it later (e.g. keep the layout responsive).

Goal: owner installs it on a Windows desktop/laptop **fast**, without a separate codebase.

#### C1. Phase 1 (first release): installable web app on desktop

- The same app is a **PWA**, so on Chrome/Edge the owner clicks **Install** and gets a desktop icon, its own window, Start-menu entry, and desktop notifications. No separate build, no installer to maintain.
- Add a **"Install on this computer"** button in the app and a 30-second how-to on the website.
- Desktop layout: at 1024 px and wider use a sidebar menu, wider tables, and **keyboard shortcuts** (e.g. `/` search tenant, `P` collect payment, `N` new tenant — shown in a help panel).
- **Printing:** receipts and invoices print cleanly on A4 and on 80 mm / 58 mm thermal printers (print CSS for each).

#### C2. Phase 2 (only if Amit wants a downloadable `.exe`)

- Wrap the same web app in **Electron (a currently supported version only)**, with a signed Windows installer and automatic updates.
- It loads the live app; it does **not** keep a separate local database, so there's one source of truth for money.
- Do not start phase 2 without Amit's OK.

#### C3. Offline rule (desktop and phone)

As in Part 1 B6: show the last loaded data with an "as of … (offline)" label; **all writes need a connection**, with a clear message, never a silent failure.

---

### D. Data model additions (extends section 3)

| Table | Fields |
| --- | --- |
| `tenant_sessions` | id, tenant_id, token_hash, device, created_at, expires_at, revoked_at |
| `otp_requests` | id, mobile, code_hash, purpose, attempts, expires_at, used_at |
| `complaints` (extend) | add `source` (`tenant` / `staff`), `urgent`, `photos` (json of file keys), `acknowledged_at`, `acknowledged_by`, `reopened_count`, `rating` |
| `complaint_messages` | id, complaint_id, author_type (`tenant` / `user`), author_id, text, created_at |
| `tenant_requests` | id, property_id, tenant_id, type (`move_out` / `profile_change`), data (json), status (`pending` / `approved` / `rejected`), handled_by, handled_at |
| `notifications` | id, property_id, recipient_type (`user` / `tenant`), recipient_id, kind, title, body, link, read_at, created_at |
| `push_subscriptions` | id, recipient_type, recipient_id, endpoint, keys, created_at, revoked_at |
| `notification_prefs` | user_id, muted_kinds (json) |
| `laundry_orders`, laundry settings | section B2 |

---

### E. Tests to add (must pass before merge)

1. Tenant isolation sweep: tenant token on every `/tenant/*` route with another tenant's ids → 404; tenant token on every staff route → 401.
2. No tenant route can write money (test each route's effect on `ledger`, `invoices`, `settlements`).
3. New issue notifies exactly the right people: those with the permission at that PG, nobody at other PGs.
4. Escalation fires after the set time if unacknowledged, and not if acknowledged.
5. Moved-out tenant: read-only for 90 days, blocked after.
6. OTP: expiry, 5-try lock, reuse rejected.
7. Laundry: per piece / kg / bag / monthly plan with free-wash limit / included; pro-rata plan; order billed exactly once on the next invoice; locked after invoicing; correction by reversal only.
8. Photo upload rejects non-images and files over 5 MB.
9. Move-out request from tenant does nothing to money until staff approve; after approval the normal notice rules apply.
10. Desktop: Playwright checks at 1366 px; print layouts for A4 and 80 mm render without cut-off.

---

### F. Milestone changes (updates section 7 and Part 1 E)

- **Milestone 5** (billing) adds laundry settings, laundry orders and laundry lines on invoices.
- **Milestone 7** adds notifications (in-app + web push), escalation, laundry reports.
- **New milestone 7b — Tenant app:** OTP login, home, bills/receipts, issues with photos and chat, notices, laundry requests, move-out and profile requests, tests E1–E9.
- **Desktop app (section C) and test E10 are parked.** Not part of milestones 0–8. Start only when Amit says so.

---

### G. Tenant verification (Aadhaar) — owner verification skipped for now

**Owner Aadhaar verification is skipped for now (Amit, 6 Dec)**: do not build it; owners sign up with mobile OTP only (G2). Tenants can be verified by the owner (optional, paid per check), the way people know it: enter Aadhaar number → OTP comes to the Aadhaar-linked mobile → enter OTP → verified.

#### G1. How to do it legally (important)

- A private company can call UIDAI's Aadhaar OTP service **directly** only after applying through a government ministry and getting UIDAI + MeitY approval (Aadhaar Good Governance Amendment Rules, 2025). A&P Infotech does not have that. **Do not build direct Aadhaar OTP / OKYC.**
- Use **DigiLocker-based Aadhaar verification** through a licensed KYC provider (e.g. Cashfree Secure ID, Digio, Setu, HyperVerge — Amit picks at this milestone). For the user it looks the same: enter Aadhaar number, OTP on the Aadhaar-linked mobile, tap "Allow". We get the **government-verified** name, date of birth, address and photo.
- Put the provider behind **one `kyc` service layer** so it can be swapped without touching the rest of the app.
- Amit to get a quick lawyer check on storing Aadhaar-derived data for PG tenants before go-live (open item from the earlier DPDP review).

#### G2. Owner sign-up (no Aadhaar check for now)

1. Sign-up: name, mobile (**mobile OTP**, always), email, password.
2. **No owner Aadhaar, PAN or GSTIN verification, and no "go live" block.** Amit decided to skip owner verification for now. The owner can use every feature right after mobile OTP.
3. Keep the `kyc` service layer able to verify an owner later (`subject_type` `owner` stays in `kyc_checks`), but build no owner screens, blocks or badges until Amit asks.

#### G3. Tenant verification (owner verifies the tenant)

1. While adding a tenant, staff tap **Verify with Aadhaar**:
   - **On the spot:** tenant enters Aadhaar number and OTP on the staff phone, or
   - **Send link:** the tenant gets a WhatsApp/SMS link (or does it in the tenant app) and completes it on their own phone. Valid 24 hours.
2. Result fills the tenant profile: verified name, DOB, address (as permanent address), photo. Staff can't edit verified fields; they're marked **Verified (Aadhaar, date)**.
3. Name check against what staff typed; a mismatch is shown clearly and staff choose to use the verified name.
4. **Duplicate check:** if the same Aadhaar (compared by a one-way hash) is already an active tenant in another bed of the same account, warn.
5. **Fallback** for people without Aadhaar or when the provider is down: upload ID manually (passport for foreign nationals, driving licence, etc.) → status **"Manual — not verified"**, which stays on the paperwork-pending list.
6. Verified details auto-fill the **police verification form** (P1 item in section 6).
7. KYC status values: `not_started` / `link_sent` / `verified` / `manual` / `failed` / `expired`. Shown on the bed map, tenant list and paperwork screen.

#### G4. Data and privacy rules (each needs a test)

1. **Never store the full Aadhaar number.** Store only the masked form (`XXXX XXXX 1234`) and a salted one-way hash for the duplicate check. **No Aadhaar photocopy/scan is stored.**
2. **Never store or log the OTP.** In the DigiLocker flow it goes from the user to DigiLocker only; our server never sees it.
3. **Consent screen** before every verification: what is taken, why, how long it's kept. Consent saved with time and who asked.
4. Verified photo stored encrypted in private storage (R2), shown only via short-lived links, only to users with the "tenant ID photos/KYC" permission (Part 1 A3).
5. **Retention:** verified details deleted or anonymised a set time after move-out (default 6 months; confirm with lawyer). The audit trail keeps only "verified on date, by whom".
6. Provider callbacks (webhooks) are **signed and idempotent**; a repeated callback changes nothing.
7. **Decided (6 Dec): tenant Aadhaar verification is optional and paid per check.** It is a feature the owner turns on in the checklist (Part 5). Owners who use it pay the provider cost per check (plus any margin A&P sets), shown on their A&P bill under Subscription & billing; owners who don't turn it on pay nothing. Show the price per check before turning it on and before each check. Limit to 3 attempts per tenant per day; show the owner a monthly count and amount.

#### G5. Data model

| Table | Fields |
| --- | --- |
| `kyc_checks` | id, subject_type (`owner` / `tenant`), subject_id, property_id (null for owner), provider, provider_ref, method (`digilocker_aadhaar` / `pan` / `gstin` / `manual`), status, aadhaar_masked, aadhaar_hash, verified_name, verified_dob, verified_address, photo_key, name_match_score, consent_at, consent_by, requested_by, link_expires_at, verified_at, failure_reason, created_at |
| `tenants` | `kyc_status` comes from the latest `kyc_checks` row; `id_number` must never hold a full Aadhaar number |

#### G6. Tests

1. A full Aadhaar number never appears in the database, logs, API responses or error messages (scan test with a seeded number).
2. Owner sign-up works with mobile OTP only; no route is blocked for an owner without Aadhaar verification.
3. Verified fields can't be edited through any staff route.
4. Webhook replay and forged webhook (bad signature) are rejected with no side effects.
5. Link expiry after 24 hours; attempt limit per day.
6. Duplicate Aadhaar warning across beds of the same account; never visible across different accounts.
7. Retention job anonymises data after the set period and keeps the audit line.
8. Provider down → clear message, and the manual fallback works.

#### G7. Milestone placement

- **Milestone 1:** owner mobile OTP at sign-up (G2). No owner Aadhaar check.
- **Milestone 3:** tenant verification on the spot and by link, manual fallback, KYC statuses (G3).
- **Milestone 7b:** tenant completes verification inside the tenant app.
- Before production: retention job, and consent texts reviewed by a lawyer.


---

### H. Food and meals (only if the PG turns Food on — Part 5)

Not every PG serves food. Everything in this section is **hidden** in the owner app and the tenant app unless the owner ticks **Food & meals** in the feature checklist (Part 5). Each sub-feature below (meal options, advance requests, extras on demand) is its own tick box too.

#### H1. Weekly menu (sub-feature "Food menu")
- Owner/staff set a weekly menu: 7 days × meals (breakfast, lunch, evening snacks, dinner — the PG chooses which meals it serves). Meal timings per meal. Veg / non-veg / egg mark per dish.
- **Copy last week**, **save as template** (e.g. "Summer menu"), **special menu** for a date (festival, Sunday special).
- **Today's change** with a short note; tenants on a food plan get an alert.
- Tenant sees today's menu on Home (next meal highlighted) and the full week.

#### H2. Meal options (sub-feature "Meal choices")
- A meal can have **2–3 options**, e.g. Lunch: (A) Veg thali, (B) Chicken curry rice, (C) Jain thali.
- Tenant picks an option **before the cut-off** set by the owner (e.g. lunch choice by 9 am). Can change until the cut-off.
- Owner sets a **default option** for tenants who don't choose (e.g. the veg option, or the tenant's usual choice).
- Tenant can mark **"Skip this meal"** (e.g. eating out), so the kitchen cooks less. Whether skipping gives any rebate is an owner setting (default: no rebate).
- Kitchen view: **count per option per meal** ("Lunch today: A 18, B 9, C 2, skipped 4") and a list by room for serving. Locked at the cut-off; late changes need staff approval.

#### H3. Advance meal requests (sub-feature "Special meal requests")
- Tenant can **request a particular meal** for a date and meal, e.g. "Egg curry for dinner tonight" or "Khichdi tomorrow lunch, I am unwell".
- Allowed only up to the **cut-off the owner sets** (e.g. 6 or 8 hours before the meal time). After the cut-off the button is disabled with the reason shown.
- Owner chooses: free-text requests, or only from a list of **dishes the kitchen can make** (each optionally with a price).
- Staff **Accept / Decline** (with reason). Tenant is notified either way.
- If the dish has a price, the charge is added **only when it is served** (staff tap "Served"), as a pending charge that goes on the **next monthly invoice** (`invoice_lines` kind `food_extra`), like laundry. Never charged for a declined or unserved request.

#### H4. Extras / on-demand kitchen (sub-feature "Extras on demand")
- For PGs that sell extra items or have an on-demand kitchen: an **Extras menu** (tea, coffee, snacks, Maggi, eggs, cold drinks, extra roti, etc.) with price, availability times and "available today" on/off.
- Tenant orders from the tenant app: item, quantity, deliver to room or pick up, note. Shows price before confirming.
- Kitchen screen: new orders (with sound/notification), Accept → Preparing → Ready/Delivered, or Reject with reason.
- Charge on **Delivered** only; added to the next invoice as `food_extra` lines (one per order), or paid on the spot if the owner turns on "pay immediately" (recorded as a normal payment). Locked once invoiced; mistakes fixed by credit/reversal only (section 5 rule 2).
- Owner can set a **monthly credit limit** per tenant for extras (e.g. ₹1,500), after which orders need payment first.

#### H5. Rules
1. Feature off ⇒ no food screens, menu, tenant app sections, notifications or food reports anywhere for that PG; routes return "not offered".
2. The menu is information only; **only served/delivered priced items create charges**, exactly once.
3. Cut-offs are checked on the **server** with India time, never only in the phone.
4. Kitchen/cook role (Part 1 custom role) sees counts, orders and room numbers, **never** tenant money, phone numbers or ID data.
5. Past menus, choices and orders kept read-only for reports (3 months for menus; orders forever as they are money).

#### H6. Data
`meal_settings` (property_id, meals served, timings, choice cut-offs, request cut-off hours, default option rule, skip rebate, extras on/off, credit limit), `menu_items` (id, property_id, date or weekday, meal, option_code, dishes, diet_mark, note, changed_by, changed_at), `menu_templates`, `meal_choices` (tenant_id, date, meal, option_code or `skip`, chosen_at, by), `meal_requests` (id, property_id, tenant_id, date, meal, dish, price, status `requested/accepted/declined/served/cancelled`, decided_by, reason), `extra_items` (id, property_id, name, price, available_from, available_to, active), `extra_orders` (id, order_no, property_id, tenant_id, items json, total, status, pay_mode, invoice_id, ledger_id, created_at), `menu_feedback` (tenant_id, date, meal, rating, note).

#### H7. Tests
1. Food off ⇒ every food route returns "not offered" and nothing food-related appears in either app.
2. Choice and request cut-offs enforced on the server, including around midnight and for tomorrow's meals.
3. Kitchen counts equal the number of choices + defaults − skips.
4. Priced request charged only when served; extra order charged only when delivered; each exactly once on the next invoice; locked after invoicing.
5. Credit limit blocks orders beyond the limit.
6. Tenant of another PG gets 404 on menus and orders.
7. Kitchen role never receives tenant money or contact fields from any route.

#### H8. Milestones
Milestone 5: `food_extra` invoice lines. Milestone 7: menu, templates, meal options, kitchen counts, request and order screens for staff. Milestone 7b: tenant food screens (menu, choose, request, order).

---

## Part 3 — Full Settings

This part **replaces the single "Setup" tab** of the prototype with a proper **Settings** area.

### Why

Amit checked the prototype: Settings is nearly empty. Today it only has PG details, floors/rooms, a basic staff list (add/remove only, **no edit**), CSV import and test data. There is **no notification setting, no account/profile, no receipt/invoice options, no reminder rules, no complaint or expense categories**. Owners must be able to **view, edit and update everything** from Settings, on phone and desktop.

### Rules for every settings screen

1. **Every item can be viewed, edited and saved.** Nothing is add-only. Anything with history (room, bed, staff, category) is **archived, never deleted**.
2. **Save button + "Saved" confirmation**; unsaved changes warn before leaving the screen.
3. **Validated on the server** with a clear message next to the field. Bad input never crashes anything.
4. **Changes apply from now on.** They never change issued invoices, receipts or past ledger entries (money rule 3). Where a change affects billing, the screen says "applies from next invoice".
5. **Every change is in the activity log**: who, when, old value → new value.
6. **Permission-controlled** (Part 1 A3). Account settings: primary owner (some for admins). PG settings: owner, admin, and anyone given the "PG settings" permission. **My settings**: every user, for themselves.
7. **Search box** at the top of Settings ("late fee", "logo", "notification") jumps to the right setting.
8. Phone: one list of sections, tap to open. Desktop: section list on the left, form on the right.

---

### 1. Account settings (whole business, all PGs)

| Section | Settings |
| --- | --- |
| **Business profile** | Business name, logo (shown on receipts, invoices, tenant app), owner name, contact mobile/email, registered address, PAN, GSTIN (typed in, not verified for now) |
| **Team & access** | List of people with role and PGs; **add, edit role, edit PGs, edit individual permissions, resend invite, deactivate, reactivate**; transfer ownership (OTP) — Part 1 A |
| **My PGs** | Add PG (with "copy settings from"), rename, change code/prefix, archive, reorder — Part 1 B5 |
| **Verification** | Tenant Aadhaar checks: on/off (Part 5), price per check, checks and cost this month — Part 2 G. (Owner verification skipped for now.) |
| **Subscription & billing** | Current plan, beds used, invoices from A&P Infotech, payment method / mandate, verification usage and cost this month |
| **Security** | Change password, login with OTP on/off, **active sessions/devices with "log out" per device and "log out everywhere"**, login history |
| **Data & backup** | Export everything (Excel/CSV per PG or all), last backup time, download tenant list, request account deletion (with a waiting period and confirmation) |

### 2. PG settings (one PG at a time; PG switcher at top)

| Section | Settings |
| --- | --- |
| **PG details** | Name, address, phone, email, Google Maps link, photo, GSTIN for this PG, gender type (Boys / Girls / Co-living), PG code |
| **Floors, rooms and beds** | Add/**edit**/archive floors, rooms and beds; room type (AC, balcony, bath, sharing), rent per bed, electricity mode; **bulk edit** (e.g. raise rent of all AC rooms — applies to new tenants only, existing tenants via rent revision) |
| **Rent & billing** | Billing cycle (locked after first invoice), due day, grace days, **late fee type (flat / per day / % of due) and cap**, pro-rata on/off, rounding, GST %, invoice/receipt number prefix and next number (can only go up) |
| **Deposit & move-out** | Default deposit (months of rent or fixed amount), default notice days, short-notice charge on/off, default lock-in months, yearly agreement length, refund within X days, standard deduction reasons (cleaning, damage, key lost) with default amounts, move-out checklist items (editable) |
| **Electricity** | Rate per unit, meter reading day, fixed amount per bed, minimum charge, "meter replaced" reasons |
| **Food (mess)** | Shown only if Food is on (Part 5). Plans (veg / non-veg / custom) with monthly price, meals served and timings, weekly menu, meal options and cut-offs, advance request cut-off (hours), extras menu and prices, credit limit (Part 2 H) |
| **Laundry** | Shown only if Laundry is on (Part 5). Mode and rates — Part 2 B |
| **Other charges** | Parking, Wi-Fi, housekeeping, any custom monthly add-on (name + amount), one-off charge types |
| **Payments** | Payment modes accepted (cash / UPI / bank / card / cheque), UPI ID and QR, bank details on invoices, whether reference/UTR is required for UPI/bank, cash collection allowed for caretakers yes/no |
| **Receipts & invoices** | Header (logo, name, address), footer text, terms & conditions, signature/stamp image, show GST breakup, paper size (A4 / 80 mm / 58 mm), language |
| **Reminders** | Auto rent reminders on/off; when (X days before due, on due day, every X days after); channel (WhatsApp / SMS / tenant app); **editable message templates** with placeholders (name, amount, bed, UPI); quiet hours |
| **Complaints & desk** | Complaint categories (add/edit/archive), default assignee per category, response and escalation times (Part 2 A3), auto-close after X days resolved, visitor log on/off, visitor hours |
| **Tenant onboarding** | Required fields (choose which are compulsory: guardian, occupation, emergency contact, photo), KYC required before move-in yes/no, police verification required yes/no, agreement template (editable text with placeholders) |
| **House rules** | Rules text shown in the tenant app and agreement: gate closing time, guests policy, quiet hours, smoking/alcohol, etc. |
| **Tenant app** | Tenant app on/off for this PG; what tenants can do (raise issue, laundry request, move-out request, see deposit); welcome message |
| **Expenses** | Expense categories (add/edit/archive), monthly budget per category (optional), who can add expenses |
| **Import** | Import tenants / rooms from Excel (all-or-nothing with line errors) |

### 3. Notification settings

Amit's main point: **"As soon as a complaint comes in, a notification must go."**

#### 3a. PG-level (owner/admin sets, per PG)

A table of **events × who gets notified × channel**. Defaults shown below; every cell can be changed.

| Event | Default recipients | Channels (in-app / push / WhatsApp / SMS / email) |
| --- | --- | --- |
| **New complaint** | Owner, admins, manager & caretaker of that PG | In-app + push **instantly**; WhatsApp to assignee |
| **Urgent complaint** | Same + owner always | In-app + push + WhatsApp, cannot be muted |
| Complaint not acknowledged in time (escalation) | Owner, admins | Push + WhatsApp |
| Complaint resolved / reopened | Who raised it, assignee | In-app + push |
| Payment received | Owner (optional), manager | In-app |
| Payment reversed | Owner, admins | In-app + push |
| Rent overdue (after grace) | Manager, owner | Daily digest |
| New booking / move-in today | Manager, caretaker | In-app + push |
| Notice given / move-out request | Owner, manager | In-app + push |
| Move-out today | Manager, caretaker | Morning push |
| Agreement ending in 45 days | Owner, manager | Weekly digest |
| KYC / police verification pending | Manager | Weekly digest |
| Laundry request | Caretaker / laundry staff | In-app + push |
| Meter reading due | Caretaker | Push on reading day |
| Invoices generated / late fees applied | Owner | In-app |
| Large expense (above ₹ X) | Owner | Push |
| Team access changed | Primary owner | In-app + email |
| New login from a new device | That user | Push + SMS |
| Daily summary (collections, dues, vacant beds, open complaints) | Owner | Push/WhatsApp at chosen time (default 9 pm) |

Also per PG: **quiet hours** (non-urgent alerts wait till morning), digest time, and an **escalation chain** (assignee → manager → owner) with times.

#### 3b. My notifications (every user, for themselves)

- Turn each event on/off for each channel, **except** urgent complaints, escalations and security alerts.
- Do-not-disturb hours.
- Choose which PGs to get alerts for (if access to several).
- "Send test notification" button.
- Shows whether phone push is allowed; if blocked, explains how to turn it on.

#### 3c. Tenant notifications (tenant app)

Tenant can choose WhatsApp/push for: rent reminders, receipts, complaint updates, notices, laundry ready. Rent-due and receipts cannot be fully turned off (at least one channel).

#### 3d. Delivery rules (each needs a test)

1. A notification is created **in the same transaction** as the event (complaint saved ⇒ notification rows exist). Sending happens after, from a queue.
2. Retries on failure (3 times with backoff); failures shown in a **delivery log** in Settings, never silent.
3. Never sent twice for the same event and person (idempotency key).
4. Only people with access to that PG are notified (Part 1).
5. No sensitive data in notification text (Part 2 A4.6).

### 4. My settings (every user)

Name, photo, mobile (change with OTP), password, language (English / Hindi later), theme (light/dark), default PG on opening, my notifications (3b), my devices and log out.

---

### 5. Data model additions

| Table | Fields |
| --- | --- |
| `settings` | id, scope (`account` / `property`), scope_id, key, value (json), updated_by, updated_at. Unique (scope, scope_id, key). Typed defaults in code; unknown keys rejected |
| `settings_history` | id, settings_id, old_value, new_value, changed_by, changed_at |
| `categories` | id, property_id, type (`complaint` / `expense` / `deduction` / `charge`), name, default_amount, default_assignee, archived |
| `message_templates` | id, property_id, kind, channel, language, body, updated_by |
| `notification_rules` | id, property_id, event, recipients (json: roles / user ids), channels (json), digest, mutable |
| `notification_prefs` (extend Part 2) | user_id / tenant_id, event, channel, enabled, dnd_from, dnd_to, property_ids |
| `notification_deliveries` | id, notification_id, channel, status (`queued` / `sent` / `failed`), attempts, last_error, idempotency_key, sent_at |
| `user_sessions` | id, user_id, device, ip, created_at, last_seen_at, revoked_at |

### 6. Tests to add

1. Every setting: save → reload shows new value; invalid value rejected with field message; no 500 on any bad input.
2. Billing settings changed after invoices exist: old invoices unchanged, next invoice uses new values.
3. Billing cycle cannot change after the first invoice; invoice number can only go up.
4. Staff edit: change role/PGs/permissions applies on the very next request.
5. Archived room/bed/category with history is hidden from new use but past records still show it.
6. New complaint ⇒ notification rows created in the same transaction for exactly the configured people; push sent within seconds.
7. Urgent complaint and escalation cannot be muted by any user.
8. Quiet hours delay non-urgent alerts and never delay urgent ones.
9. Failed send retried 3 times, then shown in delivery log; never sent twice.
10. Settings history records old → new for every change.
11. A user without the permission gets 404/403 on every settings route (server side).

### 7. Milestone placement

- **Milestone 1:** Account settings (business profile, team & access, my PGs, security, my settings).
- **Milestone 2:** PG details, floors/rooms/beds with edit and archive.
- **Milestone 4–5:** Rent & billing, deposit & move-out, electricity, food, laundry, other charges, payments, receipts & invoices.
- **Milestone 7:** Complaints & desk, reminders and templates, **all notification settings and delivery log**, expenses categories, house rules, tenant onboarding rules.
- **Milestone 7b:** Tenant app settings and tenant notification preferences.
- Show Amit mockups of the Settings home, Notification settings table and Team & access edit screen **before** milestone 1 code.


---

## Part 4 — Complaint form

Amit asked for a proper complaint form. This adds to the complaint parts of Part 2 (tenant app, A2 and A3) and Part 3 (settings, "Complaints & desk" and notifications). All their rules still apply.

### 4.1 Who can raise a complaint, and where

| Way in | Who | Login |
| --- | --- | --- |
| Tenant app → **Raise a request or complaint** (camera photo) | Tenant | Mobile OTP (Part 2 A1) |
| **QR code poster** in each PG (per floor / common area) → opens the same form in the phone browser | Tenant without the app | Mobile number + OTP. Only active tenants of that PG can submit |
| Owner/staff app → Desk → **New complaint** | Owner, manager, caretaker, on behalf of a tenant or for a common area | Staff login |

Settings → Complaints & desk has a **Download QR poster** button per PG (A4 PDF with PG name and short instructions).

### 4.2 The form

| Field | Rule |
| --- | --- |
| Category | Required. From the PG's complaint categories (Part 3), e.g. Plumbing, Electrical, Wi-Fi, Cleaning, Food, Laundry, Security, Noise, Furniture, Other |
| Where | Auto-filled with the tenant's room and bed; can switch to "Common area" (kitchen, washroom on floor X, terrace, gate, lift) |
| Title | Required, max 80 characters |
| Description | Required, max 1000 characters |
| Photos / video | Up to 3 photos (5 MB each) or one 30-second video (20 MB); images only / mp4; re-encoded and stored privately (Part 2 A4.5) |
| Urgent | Yes/No, with a hint: "water leak, no power, safety, lock broken" |
| Best time to visit room | Optional: anytime / morning / evening / call me first |
| Anonymous to other tenants | Always: other tenants never see who raised it |

Before submitting, the tenant sees a short summary. After submitting: **complaint number** (e.g. `SH-C-0123`), and expected response time from settings.

**Duplicate hint:** if an open complaint with the same category exists for the same room or common area, show it and let the tenant tap "Me too" instead of creating a new one (adds them as a follower).

### 4.3 After it is submitted

1. Saved and **notifications created in the same transaction** (Part 3 §3d), sent instantly to the owner, admins, and that PG's manager/caretaker; WhatsApp to the default assignee of the category.
2. Status flow: **Open → Acknowledged → In progress → Resolved → Closed**. Also: **On hold** (waiting for parts / vendor) with a reason, **Rejected** (with a reason, e.g. not the PG's responsibility).
3. **Conversation thread** on each complaint: tenant and staff can reply, add photos (e.g. "fixed" photo). Staff can add **internal notes** the tenant never sees.
4. Assign / reassign to a staff member or an outside **vendor** (name, mobile); vendor gets a WhatsApp with room and issue only.
5. Cost of repair (optional) → can be saved as an **expense**, or as a **charge to the tenant** (only with a reason, needs "one-off charge" permission, and shows on the next invoice; never silently).
6. Tenant confirms the fix or **reopens within 7 days**; auto-closes 3 days after Resolved if no reply (both times set in settings).
7. Optional **rating** (1–5) and comment on close.
8. **Escalation** if not acknowledged in time (Part 2 A3.4, Part 3 §3a).

### 4.4 Desk screen for staff

- Lists: Open / My complaints / Urgent / Overdue / On hold / Resolved; filter by PG (or All PGs, read-only — Part 1 B4), category, room, assignee, date.
- Each row: number, room, category, title, age, status, assignee, urgent flag.
- Bulk: assign several to one person.
- One tap: call tenant, WhatsApp tenant.

### 4.5 Reports

Complaints by category and month, average time to acknowledge and to resolve, overdue count, repeat complaints per room, ratings per staff member, repair cost per category. Available per PG and combined.

### 4.6 Data model (extends Part 2 D)

| Table | Fields |
| --- | --- |
| `complaints` (extend) | add `complaint_no` (unique per PG, from a per-PG counter), `title`, `location_type` (`room` / `common`), `location_label`, `visit_time`, `vendor_name`, `vendor_mobile`, `on_hold_reason`, `rejected_reason`, `resolved_at`, `closed_at`, `repair_cost`, `expense_id`, `charge_ledger_id`, `video_key` |
| `complaint_followers` | complaint_id, tenant_id ("Me too") |
| `complaint_messages` (extend) | add `internal` (bool), `photos` (json) |
| `complaint_events` | id, complaint_id, from_status, to_status, by_type, by_id, note, at |

### 4.7 Tests

1. QR form: only active tenants of that PG can submit; a mobile from another PG or a moved-out tenant is refused.
2. Complaint and its notifications are saved together, or neither is.
3. Internal notes never appear in any tenant route or notification.
4. Other tenants can never see who raised a complaint, including "Me too" followers.
5. Status changes only along allowed paths; every change recorded in `complaint_events`.
6. Reopen allowed within the set days only; auto-close runs once.
7. Charging a tenant for repair needs the permission and a reason, creates exactly one ledger row, and shows on the next invoice.
8. Complaint numbers never repeat within a PG, even with two submitted at the same moment.
9. Upload limits: wrong type or too large is refused with a clear message.
10. 10 complaints per tenant per day limit (Part 2 A4.4).

### 4.8 Milestone placement

Milestone 7 (staff Desk, QR form, notifications, reports) and milestone 7b (tenant app form and thread). Show Amit mockups of the form, the complaint detail with thread, and the Desk list before code.

---

## Part 5 — Feature checklist (each PG chooses its features)

Amit: not every PG has food, laundry or other services. At registration the owner gets a **checklist** and picks what their PG uses. Only ticked features show up in the owner app, the tenant app, settings, notifications and reports. The rest are hidden, as if they don't exist.

### 5.1 When it appears
- **At registration**, right after "Add your first PG": a simple screen "What does your PG offer?" with tick boxes, short descriptions and sensible defaults. Takes under a minute; "Skip, use defaults" allowed.
- **Per PG.** Each PG has its own ticks (one PG may serve food, another may not). "Add new PG" offers "copy features from".
- **Changeable any time** in Settings → **Features** by the primary owner or an admin. Every change is in the activity log.

### 5.2 The checklist

**Always on (core, cannot be turned off):** PG, floors, rooms and beds; tenants and bed map; monthly rent invoices; payments and receipts; deposits; notice and move-out; dues; staff complaints desk; reports; activity log; settings.

**Optional — owner ticks what applies:**

| Feature | Sub-options (each a tick) | Default |
| --- | --- | --- |
| **Food & meals** | Food plans on the bill · Weekly menu · Meal options (choose 1 of 2–3) · Special meal requests in advance · Extras / on-demand kitchen | Off |
| **Laundry** | Included / monthly plan / pay per use (chosen in settings) | Off |
| **Electricity billing** | Sub-meter per room · Fixed per bed · Included in rent | On (sub-meter) |
| **Other monthly charges** | Parking · Wi-Fi · Housekeeping · Custom | Off |
| **Tenant app** | Bills & receipts · Raise request/complaint with photos · Notices · Laundry requests · Food · Move-out request · Profile | On (all) |
| **Complaint QR poster** | — | On |
| **Aadhaar verification of tenants** (paid per check, price shown) | On the spot · By link | Off |
| **Police verification tracking** | — | On |
| **Agreements** | Yearly agreements with lock-in · Agreement signed tracking | On |
| **Late fees** | — | On |
| **GST on invoices** | — | Off |
| **Visitor log** | — | Off |
| **Notice board** | — | On |
| **Expenses & profit/loss** | — | On |
| **Bookings (future move-ins)** | — | On |
| **Rent reminders on WhatsApp** | — | On |
| **Online rent payment** (P1, later) | — | Off, shown as "coming soon" |

A sub-option can only be on if its parent is on (e.g. "Extras on demand" needs Food).

### 5.3 What "off" means
1. Its screens, menu items, buttons, settings sections, tenant-app sections, notification events, report sections and invoice lines are **not shown** anywhere for that PG.
2. The **server rejects** its routes for that PG ("not offered for this PG"), so a hidden feature can't be used by an old link or a crafted request.
3. In the "All PGs" view (Part 1), a feature's totals include only PGs that have it on.

### 5.4 Turning a feature off or on later
- **Turning off never deletes data.** Past invoices, orders and records stay visible in history and statements.
- Turning off is **blocked while something is pending**, with a clear list: e.g. Laundry has 3 orders not yet invoiced; Food has 12 tenants on a food plan (remove the plan from them first or confirm "stop from next month"). Nothing money-related is cut mid-month silently.
- Turning off takes effect from the **next invoice**; the current month's pending charges are still billed.
- Turning on later works immediately; its settings screen opens so the owner fills in rates.
- Tenants are notified in the app when a service is added (e.g. "Laundry is now available").

### 5.5 Data
`property_features` (property_id, feature_key, enabled, options json, changed_by, changed_at), unique (property_id, feature_key). Feature keys are a fixed list in code with parent/child rules; unknown keys rejected. Read through one helper, `hasFeature(propertyId, key)`, used by both routes and screens.

### 5.6 Tests
1. Every optional feature: off ⇒ its routes return "not offered" for that PG, on ⇒ they work. One automated sweep over the feature list.
2. Off ⇒ nothing of it appears in the owner app, tenant app, settings, notifications, reports or invoices (Playwright checks for food and laundry at minimum).
3. Child can't be on with parent off.
4. Turning off with pending items is refused with the list; with nothing pending it succeeds, and history still shows.
5. Feature off in PG A, on in PG B: All-PGs totals and alerts only include PG B for that feature.
6. Registration checklist: defaults saved when skipped; copied correctly with "copy features from".

### 5.7 Milestones
Milestone 1: registration checklist, Settings → Features, `hasFeature` helper and the route guard. Every later milestone checks `hasFeature` for its optional parts. *Mockup first:* the checklist screen.
