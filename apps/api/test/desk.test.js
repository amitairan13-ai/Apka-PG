// Milestone 7: dues & reminders, front desk, expenses, reports, Home summary, activity log.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, addMonths, todayIndia } from '../src/dates.js';
import { reminderText, summarise } from '../src/routes/dues.js';
import { agent, newMobile, PASSWORD, signUpOwner, startTestApp } from './helpers.js';

let s;
before(async () => {
  s = await startTestApp();
});
after(async () => s.stop());

const today = todayIndia();
const ym = (n) => addMonths(`${today.slice(0, 7)}-01`, n).slice(0, 7);
let keyNo = 0;
const key = () => `desk-key-${Date.now()}-${++keyNo}`.padEnd(20, 'x');

async function setup() {
  const o = await signUpOwner(s.base, { pg_name: `Om Sai PG ${newMobile()}` });
  const base = `/properties/${o.propertyId}`;
  await o.a.patch(base, { first_bill_month: ym(-1), upi_id: 'omsai@okaxis' });
  const floor = (await o.a.post(`${base}/floors`, { name: 'Ground' })).body.id;
  const rooms = (
    await o.a.post(`${base}/rooms`, {
      floor_id: floor,
      room_nos: ['101', '102'],
      sharing: 2,
      ac: true,
      balcony: false,
      attached_bath: true,
      rent_per_bed: 800000,
      elec_mode: 'none',
    })
  ).body.rooms;
  const beds = rooms.flatMap((r) => r.beds.map((b) => b.id));
  const tenant = async (name, bed, move_in, extra = {}) => {
    const x = await o.a.post(`${base}/tenants`, {
      name,
      mobile: newMobile(),
      bed_id: beds[bed],
      move_in,
      ...extra,
    });
    assert.equal(x.status, 201, JSON.stringify(x.body));
    return x.body;
  };
  const pay = (t, type, amount, extra = {}) =>
    o.a.post(`${base}/tenants/${t.id}/entries`, {
      type,
      amount,
      mode: ['payment', 'deposit'].includes(type) ? 'cash' : undefined,
      date: today,
      idempotency_key: key(),
      ...extra,
    });
  const staff = async (role) => {
    const mobile = newMobile();
    const r = await o.a.post('/staff', {
      name: `${role} ${mobile.slice(-3)}`,
      mobile,
      role,
      password: PASSWORD,
      property_ids: [o.propertyId],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const a = agent(s.base);
    await a.post('/auth/login', { mobile, password: PASSWORD });
    return { a, id: r.body.id };
  };
  return { ...o, base, rooms, beds, tenant, pay, staff };
}

// ── Plain functions ──────────────────────────────────────────────────────
test('reminder text: first name, PG, amount, bed, UPI ID; no UPI line when the PG has none', () => {
  assert.equal(
    reminderText({
      name: 'Priya Nair',
      pgName: 'Om Sai PG',
      amount: 1250050,
      bed: '101-1',
      upi: 'omsai@okaxis',
    }),
    'Hi Priya, this is Om Sai PG. Your pending amount is ₹12,500.5 for bed 101-1. Please pay by UPI to omsai@okaxis and share the screenshot. Thank you.',
  );
  assert.equal(
    reminderText({ name: '  Anil ', pgName: 'X', amount: 800000, bed: null, upi: null }),
    'Hi Anil, this is X. Your pending amount is ₹8,000. Please pay and share the screenshot. Thank you.',
  );
});

test('activity details: only safe, short fields; ids and odd values dropped', () => {
  assert.deepEqual(
    summarise({
      name: 'A',
      tenant_id: 'uuid',
      password: 'x',
      amount: 5,
      room_nos: ['1', '2'],
      text: 'x'.repeat(500),
      was: { a: 1 },
    }),
    { name: 'A', amount: 5, room_nos: '1, 2', text: 'x'.repeat(120) },
  );
  assert.deepEqual(summarise(null), {});
});

// ── Dues & reminders ─────────────────────────────────────────────────────
test('dues: oldest due first, days late, past grace; reminders recorded once per tap; paperwork listed', async () => {
  const g = await setup();
  const A = await g.tenant('Anil Kumar', 0, `${ym(-1)}-01`);
  const B = await g.tenant('Bina Shah', 1, `${ym(-1)}-01`, { kyc_status: 'verified' });
  const C = await g.tenant('Chetan Rao', 2, `${ym(-1)}-01`);
  // Old dues for Anil (opening, already late), a bill made today for Bina, Chetan pays in full.
  assert.equal(
    (await g.pay(A, 'opening_dues', 500000, { date: addDays(today, -40), note: 'Old dues' })).status,
    201,
  );
  assert.equal((await g.pay(B, 'charge', 300000, { note: 'Cupboard key' })).status, 201);
  assert.equal((await g.pay(C, 'charge', 100000, { note: 'Key' })).status, 201);
  assert.equal((await g.pay(C, 'payment', 100000)).status, 201);

  const d = (await g.a.get(`${g.base}/dues`)).body;
  assert.deepEqual(
    d.tenants.map((t) => t.name),
    ['Anil Kumar', 'Bina Shah'],
    'oldest due first; Chetan has paid',
  );
  assert.equal(d.totals.outstanding, 800000);
  assert.equal(d.totals.count, 2);
  assert.equal(d.totals.past_grace, 1, 'opening dues are late at once; today’s charge is not');
  assert.equal(d.tenants[0].days_late, 40);
  assert.equal(d.tenants[0].oldest_due, addDays(today, -40));
  assert.equal(d.tenants[1].days_late, 0);
  assert.match(
    d.tenants[0].reminder_text,
    /Hi Anil, .* ₹5,000 for bed 101-1\. Please pay by UPI to omsai@okaxis/,
  );
  assert.equal(d.tenants[0].last_reminded_at, null);
  assert.deepEqual(
    d.paperwork.map((t) => t.name).sort(),
    ['Anil Kumar', 'Bina Shah', 'Chetan Rao'],
    'police verification and agreements are pending for all',
  );

  // Mark reminded: once, even on a double tap; a caretaker may; nothing due → refused.
  const r1 = await g.a.post(`${g.base}/tenants/${A.id}/reminded`, {});
  assert.equal(r1.status, 201);
  assert.equal(r1.body.amount, 500000);
  const r2 = await g.a.post(`${g.base}/tenants/${A.id}/reminded`, {});
  assert.equal(r2.status, 200, 'second tap within a minute: the same reminder');
  assert.equal(r2.body.repeat, true);
  const care = await g.staff('caretaker');
  assert.equal((await care.a.post(`${g.base}/tenants/${B.id}/reminded`, {})).status, 201);
  const none = await g.a.post(`${g.base}/tenants/${C.id}/reminded`, {});
  assert.equal(none.status, 409);
  assert.match(none.body.error, /nothing to pay/);
  const { rows } = await s.pool.query('SELECT count(*)::int AS n FROM reminders WHERE property_id = $1', [
    g.propertyId,
  ]);
  assert.equal(rows[0].n, 2);
  const after = (await g.a.get(`${g.base}/dues`)).body;
  assert.ok(after.tenants[0].last_reminded_at);
  // Reminders can't be changed or deleted.
  await assert.rejects(
    s.pool.query('DELETE FROM reminders WHERE property_id = $1', [g.propertyId]),
    /can't be changed/,
  );
});

// ── Complaints ───────────────────────────────────────────────────────────
test('complaints: open → in progress → resolved, never backwards; assign only to this PG’s staff', async () => {
  const g = await setup();
  const t = await g.tenant('Imran', 0, today);
  const mgr = await g.staff('manager');
  const other = await signUpOwner(s.base);
  const mk = await g.a.post(`${g.base}/complaints`, {
    category: 'wifi',
    description: '  Wi-Fi drops   every evening ',
    room_id: g.rooms[0].id,
    tenant_id: t.id,
    assignee_id: mgr.id,
  });
  assert.equal(mk.status, 201, JSON.stringify(mk.body));
  assert.equal(mk.body.description, 'Wi-Fi drops every evening');
  assert.equal(mk.body.status, 'open');
  assert.equal(mk.body.room.room_no, '101');
  assert.equal(mk.body.assignee.id, mgr.id);
  const id = mk.body.id;

  for (const [body, field] of [
    [{ category: 'wifi', description: 'x' }, 'description'],
    [{ category: 'rats', description: 'Rats in kitchen' }, 'category'],
    [{ category: 'other', description: 'Hello', room_id: g.beds[0] }, 'room_id'],
    [{ category: 'other', description: 'Hello', assignee_id: other.profile.user.id }, 'assignee_id'],
  ]) {
    const r = await g.a.post(`${g.base}/complaints`, body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.ok(JSON.stringify(r.body).includes(field), field);
  }

  const stale = await g.a.post(`${g.base}/complaints/${id}/status`, { version: 99, status: 'in_progress' });
  assert.equal(stale.status, 409);
  const start = await mgr.a.post(`${g.base}/complaints/${id}/status`, { version: 1, status: 'in_progress' });
  assert.equal(start.status, 200);
  assert.ok(start.body.started_at);
  const reassign = await g.a.post(`${g.base}/complaints/${id}/assign`, { version: 2, assignee_id: null });
  assert.equal(reassign.status, 200);
  assert.equal(reassign.body.assignee, null);
  const done = await g.a.post(`${g.base}/complaints/${id}/status`, { version: 3, status: 'resolved' });
  assert.equal(done.status, 200);
  assert.ok(done.body.resolved_at);
  const again = await g.a.post(`${g.base}/complaints/${id}/status`, { version: 4, status: 'in_progress' });
  assert.equal(again.status, 409);
  // The database refuses going back, editing what was reported, or deleting.
  await assert.rejects(
    s.pool.query(`UPDATE complaints SET status = 'open' WHERE id = $1`, [id]),
    /only moves forward/,
  );
  await assert.rejects(
    s.pool.query(`UPDATE complaints SET description = 'changed' WHERE id = $1`, [id]),
    /only moves forward/,
  );
  await assert.rejects(s.pool.query('DELETE FROM complaints WHERE id = $1', [id]), /can't be deleted/);

  const desk = (await g.a.get(`${g.base}/desk`)).body;
  assert.equal(desk.complaints.length, 1);
  assert.equal(desk.complaints[0].status, 'resolved');
  assert.ok(desk.staff.some((u) => u.id === mgr.id));
  // Another owner can't see or touch it.
  assert.equal((await other.a.get(`${g.base}/desk`)).status, 404);
  assert.equal(
    (
      await other.a.post(`/properties/${other.propertyId}/complaints/${id}/status`, {
        version: 4,
        status: 'resolved',
      })
    ).status,
    404,
  );
});

// ── Visitors and the notice board ────────────────────────────────────────
test('visitors: in, out once (a double tap is fine); notices: post, take down (kept, hidden)', async () => {
  const g = await setup();
  const t = await g.tenant('Aarav', 0, today);
  const care = await g.staff('caretaker');
  const v = await care.a.post(`${g.base}/visitors`, {
    name: 'Rohan (friend)',
    mobile: '98220 00022',
    tenant_id: t.id,
  });
  assert.equal(v.status, 201, JSON.stringify(v.body));
  assert.equal(v.body.mobile, '+919822000022');
  assert.equal(
    (await care.a.post(`${g.base}/visitors`, { name: 'R', mobile: '' })).status,
    400,
    'name too short',
  );
  assert.equal((await care.a.post(`${g.base}/visitors`, { name: 'Rohan', mobile: '12345' })).status, 400);
  const out1 = await care.a.post(`${g.base}/visitors/${v.body.id}/out`, {});
  assert.equal(out1.status, 200);
  const out2 = await care.a.post(`${g.base}/visitors/${v.body.id}/out`, {});
  assert.equal(out2.status, 200);
  assert.equal(out2.body.out_at, out1.body.out_at, 'the first sign-out time stays');
  await assert.rejects(
    s.pool.query(`UPDATE visitors SET name = 'X' WHERE id = $1`, [v.body.id]),
    /can't be changed/,
  );

  const n = await care.a.post(`${g.base}/notices`, { text: 'Water off on Sunday, 10 am to 1 pm.' });
  assert.equal(n.status, 201);
  let desk = (await g.a.get(`${g.base}/desk`)).body;
  assert.equal(desk.notices.length, 1);
  assert.equal(desk.visitors[0].out_at, out1.body.out_at);
  assert.equal((await g.a.get(`${g.base}/overview`)).body.notice.body, 'Water off on Sunday, 10 am to 1 pm.');
  assert.equal((await g.a.post(`${g.base}/notices/${n.body.id}/remove`, {})).status, 200);
  assert.equal((await g.a.post(`${g.base}/notices/${n.body.id}/remove`, {})).status, 200, 'twice is fine');
  desk = (await g.a.get(`${g.base}/desk`)).body;
  assert.equal(desk.notices.length, 0);
  const { rows } = await s.pool.query('SELECT removed_at FROM board_notices WHERE id = $1', [n.body.id]);
  assert.ok(rows[0].removed_at, 'kept, not deleted');
});

// ── Expenses ─────────────────────────────────────────────────────────────
test('expenses: add (a repeat tap saves once), void with a reason (kept), caretakers can’t, dates checked', async () => {
  const g = await setup();
  const t = await g.tenant('Anil', 0, `${ym(-1)}-01`);
  await g.pay(t, 'opening_dues', 900000, { date: addDays(today, -1), note: 'Old' });
  await g.pay(t, 'payment', 900000);
  const k = key();
  const body = {
    date: today,
    category: 'food',
    amount: 1250000,
    note: 'Vegetables and rice',
    mode: 'upi',
    idempotency_key: k,
  };
  const a = await g.a.post(`${g.base}/expenses`, body);
  assert.equal(a.status, 201, JSON.stringify(a.body));
  const again = await g.a.post(`${g.base}/expenses`, body);
  assert.equal(again.status, 200);
  assert.equal(again.body.id, a.body.id);
  assert.equal(
    (await g.a.post(`${g.base}/expenses`, { ...body, amount: 1 })).status,
    409,
    'same key, other details',
  );
  const b = await g.a.post(`${g.base}/expenses`, {
    date: today,
    category: 'salary',
    amount: 1500000,
    idempotency_key: key(),
  });
  assert.equal(b.status, 201);
  for (const [x, why] of [
    [{ date: addDays(today, 1) }, 'future'],
    [{ date: addDays(today, -61) }, 'over 60 days back'],
    [{ amount: 0 }, 'zero'],
    [{ amount: 12.5 }, 'not whole paise'],
    [{ category: 'party' }, 'category'],
  ]) {
    const r = await g.a.post(`${g.base}/expenses`, {
      date: today,
      category: 'food',
      amount: 100,
      idempotency_key: key(),
      ...x,
    });
    assert.equal(r.status, 400, why);
  }
  const care = await g.staff('caretaker');
  assert.equal((await care.a.get(`${g.base}/expenses`)).status, 403);
  assert.equal((await care.a.post(`${g.base}/expenses`, { ...body, idempotency_key: key() })).status, 403);

  let list = (await g.a.get(`${g.base}/expenses`)).body;
  assert.equal(list.totals.spent, 2750000);
  assert.equal(list.totals.collected, 900000);
  assert.equal(list.totals.surplus, 900000 - 2750000);
  assert.deepEqual(
    list.by_category.map((x) => x.category),
    ['salary', 'food'],
  );
  assert.equal((await g.a.post(`${g.base}/expenses/${b.body.id}/void`, {})).status, 400, 'reason needed');
  const v = await g.a.post(`${g.base}/expenses/${b.body.id}/void`, { reason: 'Entered twice' });
  assert.equal(v.status, 200);
  assert.equal(v.body.voided.reason, 'Entered twice');
  assert.equal((await g.a.post(`${g.base}/expenses/${b.body.id}/void`, { reason: 'again' })).status, 409);
  list = (await g.a.get(`${g.base}/expenses`)).body;
  assert.equal(list.totals.spent, 1250000, 'a voided expense no longer counts');
  assert.equal(list.entries.length, 2, 'but it stays on the list');
  await assert.rejects(s.pool.query('UPDATE expenses SET amount = 1 WHERE id = $1', [a.body.id]), /void it/);
  await assert.rejects(s.pool.query('DELETE FROM expenses WHERE id = $1', [a.body.id]), /void it/);
  assert.equal((await g.a.get(`${g.base}/expenses?month=2026-13`)).status, 400);
  assert.equal((await g.a.get(`${g.base}/expenses?month=${ym(-3)}`)).body.entries.length, 0);
});

// ── Reports and Home ─────────────────────────────────────────────────────
test('reports: billed (cancelled bills left out), collected (reversals left out), P&L, modes, occupancy', async () => {
  const g = await setup();
  const A = await g.tenant('Anil', 0, `${ym(-1)}-01`, { deposit_agreed: 1000000 });
  const B = await g.tenant('Bina', 1, `${ym(-1)}-01`);
  await g.tenant('Chetan', 2, `${ym(1)}-10`); // booked for next month
  const gen = await g.a.post(`${g.base}/billing/${ym(0)}/generate`, {});
  assert.equal(gen.status, 201, JSON.stringify(gen.body));
  const accB = (await g.a.get(`${g.base}/tenants/${B.id}/account`)).body;
  const billB = accB.bills.find((x) => x.month === ym(0));
  const rowB = (await g.a.get(`${g.base}/invoices/${billB.id}`)).body.ledger_id;
  assert.equal((await g.a.post(`${g.base}/entries/${rowB}/reverse`, { reason: 'Wrong bill' })).status, 200);
  const p1 = await g.pay(A, 'payment', 500000, { mode: 'upi', reference: 'UTR 5501' });
  assert.equal(p1.status, 201, JSON.stringify(p1.body));
  const p2 = await g.pay(A, 'payment', 100000);
  await g.a.post(`${g.base}/entries/${p2.body.id}/reverse`, { reason: 'Typed twice' });
  assert.equal((await g.pay(A, 'deposit', 1000000)).status, 201);
  await g.a.post(`${g.base}/expenses`, {
    date: today,
    category: 'water',
    amount: 200000,
    idempotency_key: key(),
  });

  const r = (await g.a.get(`${g.base}/reports`)).body;
  assert.equal(r.month, ym(0));
  assert.equal(r.totals.billed, 800000, 'Bina’s cancelled bill is left out');
  assert.equal(r.totals.collected, 500000, 'the reversed ₹1,000 is left out; deposits are not rent');
  assert.equal(r.totals.expenses, 200000);
  assert.equal(r.totals.net_cash, 300000);
  assert.equal(r.totals.collection_rate, 63);
  assert.equal(r.months.length, 6);
  assert.equal(r.months.at(-1).billed, 800000);
  assert.deepEqual(r.pnl.income, [{ kind: 'rent', label: 'Rent', amount: 800000 }]);
  assert.equal(r.pnl.profit, 600000);
  assert.deepEqual(r.by_mode.upi, { rent: 500000, deposit: 0 });
  assert.deepEqual(r.by_mode.cash, { rent: 0, deposit: 1000000 });
  assert.deepEqual(
    r.occupancy.map(({ type, beds, occupied, booked, vacant }) => ({ type, beds, occupied, booked, vacant })),
    [{ type: 'AC · 2-sharing', beds: 4, occupied: 2, booked: 1, vacant: 1 }],
  );
  assert.equal(r.deposits.held, 1000000);
  assert.equal((await g.a.get(`${g.base}/reports?month=${ym(2)}`)).status, 400, 'no future months');

  const h = (await g.a.get(`${g.base}/overview`)).body;
  assert.deepEqual(h.beds, { total: 4, occupied: 2, booked: 1, vacant: 1, on_notice: 0, pct: 50 });
  assert.equal(h.money.collected, 500000);
  assert.equal(h.money.billed, 800000);
  assert.equal(h.money.outstanding, 300000);
  assert.equal(h.money.deposits_held, 1000000);
  assert.equal(h.top_dues[0].name, 'Anil');
  assert.deepEqual(
    h.coming_up.map((x) => [x.name, x.kind]),
    [['Chetan', 'moving_in']],
  );

  const mgr = await g.staff('manager');
  const care = await g.staff('caretaker');
  assert.equal((await mgr.a.get(`${g.base}/reports`)).status, 200);
  assert.equal((await care.a.get(`${g.base}/reports`)).status, 403);
  assert.equal((await care.a.get(`${g.base}/overview`)).status, 200);
});

// ── Activity log ─────────────────────────────────────────────────────────
test('activity: newest first, pages of 100, owner sees account entries, manager this PG only, caretaker none', async () => {
  const g = await setup();
  for (let i = 0; i < 105; i++) {
    const n = await g.a.post(`${g.base}/notices`, { text: `Notice number ${i}` });
    assert.equal(n.status, 201);
    if (i < 104) await g.a.post(`${g.base}/notices/${n.body.id}/remove`, {});
  }
  const p1 = (await g.a.get(`${g.base}/activity`)).body;
  assert.equal(p1.entries.length, 100);
  assert.equal(p1.entries[0].action, 'notice.post');
  assert.equal(p1.entries[0].detail.text, 'Notice number 104');
  assert.equal(p1.entries[0].who, 'Ravi Owner');
  assert.ok(p1.next);
  const p2 = (await g.a.get(`${g.base}/activity?before=${p1.next}`)).body;
  const ids = new Set([...p1.entries, ...p2.entries].map((e) => e.id));
  assert.equal(ids.size, p1.entries.length + p2.entries.length, 'no entry twice');
  const p3 = p2.next
    ? (await g.a.get(`${g.base}/activity?before=${p2.next}`)).body
    : { entries: [], next: null };
  assert.ok(
    [...p2.entries, ...p3.entries].some((e) => e.action === 'account.signup'),
    'owner sees account-wide entries',
  );
  assert.equal(p3.next, null);
  const mgr = await g.staff('manager');
  const m = (await mgr.a.get(`${g.base}/activity`)).body;
  assert.ok(m.entries.every((e) => e.action !== 'account.signup' && e.action !== 'staff.create'));
  const care = await g.staff('caretaker');
  assert.equal((await care.a.get(`${g.base}/activity`)).status, 403);
  assert.equal((await g.a.get(`${g.base}/activity?before=abc`)).status, 400);
  const other = await signUpOwner(s.base);
  assert.equal((await other.a.get(`${g.base}/activity`)).status, 404);
  const own = (await other.a.get(`/properties/${other.propertyId}/activity`)).body;
  assert.ok(
    own.entries.every((e) => !/Notice number/.test(e.detail.text || '')),
    'never another owner’s log',
  );
});
