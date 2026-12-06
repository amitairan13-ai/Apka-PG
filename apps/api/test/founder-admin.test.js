// The founder panel's admin tools: what each customer pays, payments received (kept for ever),
// a new password for a customer who forgot theirs, everyone who signs in, and announcements.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { agent, newMobile, PASSWORD, signUpOwner, startTestApp } from './helpers.js';
import { ensureFounder } from '../src/routes/founder.js';
import { addDays, addMonths, todayIndia } from '../src/dates.js';

let s;
const F_MOBILE = '9876500012';
const F_PASS = 'Founder#Pass2026';
before(async () => {
  s = await startTestApp();
  await ensureFounder(s.pool, { mobile: `+91${F_MOBILE}`, password: F_PASS, name: 'Amit' });
});
after(async () => s.stop());

async function founder() {
  const f = agent(s.base);
  const r = await f.post('/founder/login', { mobile: F_MOBILE, password: F_PASS });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return f;
}

async function accountOf(f, o) {
  const list = await f.get('/founder/accounts');
  assert.equal(list.status, 200, JSON.stringify(list.body));
  return list.body.accounts.find((a) => a.owner_mobile === `+91${o.mobile}`);
}

const pay = (over = {}) => ({ amount: 99900, months: 1, paid_on: todayIndia(), method: 'upi', ...over });

