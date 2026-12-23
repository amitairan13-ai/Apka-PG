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

## 2026-12-05 — Milestone 5: monthly billing

| Topic             | Decision                                                                                                                             | Why                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| Defaults          | Calendar month, due on the 5th, 3 grace days, late fee ₹200, electricity ₹10 a unit, no GST; all changeable in PG settings           | Amit's choice (option 1 of the plan)                                             |
| Bill period       | Calendar: 1st to last day. From move-in: same date each month; a 29th–31st move-in uses the month's last day when it's shorter       | No gaps or overlaps between periods (tested every day of the month for 3 years)  |
| Cycle locked      | The bill period type can't change once a PG has bills (database trigger)                                                             | Old bills must never shift                                                       |
| Pro-rata          | Part months charged by days stayed, rounded to whole rupees (half up); a full month exactly as agreed                                | Money rules 4 and 8                                                              |
| **Electricity**   | **Meter units are billed a month later: November's reading goes on December's bill.** First billing month has no meter electricity   | **Changed from the plan:** meters are read at month end, after that month's bill |
| Electricity split | A room's units × rate, shared by bed-days among people billed that month; shares in whole rupees, the rest to the longest stay       | Money rule 7; shares add up exactly (1,000 random rooms tested)                  |
| Readings          | Owner, manager and caretaker enter them; a reading used on a bill is locked (app and database)                                       | Amit's choice (option 3); a billed reading can't silently change                 |
| Generate          | Preview first; Make bills is all-or-nothing, needs every meter room read, never makes a second bill for the same tenant and month    | Money rules 5 and 6; two people pressing it together make one set (tested)       |
| Which months      | From the PG's "Bills start from" month up to next month; only by pressing Generate (no automatic runs)                               | Amit's choice (option 4); older dues go in as opening dues                       |
| Bill numbers      | `CODE/INV/FY/0001`, separate from receipt numbers, restarting each 1 April                                                           | Amit's choice (option 2)                                                         |
| Frozen bills      | Bills and their lines refuse UPDATE / DELETE. A wrong bill is cancelled (a reversal with a reason), which also cancels its late fee  | Money rule 3                                                                     |
| Oldest first      | Every payment and credit pays the oldest charge first; status per bill: paid, part paid, unpaid, overdue, cancelled                  | Money rule 10 (1,000 random histories tested)                                    |
| Overdue           | Unpaid after due date + grace days. Opening dues (from before Apka PG) count as overdue at once. Bed map shows only overdue          | A bill made today shouldn't turn the bed red                                     |
| Late fee          | Once per bill ever (unique in the database), only while overdue; a waived (reversed) late fee is never added again                   | Money rule 11                                                                    |
| Rent changes      | "Change rent" from a month not yet billed; the tenant form can't change rent or move-in date once there are bills (database trigger) | Old bills keep the rent they were made with                                      |
| Not yet           | Move-out settlement → Milestone 6 (done); reminders and dues list → Milestone 7 (done)                                               |                                                                                  |

## 2026-12-05 — Milestone 6: notice, move-out settlement, agreements

| Topic            | Decision                                                                                                                                                        | Why                                                              |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Notice           | Owner or manager records notice date and last day; warnings (short notice, lock-in) are shown before saving; withdrawing needs a reason                         | Disputes start at notice                                         |
| Short notice     | Charged by default: rent × days short ÷ 30, whole rupees; owner or manager can waive it, with a reason that is kept                                             | Amit's choice (option 2)                                         |
| Rent at move-out | Unused days of a bill that runs past the move-out day are credited back; days not yet billed are charged, same pro-rata rules as bills                          | Money rule 8: pay only for days stayed                           |
| **Electricity**  | **Meter rooms are read on the move-out day.** Units so far are split by bed-days; the leaver pays their share now; roommates are later billed only what is left | Amit's choice (option 1); every unit paid exactly once           |
| Deposit          | Pays the dues first; what's left is refunded (mode and UTR recorded); any advance is refunded too; anything still owed stays on the tenant                      | Money rule 9; the database checks the arithmetic                 |
| One step         | Ledger rows, bed freed, tenant marked left and the statement are saved together in one transaction; a tenant can be settled once                                | Never half a move-out (two people pressing it together make one) |
| Frozen           | A settlement and its meter cuts can't be changed or deleted (database triggers); no new bills for a settled tenant                                              | Money rule 3                                                     |
| Undo             | Owner only, with a reason, only while the bed is still free and before the move-out electricity was billed; every row reversed, both kept on record             | Amit's choice (option 3)                                         |
| Back-dating      | Move-out day can be up to 60 days back, never in the future or before move-in                                                                                   | Amit's choice (option 4)                                         |
| Agreements       | Monthly, or fixed term (start, months, signed or not); each change records the earlier terms in the audit log                                                   | Tenant data is sacred                                            |
| Statement        | Printable, with a private WhatsApp link that shows no phone number or UTR; dates in India time                                                                  | Same as receipts and bills                                       |