test('payments: move "paid until" forward, make the plan Paying, and are never changed', async () => {
  const o = await signUpOwner(s.base);
  const f = await founder();
  const { id } = await accountOf(f, o);
  const today = todayIndia();

  const one = await f.post(`/founder/accounts/${id}/payments`, pay({ reference: 'UTR123' }));
  assert.equal(one.status, 201, JSON.stringify(one.body));
  const first = addMonths(addDays(today, -1), 1);
  assert.equal(one.body.paid_until, first, 'a first payment covers a month from today');

  const three = await f.post(`/founder/accounts/${id}/payments`, pay({ amount: 299700, months: 3 }));
  assert.equal(three.body.paid_until, addMonths(first, 3), 'the next one adds on to the end, not today');

  const a = (await f.get(`/founder/accounts/${id}`)).body;
  assert.equal(a.plan, 'paying');
  assert.equal(a.paid_until, addMonths(first, 3));
  assert.equal(a.paid_status, 'ok');
  assert.deepEqual(
    a.payments.map((p) => [p.amount, p.months]),
    [
      [299700, 3],
      [99900, 1],
    ],
  );
  assert.equal(a.payments[1].reference, 'UTR123');
  assert.deepEqual(
    a.log.map((l) => l.action),
    ['payment', 'payment'],
  );

  // A refund is a negative entry with no months; it can't stretch the paid period.
  assert.equal((await f.post(`/founder/accounts/${id}/payments`, pay({ amount: -99900 }))).status, 400);
  const refund = await f.post(`/founder/accounts/${id}/payments`, pay({ amount: -99900, months: 0 }));
  assert.equal(refund.status, 201);
  assert.equal(refund.body.paid_until, addMonths(first, 3), 'a refund leaves the paid period alone');

  for (const bad of [
    pay({ amount: 0 }),
    pay({ paid_on: addDays(today, 1) }),
    pay({ paid_on: '2026-02-30' }),
    pay({ method: 'cheque' }),
    pay({ months: 37 }),
    pay({ amount: 99.5 }),
  ])
    assert.equal((await f.post(`/founder/accounts/${id}/payments`, bad)).status, 400, JSON.stringify(bad));

  await assert.rejects(s.pool.query('DELETE FROM founder_payments'), /can't be changed or deleted/);
  await assert.rejects(s.pool.query('UPDATE founder_payments SET amount = 1'), /can't be changed or deleted/);
  assert.equal(
    (await o.a.post(`/founder/accounts/${id}/payments`, pay())).status,
    401,
    'a customer can’t record payments',
  );
  assert.equal(
    (await f.post('/founder/accounts/00000000-0000-4000-8000-000000000000/payments', pay())).status,
    404,
  );

  // The owner sees until when they have paid; the date is the founder's to correct.
  assert.equal((await o.a.get('/auth/me')).body.account.paid_until, addMonths(first, 3));
});

test('subscription: price, overdue and due-soon flags, monthly income', async () => {
  const o = await signUpOwner(s.base);
  const f = await founder();
  const { id } = await accountOf(f, o);
  const before = (await f.get('/founder/accounts')).body.totals;

  const p = await f.patch(`/founder/accounts/${id}`, { plan: 'paying', price_per_month: 149900 });
  assert.equal(p.status, 200);
  assert.equal(p.body.price_per_month, 149900);
  assert.equal(p.body.paid_status, null, 'no date yet: nothing to flag');

  // Saving the same price again changes nothing and logs nothing.
  await f.patch(`/founder/accounts/${id}`, { price_per_month: 149900 });

  const yesterday = addDays(todayIndia(), -1);
  assert.equal(
    (await f.patch(`/founder/accounts/${id}`, { paid_until: yesterday })).body.paid_status,
    'overdue',
  );
  const t = (await f.get('/founder/accounts')).body.totals;
  assert.equal(t.overdue, before.overdue + 1);
  assert.equal(t.mrr, before.mrr + 149900);

  const soon = addDays(todayIndia(), 5);
  assert.equal((await f.patch(`/founder/accounts/${id}`, { paid_until: soon })).body.paid_status, 'due_soon');
  assert.equal(
    (await f.patch(`/founder/accounts/${id}`, { price_per_month: null })).body.price_per_month,
    null,
  );
  assert.equal((await f.patch(`/founder/accounts/${id}`, { paid_until: '2026-13-01' })).status, 400);
  assert.equal((await f.patch(`/founder/accounts/${id}`, { price_per_month: -1 })).status, 400);

  const log = (await f.get(`/founder/accounts/${id}`)).body.log.map((l) => l.action);
  assert.deepEqual(log, ['price', 'paid_until', 'paid_until', 'price', 'plan']);

  // Overdue is only a flag: the customer keeps working until the founder pauses them.
  await f.patch(`/founder/accounts/${id}`, { paid_until: yesterday });
  assert.equal((await o.a.patch(`/properties/${o.propertyId}`, { city: 'Goa' })).status, 200);
});

test('set a new password: old one stops, sessions end, never another customer’s person', async () => {
  const o = await signUpOwner(s.base);
  const other = await signUpOwner(s.base);
  const f = await founder();
  const { id } = await accountOf(f, o);
  const acc = (await f.get(`/founder/accounts/${id}`)).body;
  const owner = acc.team.find((u) => u.role === 'owner');
  assert.equal(owner.name, 'Ravi Owner');
  assert.ok(!JSON.stringify(acc.team).includes('password'), 'passwords are never shown');

  const otherId = (await accountOf(f, other)).id;
  assert.equal(
    (
      await f.post(`/founder/accounts/${otherId}/users/${owner.id}/password`, {
        new_password: 'Fresh#Pass2026',
      })
    ).status,
    404,
    'a person is only found in their own account',
  );
  assert.equal(
    (await f.post(`/founder/accounts/${id}/users/${owner.id}/password`, { new_password: 'short' })).status,
    400,
  );

  const r = await f.post(`/founder/accounts/${id}/users/${owner.id}/password`, {
    new_password: 'Fresh#Pass2026',
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.sessions_ended >= 1);
  assert.equal((await o.a.get('/auth/me')).status, 401, 'signed out everywhere');
  assert.equal(
    (await agent(s.base).post('/auth/login', { mobile: o.mobile, password: PASSWORD })).status,
    401,
    'the old password no longer works',
  );
  assert.equal(
    (await agent(s.base).post('/auth/login', { mobile: o.mobile, password: 'Fresh#Pass2026' })).status,
    200,
  );
  assert.equal((await other.a.get('/auth/me')).status, 200, 'the other customer is untouched');
  const log = (await f.get(`/founder/accounts/${id}`)).body.log;
  assert.equal(log[0].action, 'password_set');
  assert.ok(!JSON.stringify(log).includes('Fresh#'), 'the new password is not logged');
  assert.equal(
    (await o.a.post(`/founder/accounts/${id}/users/${owner.id}/password`, { new_password: 'Fresh#Pass2026' }))
      .status,
    401,
  );
});

test('people: everyone who signs in, searchable; wildcards are plain text', async () => {
  const o = await signUpOwner(s.base, { pg_name: `Zebra Lodge ${newMobile()}` });
  const f = await founder();
  const all = (await f.get('/founder/users')).body.users;
  assert.ok(all.some((u) => u.mobile === `+91${o.mobile}`));
  const byBiz = (await f.get('/founder/users?q=zebra')).body.users;
  assert.ok(byBiz.length >= 1 && byBiz.every((u) => /zebra/i.test(u.business_name) || /zebra/i.test(u.name)));
  const byMobile = (await f.get(`/founder/users?q=${o.mobile.slice(-6)}`)).body.users;
  assert.equal(byMobile[0].mobile, `+91${o.mobile}`);
  assert.equal((await f.get('/founder/users?q=%25')).body.users.length, 0, '% matches only a real %');
  assert.ok(!JSON.stringify(all).includes('password'));
  assert.equal((await o.a.get('/founder/users')).status, 401);
});

test('notices: shown in every customer’s app until they end or are taken down', async () => {
  const o = await signUpOwner(s.base);
  const f = await founder();
  const bad = await f.post('/founder/notices', { title: 'Hi', body: 'x', days: 7 });
  assert.equal(bad.status, 400);
  assert.equal((await f.post('/founder/notices', { title: 'Hello', body: 'x', days: 61 })).status, 400);
  assert.equal((await o.a.post('/founder/notices', { title: 'Hello', body: 'x', days: 1 })).status, 401);

  const n = await f.post('/founder/notices', {
    title: 'Planned maintenance',
    body: 'Sunday 2–3 am. Your data is safe.',
    level: 'important',
    days: 3,
  });
  assert.equal(n.status, 201, JSON.stringify(n.body));
  const seen = (await o.a.get('/auth/me')).body.announcements;
  assert.ok(seen.some((x) => x.id === n.body.id && x.level === 'important'));
  assert.ok((await f.get('/founder/notices')).body.notices.find((x) => x.id === n.body.id).live);

  assert.equal((await f.post(`/founder/notices/${n.body.id}/end`)).status, 200);
  assert.equal((await f.post(`/founder/notices/${n.body.id}/end`)).status, 200, 'twice is fine');
  assert.ok(!(await o.a.get('/auth/me')).body.announcements.some((x) => x.id === n.body.id));
  assert.equal((await f.get('/founder/notices')).body.notices.find((x) => x.id === n.body.id).live, false);
  const ended = await s.pool.query(
    "SELECT count(*)::int AS n FROM founder_log WHERE action = 'notice_ended' AND detail->>'notice_id' = $1",
    [n.body.id],
  );
  assert.equal(ended.rows[0].n, 1, 'taken down once, logged once');
  assert.equal((await f.post('/founder/notices/00000000-0000-4000-8000-000000000000/end')).status, 404);
});

test('occupancy: per customer and in total', async () => {
  const o = await signUpOwner(s.base);
  const pg = `/properties/${o.propertyId}`;
  const floor = (await o.a.post(`${pg}/floors`, { name: 'G' })).body.id;
  const room = await o.a.post(`${pg}/rooms`, {
    floor_id: floor,
    room_nos: ['1'],
    sharing: 4,
    ac: false,
    balcony: false,
    attached_bath: false,
    rent_per_bed: 500000,
    elec_mode: 'none',
  });
  const t = await o.a.post(`${pg}/tenants`, {
    name: 'One Tenant',
    mobile: newMobile(),
    move_in: todayIndia(),
    bed_id: room.body.rooms[0].beds[0].id,
    deposit_agreed: 0,
  });
  assert.equal(t.status, 201);
  const f = await founder();
  const a = await accountOf(f, o);
  assert.equal(a.occupancy, 25);
  assert.equal((await f.get(`/founder/accounts/${a.id}`)).body.occupancy, 25);
});