## 2026-12-06 — Milestone 7: dues & reminders, desk, expenses, reports, activity

| Topic        | Decision                                                                                                                                  | Why                                           |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Dues list    | Everyone who owes, oldest due first, with days late and "past grace"; worked out from the ledger, never stored                            | Money rules 1 and 10                          |
| Reminders    | WhatsApp text with the first name, amount, bed and the PG's UPI ID; "reminded" is recorded (a second tap within a minute is the same one) | Who was chased, and when, is on record        |
| Paperwork    | KYC, police verification and unsigned agreements of current tenants                                                                       | Brief §6                                      |
| Complaints   | Open → in progress → resolved, never backwards; what was reported can't be edited; never deleted (database trigger)                       | Same "nothing silently changes" rule as money |
| Visitors     | Signed in and out once; the entry can't be changed or deleted                                                                             | A log that can be trusted                     |
| Notice board | Taking a notice down hides it; it stays in the database                                                                                   | Nothing is deleted                            |
| Expenses     | Owner and manager only; a wrong one is voided with a reason and stays on the list; a repeat tap saves once                                | Brief §4 (caretakers can't); money rule 2     |
| Reports      | Billed = bills not cancelled; collected = rent receipts not reversed; deposits shown apart; owner and manager only                        | Figures must match the statements             |
| Chart        | One bar per month: collected out of billed, with the rupee figures printed next to it                                                     | One colour, readable in light, dark and print |
| Activity log | Owner and manager; the owner also sees account-wide entries (staff, sign-ins); pages of 100; only safe fields shown                       | Money rule 16 without showing ids or secrets  |
| Caretakers   | See dues, reminders and the desk; not expenses, reports or the activity log                                                               | Brief §4                                      |

## 2026-12-06 — Milestone 8: tests of every flow, backups, production

| Topic         | Decision                                                                                                                         | Why                                         |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Screen sweep  | Every screen opened at 390 px in light and dark mode: no sideways scroll, no accessibility problems, no console or server errors | Definition of done, checked on every change |
| Backups       | Render's own daily backups, plus `npm run backup`: pg_dump plus a fingerprint (rows and a content hash of every table)           | Money rule 17                               |
| Restore       | Only into a new, empty database; all-or-nothing; then every table is compared with the fingerprint                               | A restore can never overwrite live data     |
| Restore drill | Runs in `npm test` on every change: data → backup → restore → identical, rules still enforced, app signs in on the copy          | "A tested restore", every time, not once    |
| Production    | Separate Render service and database; deploys only when the owner presses Manual Deploy, after staging                           | Nothing reaches tenants untested            |

## 2026-12-06 — Rooms feedback: room by room, amenities, PG facilities

| Topic            | Decision                                                                                                                                         | Why                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Rooms in a row   | One form for the shared details, then a "Room by room" list: any room can have its own sharing, AC, bathroom, balcony, rent, amenities and notes | 101–102 double, 103–104 triple, 105 single in one go  |
| Shared per batch | Floor and electricity stay the same for the whole batch; change one room afterwards if needed                                                    | Keeps the form short; editing one room already exists |
| All or nothing   | A batch with any wrong room adds no room; the error names the room                                                                               | No half-added batches                                 |
| Room amenities   | Fixed list (geyser, wardrobe, study table, TV, fridge, cooler, window, kitchenette) + free notes (200 chars) per room                            | Filterable on the bed map; notes cover anything else  |
| PG facilities    | Fixed list (laundry, Wi-Fi, meals, cleaning, power backup, RO water, parking, …) + free note (300 chars), set on the PG                          | Laundry or Wi-Fi is for everyone, not one room        |
| Lists checked    | The database, the server and the screens use the same lists; a test keeps them equal                                                             | A wrong value can never be stored                     |
| Bed map          | "Must have" filter by amenity; each room card lists its amenities                                                                                | Find a room matching what a tenant asks for           |

## 2026-12-06 — Speed and installing the app

| Topic              | Decision                                                                                                           | Why                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| Region             | All services and databases in Southeast Asia (Singapore), each app in the same region as its database              | Users are in India; the server itself answers in < 30 ms   |
| Compression        | Every text answer over 1 KB is gzip-compressed                                                                     | Lists of 50–100 KB shrink several times on 4G              |
| Service worker     | Keeps only the app's own files; network first for the page (4 s), saved copy if offline; `/api` never stored       | Fast start, installable, no money or tenant data on device |
| Screens seen again | Shown at once from memory while a fresh copy loads; all copies forgotten on any save, sign-in or sign-out          | Instant back-navigation without ever acting on old figures |
| Install            | "Install the app" on Your account: Android home screen, Windows/Mac app window (Chrome/Edge)                       | Android and computer apps without a store, today           |
| Play Store / .exe  | Next step: Play Store app wrapping the same app (TWA) once a domain is chosen; a Windows .exe only if still needed | One codebase, every update reaches all devices at once     |

## 2026-12-06 — Part 1: team access, multiple PGs, founder panel

| Topic              | Decision                                                                                                                        | Why                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Access per PG      | One row per person per PG: role (admin, manager, caretaker, custom) plus switches; "All PGs" access only for admins             | Ravi can be manager in Rose PG and caretaker in Lily PG     |
| Switches           | Grouped (See, Tenants, Money, Front desk, Setup, Team); a switch that needs another turns it on too; an edited preset is Custom | Fine control without impossible combinations                |
| Safety             | Nobody can give more than they have; only the owner makes admins or gives All PGs; nobody edits themselves or the owner         | No one can promote themselves                               |
| Checked everywhere | The server checks every route against the switch for that PG; a test walks all routes; no access = 404, missing switch = 403    | Hiding a button is not security                             |
| Invites            | 48-hour link sent on WhatsApp; only a hash is stored; one use; can be cancelled or re-sent; the person sets their own password  | No passwords travel by chat                                 |
| All PGs            | Looking only; totals are the sum of each PG's own figures; money only from PGs where the person may see reports; offline copy   | Nothing can be saved in the wrong PG                        |
| Search             | Name or mobile across every PG the person may see tenants in                                                                    | "Which PG is Rahul in?"                                     |
| Archive            | Only with no tenants staying and no money owed or held; read-only; can be restored; never deleted                               | Money and tenant data are never lost                        |
| Copy settings      | New PG can copy notice, agreement, billing rules and facilities from another; never UPI, rooms, tenants or money                | Fast second PG without mixing data                          |
| Founder panel      | Separate login from env vars, separate cookie; counts only (no tenant names, mobiles or payments); no "log in as customer"      | Privacy of tenants; the founder can't see what they needn't |
| Plans              | Trial (30 days) → Paying or Paused; Paused = can see everything, change nothing; every founder change in an append-only log     | Stopping service never deletes or hides data                |

## 2026-12-06 — Foreign numbers, second numbers, problem alerts

| Topic             | Decision                                                                                                                             | Why                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| Foreign numbers   | Tenants, guardians, emergency contacts and visitors may have any country's number; without + it is Indian, as before                 | Foreign students and workers; nothing changes for the usual case |
| Country detection | The country shows while typing (from the + code); the server checks every number with libphonenumber; stored as +countrycode…        | Fewer wrong numbers; WhatsApp links work for every country       |
| Small app         | The app carries only a 3 KB table of country codes, not the 40 KB library; a test keeps the table equal to the library               | Fast on 4G                                                       |
| Sign-in numbers   | Owners and staff still sign in with an Indian mobile                                                                                 | Simple, and matches OTP later                                    |
| Second number     | Owners and staff may add a second number (any country), never the same as the main one, never used for signing in                    | Reach someone when their main phone is off                       |
| Problems          | Every unexpected server or browser error is kept and grouped (count, first and last time); founder panel → Problems; mark fixed      | Know about bugs before customers call                            |
| Privacy           | No request bodies; long numbers, e-mails and ids removed from messages                                                               | Tenant data never leaves the app in an alert                     |
| Alerts            | `ALERT_WEBHOOK_URL` (Discord, Slack or Telegram): once per problem per hour, again at once if a fixed one comes back, max 20 an hour | Useful, never spammy; works even when the database is down       |

## 2026-12-06 — Founder admin: subscriptions, people, passwords, notices

| Topic        | Decision                                                                                                                                                                                                      | Why                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Subscription | Each customer has a price per month and a "paid until" date; Monthly income = sum of prices of Paying customers                                                                                               | See income and who owes at a glance                            |
| Payments     | Founder records payments (amount, months, date, method, UTR); months move "paid until" forward from its end (or today if it ran out) and set Paying; append-only, a refund is a negative entry with no months | Money is never silently changed or deleted                     |
| Overdue      | Overdue / due soon (7 days) is only a flag and a banner for the owner; the app never locks itself; the founder pauses by hand                                                                                 | A late UPI should not stop a PG's work                         |
| Passwords    | Never shown or readable (stored as hashes); the founder sets a new one, every session of that person ends, open invite links stop, the change is logged (not the password)                                    | Security; the forgotten-password case still solved in a minute |
| People       | One list of everyone who signs in, across all customers, searchable by name, business or mobile; tenants never listed                                                                                         | Support calls: find who is calling                             |
| Notices      | Founder → all customers, 1–60 days, normal or important; can be taken down early; each person can hide one once read                                                                                          | Tell everyone about maintenance or new features                |
| Occupancy    | Filled beds ÷ beds, per PG, per customer and in total                                                                                                                                                         | How customers are doing                                        |

## 2026-12-06 — Services once per PG (food, laundry, electricity, parking, Wi-Fi, custom)

| Topic           | Decision                                                                                                                                                                                                                                       | Why                                                    |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Per PG          | Each service is Not offered / Included in rent / Charged ₹X a month (electricity: sub-meter per room / fixed ₹X per bed / included); set right after sign-up ("What does your PG offer?", can be skipped) and in Settings → Services           | Staff no longer type food and laundry for every tenant |
| Tenants         | Every tenant follows the PG; the bill works the amounts out when it is made                                                                                                                                                                    | One change reaches everyone                            |
| Exceptions      | Per tenant only where needed: "doesn't take it" or "a different amount", with a reason; ended, never deleted; need the rent right (owner/manager)                                                                                              | Real life has exceptions; history kept                 |
| Timing          | A change counts from the next bill; bills already made are frozen                                                                                                                                                                              | Money never changes behind anyone's back               |
| Not offered     | No bill line, hidden on tenant screens, exceptions refused; turning a service off is refused while current tenants have their own amount (names listed)                                                                                        | Part 5.3 / 5.4                                         |
| Electricity     | Rooms follow the PG unless a room has its own setting; meter electricity has no per-tenant amount (it is shared by reading)                                                                                                                    | Rooms still differ in real PGs                         |
| Own services    | Up to 10 per PG (housekeeping, gym…); "stop" keeps them in history                                                                                                                                                                             | Custom charges without code changes                    |
| Moving old data | PG price = what most current tenants paid; anyone different (current, left or cancelled) keeps their exact amount as an exception; old tenant columns kept untouched; the migration checks every tenant and room and refuses on any difference | Nothing lost, every bill identical                     |

## 2026-12-07 — Services: the full 5.2a

- **Modes per PG service:** not offered · included in rent (shows a ₹0 "— included in rent" line) ·
  charged to everyone · charged, tenant chooses (`optin`; asked at move-in, pre-ticked by the PG
  default; a tenant who never answered follows that default). Electricity: included · sub-meter ·
  fixed per bed. Food can have plans (veg / non-veg…) with a default plan. Housekeeping is built in.
- **One rule decides each charge** (`tenantCharge` in `apps/api/src/services.js`): PG mode → tenant
  exception → tenant choice. Billing, settlement, previews and screens all use it.
- **No rate at sign-up.** "Charged" may be saved without a rate; bills and settlements for anyone who
  would pay it are refused with "Set the Food rate in Settings → Services first" (409 RATE_NOT_SET).
- **From a month.** A PG change is stored in `property_service_changes` from a month not billed yet
  (default: the first open month); earlier months keep their setting. Tenant exceptions and choices
  run from a month to a month. Rescheduling cancels rows, never deletes them. Electricity changes
  still count from the next bill made, because rooms carry the setting and meter bills look back.
- **Exceptions need a reason** (own amount, doesn't take it). A tenant's own choice in "tenant
  chooses" mode is not an exception and needs no reason.
- **Preview before saving** ("From January 2027: adds ₹3,000 a month for 87 tenants; 4 tenants with
  exceptions are not changed") and **bulk on/off** from the Tenants list (Select).
- **Not built yet:** laundry "pay per use" (needs laundry orders, Part 2 B) and the feature checklist
  (5.1, 5.3–5.6).

## 2026-12-21 — Staging would not start: migration 0015 fixed in place

**What happened.** Every staging deploy since 6 December failed its health check; the old version
kept running. The log said: `Migration 0015_pg_services failed and was rolled back: type of
parameter 20 (paise) does not match that when preparing the plan (bigint)`.

**Why.** 0015 moves each PG's electricity setting over in a loop. For a PG with rooms the setting
came from the rooms table (type `paise`); for a PG with no rooms yet it was a `NULL::BIGINT`.
PostgreSQL refuses a loop whose values change type, so a PG with no rooms listed before a PG with
rooms stopped the whole migration. Production started because its PGs were in a different order.

**The fix.** That one value is now `NULL::paise`. Normally an applied migration is never edited
(the runner refuses a changed file). Here no new migration can help, because 0015 itself is what
fails. So the runner accepts 0015's earlier checksum by name (`FIXED_IN_PLACE` in
`apps/api/src/db/migrate.js`): where the old text ran, it did exactly what the new text does; where
it failed, it was rolled back and changed nothing. Every other migration stays locked, and a test
checks that.

**Tests.** The exact failing order (no-rooms PG, PG with rooms, no-rooms PG) is now an upgrade
test; it failed with the staging error before the fix.

## 2026-12-21 — Production was slow: database far from the app

Railway's request log showed the health check (one tiny query) taking a median 1.8 s on
production and 0.03 s on staging. Production's app runs in Singapore, its database in US East.
Each idle connection also closed after 30 s, and the app is checked every 30 s, so most requests
first opened a new connection across the Pacific (several round trips).

- Code: one connection now always stays open (`min: 1`, TCP keep-alive), with a test.
- The real cure is the database in the same region as the app: `docs/go-live.md` step 1 now says
  so. Production gets a fresh database anyway (the old password was shared in a chat).

## 2026-12-23 — Tenant app in its own repo

The tenant app (what tenants use on their phone) lives in **amitairan13-ai/apka-pg-tenant**, so the
owner app's code stays uncluttered. That repo is only screens plus a tiny server that forwards
`/api/tenant/*` here. All rules (own data only, no money writes, read-only for 90 days after moving
out, limits, photos) live in this API and its tests (`apps/api/test/tenant-app.test.js`), so the
tenant app can't get around them. Sign-in is a personal link from the owner plus the last 4 digits
of the tenant's mobile; only hashes are stored, and switching the link off signs the phone out.
