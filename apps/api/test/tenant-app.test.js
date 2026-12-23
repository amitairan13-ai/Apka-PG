// The tenant app (brief Part 2 A, A4 safety rules): link sign-in, own data only, no money writes,
// read-only after moving out, limits, photos, requests the PG decides, the team's bell.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, todayIndia } from '../src/dates.js';
import { mobileHint, accessOf } from '../src/auth/tenantSessions.js';
import { appLinkText } from '../src/routes/tenantAppStaff.js';
import { agent, newMobile, PASSWORD, signUpOwner, startTestApp } from './helpers.js';

const APP = 'https://tenant.example.test';
let s;
before(async () => {
  s = await startTestApp({ TENANT_APP_URL: APP });
});
after(async () => s.stop());

const today = todayIndia();
// The smallest real JPEG and PNG headers the image check accepts.
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xdb]),
  Buffer.alloc(200, 1),
  Buffer.from([0xff, 0xd9]),
]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(200, 2),
]);

async function setup() {
  const o = await signUpOwner(s.base, { pg_name: `Shanti PG ${newMobile()}` });
  const base = `/properties/${o.propertyId}`;
  const floor = (await o.a.post(`${base}/floors`, { name: 'Ground' })).body.id;
  const rooms = (
    await o.a.post(`${base}/rooms`, {
      floor_id: floor,
      room_nos: ['101', '102'],
      sharing: 2,
      ac: false,
      balcony: false,
      attached_bath: true,
      rent_per_bed: 800000,
      elec_mode: 'none',
    })
  ).body.rooms;
  const beds = rooms.flatMap((r) => r.beds.map((b) => b.id));
  const tenant = async (name, bed, extra = {}) => {
    const mobile = newMobile();
    const x = await o.a.post(`${base}/tenants`, {
      name,
      mobile,
      bed_id: beds[bed],
      move_in: addDays(today, -40),
      notice_days: 30,
      ...extra,
    });
    assert.equal(x.status, 201, JSON.stringify(x.body));
    return { ...x.body, mobile };
  };
  const link = async (t) => {
    const r = await o.a.post(`${base}/tenants/${t.id}/app-link`, {});
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.url.split('/t/')[1];
  };
  const signIn = async (t, token) => {
    const a = agent(s.base);
    const r = await a.post('/tenant/auth/verify', { token, last4: t.mobile.slice(-4) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return a;
  };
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
    return a;
  };
  return { ...o, base, beds, tenant, link, signIn, staff };
}

/** Sends photo bytes as they are (the JSON agent would turn them into text). */
const upload = (a, path, bytes, type) =>
  fetch(`${s.base}/api${path}`, {
    method: 'POST',
    headers: { Cookie: a.cookie, 'Content-Type': type },
    body: bytes,
  });

const count = async (table, where = 'true', args = []) =>
  (await s.pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, args)).rows[0].n;

// ── Plain rules ──────────────────────────────────────────────────────────
test('mobile hint never shows the last 4 digits; WhatsApp text has first name, PG and link', () => {
  assert.equal(mobileHint('+919876543210'), '+91 98••••••••');
  assert.ok(!mobileHint('+919876543210').includes('3210'));
  assert.ok(!mobileHint('+447911123456').includes('3456'));
  const t = appLinkText({ tenantName: 'Anil Kumar', pgName: 'Shanti PG', url: 'https://x/t/abc' });
  assert.match(t, /^Hi Anil, this is Shanti PG\./);
  assert.match(t, /https:\/\/x\/t\/abc/);
});

test('who may use the app: current tenants; moved out ≤ 90 days read-only; then nobody; cancelled never', () => {
  assert.deepEqual(accessOf({ status: 'active' }, today), { readOnly: false });
  assert.deepEqual(accessOf({ status: 'left', move_out: addDays(today, -90) }, today), { readOnly: true });
  assert.equal(accessOf({ status: 'left', move_out: addDays(today, -91) }, today), null);
  assert.equal(accessOf({ status: 'cancelled' }, today), null);
});

// ── Sign-in with the link ────────────────────────────────────────────────
test('link sign-in: hint, wrong digits, 5 wrong tries lock the link, right digits sign in', async () => {
  const x = await setup();
  const anil = await x.tenant('Anil Kumar', 0);
  const token = await x.link(anil);
  assert.ok(/^[A-Za-z0-9_-]{43}$/.test(token));
  // Only a hash is kept.
  assert.equal(await count('tenant_app_links', 'token_hash = $1', [token]), 0);

  const a = agent(s.base);
  const st = await a.post('/tenant/auth/start', { token });
  assert.equal(st.status, 200);
  assert.equal(st.body.first_name, 'Anil');
  assert.ok(!JSON.stringify(st.body).includes(anil.mobile.slice(-4)));
  assert.equal((await a.post('/tenant/auth/start', { token: 'x'.repeat(43) })).status, 404);

  const wrong = anil.mobile.slice(-4) === '0000' ? '1111' : '0000';
  for (let i = 0; i < 4; i += 1)
    assert.equal((await a.post('/tenant/auth/verify', { token, last4: wrong })).status, 400);
  assert.equal((await a.post('/tenant/auth/verify', { token, last4: wrong })).status, 429);
  // Locked: even the right digits wait.
  const locked = await a.post('/tenant/auth/verify', { token, last4: anil.mobile.slice(-4) });
  assert.equal(locked.status, 429);
  assert.equal((await a.post('/tenant/auth/start', { token })).body.locked, true);
  // After the lock window it works (move the wrong tries back in time).
  await s.pool.query("UPDATE tenant_link_attempts SET created_at = created_at - interval '16 minutes'");
  const ok = await a.post('/tenant/auth/verify', { token, last4: anil.mobile.slice(-4) });
  assert.equal(ok.status, 200);
  assert.match(a.cookie, /^apka_tsid=/);
  const me = await a.get('/tenant/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.tenant.first_name, 'Anil');
  assert.equal(me.body.read_only, false);
  assert.equal(
    await count(
      'audit_log',
      "action = 'tenant_app.sign_in' AND role = 'tenant' AND detail->>'tenant_id' = $1",
      [anil.id],
    ),
    1,
  );
});

test('tenant and staff sign-ins never open each other’s routes', async () => {
  const x = await setup();
  const t = await x.tenant('Bina Rao', 0);
  const a = await x.signIn(t, await x.link(t));
  assert.equal((await a.get(`${x.base}/tenants`)).status, 401);
  assert.equal((await a.get('/alerts')).status, 401);
  assert.equal((await a.get('/auth/me')).status, 401);
  // The owner's own cookie means nothing in the tenant app.
  assert.equal((await x.a.get('/tenant/me')).status, 401);
  // Without a cookie: signed out.
  assert.equal((await agent(s.base).get('/tenant/bills')).status, 401);
});

test('a new link or switching it off signs out phones that used the old one', async () => {
  const x = await setup();
  const t = await x.tenant('Chetan Shah', 0);
  const first = await x.link(t);
  const phone = await x.signIn(t, first);
  assert.equal((await phone.get('/tenant/me')).status, 200);
  const status = await x.a.get(`${x.base}/tenants/${t.id}/app-link`);
  assert.equal(status.body.live, true);
  assert.equal(status.body.phones, 1);

  const second = await x.link(t);
  assert.equal((await phone.get('/tenant/me')).status, 401);
  assert.equal((await agent(s.base).post('/tenant/auth/start', { token: first })).status, 404);
  const phone2 = await x.signIn(t, second);
  assert.equal((await phone2.get('/tenant/me')).status, 200);

  assert.equal((await x.a.post(`${x.base}/tenants/${t.id}/app-link/off`, {})).status, 200);
  assert.equal((await phone2.get('/tenant/me')).status, 401);
  assert.equal((await x.a.get(`${x.base}/tenants/${t.id}/app-link`)).body.live, false);
  // Nothing deleted: both links are kept, switched off.
  assert.equal(await count('tenant_app_links', 'tenant_id = $1 AND revoked_at IS NOT NULL', [t.id]), 2);
});

test('another owner can’t send, see or switch off a tenant’s link', async () => {
  const x = await setup();
  const y = await setup();
  const t = await x.tenant('Deepa Iyer', 0);
  assert.equal((await y.a.post(`${x.base}/tenants/${t.id}/app-link`, {})).status, 404);
  assert.equal((await y.a.get(`${x.base}/tenants/${t.id}/app-link`)).status, 404);
  assert.equal((await y.a.post(`${x.base}/tenants/${t.id}/app-link/off`, {})).status, 404);
  // A cancelled booking gets no app.
  const booked = await x.tenant('Esha Booked', 1, { move_in: addDays(today, 5) });
  await s.pool.query(
    "UPDATE tenants SET status = 'cancelled', cancel_reason = 'Plans changed' WHERE id = $1",
    [booked.id],
  );
  assert.equal((await x.a.post(`${x.base}/tenants/${booked.id}/app-link`, {})).status, 409);
});

// ── Own data only, no money writes ───────────────────────────────────────
test('a tenant sees only their own bills, receipts, requests and photos', async () => {
  const x = await setup();
  const mine = await x.tenant('Esha Jain', 0);
  const other = await x.tenant('Farid Khan', 1);
  const pay = await x.a.post(`${x.base}/tenants/${other.id}/entries`, {
    type: 'payment',
    amount: 500000,
    mode: 'cash',
    date: today,
    idempotency_key: `ta-${Date.now()}`.padEnd(20, 'x'),
  });
  assert.equal(pay.status, 201, JSON.stringify(pay.body));
  const otherEntry = pay.body.entries?.[0]?.id ?? pay.body.id;

  const a = await x.signIn(mine, await x.link(mine));
  const b = await x.signIn(other, await x.link(other));
  const req = await b.post('/tenant/requests', {
    kind: 'complaint',
    category: 'plumbing',
    description: 'Tap leaks',
  });
  assert.equal(req.status, 201);
  assert.equal((await upload(b, `/tenant/requests/${req.body.id}/photos`, PNG, 'image/png')).status, 201);
  const photoId = (await b.get(`/tenant/requests/${req.body.id}`)).body.photos[0].id;

  assert.equal((await a.get(`/tenant/requests/${req.body.id}`)).status, 404);
  assert.equal((await a.get(`/tenant/requests/${req.body.id}/photos/${photoId}`)).status, 404);
  assert.equal((await a.post(`/tenant/requests/${req.body.id}/messages`, { body: 'hi' })).status, 404);
  assert.equal((await a.get(`/tenant/payments/${otherEntry}`)).status, 404);
  assert.equal((await a.get('/tenant/requests')).body.requests.length, 0);
  assert.equal((await a.get('/tenant/bills')).body.payments.length, 0);
  // Their own receipt opens.
  const bills = await b.get('/tenant/bills');
  assert.equal(bills.body.payments.length, 1);
  const rc = await b.get(`/tenant/payments/${bills.body.payments[0].id}`);
  assert.equal(rc.status, 200);
  assert.equal(rc.body.amount, 500000);
  assert.equal(rc.body.tenant.mobile, undefined); // never the mobile on a receipt the tenant opens
  // Garbage ids are a plain 404, never an error.
  assert.equal((await a.get('/tenant/requests/not-an-id')).status, 404);
  assert.equal((await a.get('/tenant/bills/123')).status, 404);
});

test('nothing in the tenant app writes money or changes the tenant', async () => {
  const x = await setup();
  const t = await x.tenant('Gita Das', 0);
  const a = await x.signIn(t, await x.link(t));
  const before = {
    ledger: await count('ledger'),
    invoices: await count('invoices'),
    settlements: await count('settlements'),
    version: (await s.pool.query('SELECT version FROM tenants WHERE id = $1', [t.id])).rows[0].version,
  };
  await a.post('/tenant/requests', {
    kind: 'request',
    category: 'cleaning',
    description: 'Please clean room',
  });
  await a.post('/tenant/stay/correction', { details: 'My surname is Dasgupta' });
  await a.post('/tenant/stay/move-out', { move_out_date: addDays(today, 45) });
  await a.post('/tenant/notices/seen', {});
  for (const p of ['/tenant/entries', '/tenant/payments', '/tenant/bills', '/tenant/settle'])
    assert.equal((await a.post(p, { amount: 100 })).status, 404, p);
  assert.equal(await count('ledger'), before.ledger);
  assert.equal(await count('invoices'), before.invoices);
  assert.equal(await count('settlements'), before.settlements);
  const now = (await s.pool.query('SELECT version, notice_date FROM tenants WHERE id = $1', [t.id])).rows[0];
  assert.equal(now.version, before.version);
  assert.equal(now.notice_date, null); // a move-out request is not notice: the PG decides
});

// ── Requests, thread, photos, limits ─────────────────────────────────────
test('request → team alert → reply thread → resolved closes the thread', async () => {
  const x = await setup();
  const t = await x.tenant('Hari Menon', 0);
  const a = await x.signIn(t, await x.link(t));
  const r = await a.post('/tenant/requests', {
    kind: 'complaint',
    category: 'electrical',
    description: 'Fan not working',
    urgent: true,
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.urgent, true);

  const bell = await x.a.get('/alerts');
  assert.equal(bell.status, 200);
  assert.equal(bell.body.unread, 1);
  assert.match(bell.body.alerts[0].title, /Urgent complaint from Hari Menon: Electrical/);
  const desk = await x.a.get(`${x.base}/desk`);
  const c = desk.body.complaints.find((k) => k.id === r.body.id);
  assert.equal(c.by_tenant, true);
  assert.equal(c.created_by, 'Hari Menon');
  assert.equal(c.seen, false);
  assert.equal(c.room.room_no, '101');

  const reply = await x.a.post(`${x.base}/complaints/${c.id}/messages`, { body: 'Electrician coming at 5' });
  assert.equal(reply.status, 201);
  const seen = await a.get(`/tenant/requests/${c.id}`);
  assert.equal(seen.body.seen, true);
  assert.equal(seen.body.messages[0].by_tenant, false);
  assert.match(seen.body.messages[0].by, /Shanti PG/); // the PG's name, not the staff member's
  assert.equal((await a.post(`/tenant/requests/${c.id}/messages`, { body: 'Thank you' })).status, 201);
  assert.equal((await x.a.get(`${x.base}/complaints/${c.id}/thread`)).body.messages.length, 2);

  await x.a.post('/alerts/read', { all: true });
  assert.equal((await x.a.get('/alerts')).body.unread, 0);

  const done = await x.a.post(`${x.base}/complaints/${c.id}/status`, {
    status: 'resolved',
    version: c.version,
  });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal((await a.post(`/tenant/requests/${c.id}/messages`, { body: 'again' })).status, 409);
  assert.equal((await x.a.post(`${x.base}/complaints/${c.id}/messages`, { body: 'x' })).status, 409);
  // Thread messages can never be changed or deleted.
  await assert.rejects(s.pool.query('DELETE FROM complaint_messages WHERE complaint_id = $1', [c.id]));
  await assert.rejects(s.pool.query("UPDATE complaints SET description = 'x' WHERE id = $1", [c.id]));
  assert.equal(
    await count(
      'audit_log',
      "action = 'tenant_app.request' AND role = 'tenant' AND detail->>'tenant_id' = $1",
      [t.id],
    ),
    1,
  );
});

test('photos: pictures only, type must match, max 3, 5 MB, never cached', async () => {
  const x = await setup();
  const t = await x.tenant('Indu Nair', 0);
  const a = await x.signIn(t, await x.link(t));
  const id = (
    await a.post('/tenant/requests', { kind: 'complaint', category: 'wifi', description: 'No Wi-Fi' })
  ).body.id;
  const up = (bytes, type) => upload(a, `/tenant/requests/${id}/photos`, bytes, type);
  assert.equal((await up(Buffer.from('<svg onload=alert(1)>'), 'image/png')).status, 400);
  assert.equal((await up(PNG, 'image/jpeg')).status, 400);
  assert.equal((await up(Buffer.alloc(5 * 1024 * 1024 + 10, 0xff), 'image/jpeg')).status, 413);
  assert.equal((await up(PNG, 'text/html')).status, 415);
  assert.equal((await up(JPEG, 'image/jpeg')).status, 201);
  assert.equal((await up(PNG, 'image/png')).status, 201);
  assert.equal((await up(PNG, 'image/png')).status, 201);
  assert.equal((await up(PNG, 'image/png')).status, 409);
  const th = await a.get(`/tenant/requests/${id}`);
  const res = await fetch(`${s.base}/api/tenant/requests/${id}/photos/${th.body.photos[1].id}`, {
    headers: { Cookie: a.cookie },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('cache-control'), /no-store/);
  // The team sees the same photo.
  const staffRes = await fetch(`${s.base}/api${x.base}/complaints/${id}/photos/${th.body.photos[1].id}`, {
    headers: { Cookie: x.a.cookie },
  });
  assert.equal(staffRes.status, 200);
});

test('at most 10 requests a day per tenant', async () => {
  const x = await setup();
  const t = await x.tenant('Jaya Pillai', 0);
  const a = await x.signIn(t, await x.link(t));
  for (let i = 0; i < 10; i += 1)
    assert.equal(
      (
        await a.post('/tenant/requests', {
          kind: 'request',
          category: 'other',
          description: `Need ${i} thing`,
        })
      ).status,
      201,
    );
  const r = await a.post('/tenant/requests', { kind: 'request', category: 'other', description: 'One more' });
  assert.equal(r.status, 429);
  // Bad input is a field error.
  const bad = await a.post('/tenant/requests', { kind: 'complaint', category: 'rocket', description: 'x' });
  assert.equal(bad.status, 400);
});

// ── My stay: correction and move-out requests ────────────────────────────
test('move-out request: warnings first, one open at a time, the PG decides; withdraw', async () => {
  const x = await setup();
  const t = await x.tenant('Kiran Rao', 0, { lock_in_months: 6 });
  const a = await x.signIn(t, await x.link(t));
  const stay = await a.get('/tenant/stay');
  assert.equal(stay.status, 200);
  assert.equal(stay.body.room.room_no, '101');
  assert.equal(stay.body.agreement.notice_days, 30);
  assert.ok(stay.body.agreement.lock_in_until);
  assert.equal(stay.body.rent, 800000);

  const date = addDays(today, 10);
  const dry = await a.post('/tenant/stay/move-out', { move_out_date: date, dry_run: true });
  assert.equal(dry.status, 200);
  assert.equal(dry.body.warnings.short_days, 20);
  assert.ok(dry.body.warnings.short_notice_charge > 0);
  assert.equal(dry.body.warnings.lock_in_broken, true);
  assert.equal(await count('tenant_requests', 'tenant_id = $1', [t.id]), 0);

  assert.equal((await a.post('/tenant/stay/move-out', { move_out_date: addDays(today, -1) })).status, 400);
  const made = await a.post('/tenant/stay/move-out', { move_out_date: date });
  assert.equal(made.status, 201);
  assert.equal((await a.post('/tenant/stay/move-out', { move_out_date: date })).status, 409);

  const list = await x.a.get(`${x.base}/tenant-requests`);
  assert.equal(list.body.requests[0].kind, 'move_out');
  assert.equal(list.body.requests[0].tenant.name, 'Kiran Rao');
  assert.ok((await x.a.get('/alerts')).body.alerts.some((al) => al.kind === 'move_out'));

  assert.equal((await a.post(`/tenant/stay/requests/${made.body.request.id}/withdraw`, {})).status, 200);
  assert.equal(
    (await x.a.post(`${x.base}/tenant-requests/${made.body.request.id}/close`, { status: 'done' })).status,
    409,
  );
  const corr = await a.post('/tenant/stay/correction', { details: 'Spelling of my name' });
  assert.equal(corr.status, 201);
  const closed = await x.a.post(`${x.base}/tenant-requests/${corr.body.id}/close`, {
    status: 'done',
    note: 'Fixed',
  });
  assert.equal(closed.status, 200);
  const mine = (await a.get('/tenant/stay')).body.requests.find((q) => q.id === corr.body.id);
  assert.equal(mine.status, 'done');
  assert.equal(mine.close_note, 'Fixed');
});

// ── After moving out ─────────────────────────────────────────────────────
test('moved out: records read-only for 90 days, then the app is closed', async () => {
  const x = await setup();
  const t = await x.tenant('Lata Bose', 0);
  const token = await x.link(t);
  const a = await x.signIn(t, token);
  await s.pool.query("UPDATE tenants SET status = 'left', move_in = $3, move_out = $2 WHERE id = $1", [
    t.id,
    addDays(today, -5),
    addDays(today, -300),
  ]);
  const me = await a.get('/tenant/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.read_only, true);
  assert.equal((await a.get('/tenant/bills')).status, 200);
  const r = await a.post('/tenant/requests', {
    kind: 'request',
    category: 'other',
    description: 'Hello there',
  });
  assert.equal(r.status, 403);
  assert.equal((await a.post('/tenant/stay/correction', { details: 'abc def' })).status, 403);

  await s.pool.query('UPDATE tenants SET move_out = $2 WHERE id = $1', [t.id, addDays(today, -91)]);
  assert.equal((await a.get('/tenant/me')).status, 401);
  assert.equal((await agent(s.base).post('/tenant/auth/start', { token })).status, 404);
  assert.equal((await x.a.post(`${x.base}/tenants/${t.id}/app-link`, {})).status, 409);
});

// ── The bell: who sees what, and escalation ──────────────────────────────
test('alerts reach only the PG’s own team; unopened tenant complaints escalate to owner and admins', async () => {
  const x = await setup();
  const y = await setup(); // another owner
  const t = await x.tenant('Meena Shah', 0);
  const a = await x.signIn(t, await x.link(t));
  const care = await x.staff('caretaker');
  const admin = await x.staff('admin');
  const r = await a.post('/tenant/requests', {
    kind: 'complaint',
    category: 'food',
    description: 'Cold food',
  });
  assert.equal((await y.a.get('/alerts')).body.alerts.length, 0);
  assert.equal((await care.get('/alerts')).body.unread, 1);
  // Reading is per person.
  await care.post('/alerts/read', { all: true });
  assert.equal((await care.get('/alerts')).body.unread, 0);
  assert.equal((await x.a.get('/alerts')).body.unread, 1);
  // Another owner can't mark it read for anyone, or open the thread.
  assert.equal((await y.a.get(`${x.base}/complaints/${r.body.id}/thread`)).status, 404);

  // Not opened for 2 hours (a test moves the clock by backdating a copy made by the tenant).
  assert.equal((await x.a.get('/alerts')).body.waiting.length, 0);
  const { rows } = await s.pool.query(
    `INSERT INTO complaints (property_id, tenant_id, category, description, raised_by_tenant, created_at)
     VALUES ($1, $2, 'plumbing', 'Old leak', $2, now() - interval '3 hours') RETURNING id`,
    [x.propertyId, t.id],
  );
  assert.equal((await x.a.get('/alerts')).body.waiting.length, 1);
  assert.equal((await admin.get('/alerts')).body.waiting.length, 1);
  assert.equal((await care.get('/alerts')).body.waiting.length, 0);
  // Once anyone opens it, it stops escalating.
  await care.get(`${x.base}/complaints/${rows[0].id}/thread`);
  assert.equal((await x.a.get('/alerts')).body.waiting.length, 0);
});

test('a staff complaint still works as before (who raised it can’t change)', async () => {
  const x = await setup();
  const c = await x.a.post(`${x.base}/complaints`, { category: 'ac', description: 'AC noisy' });
  assert.equal(c.status, 201);
  assert.equal(c.body.by_tenant, false);
  assert.equal(c.body.seen, true);
  await assert.rejects(s.pool.query('UPDATE complaints SET created_by = NULL WHERE id = $1', [c.body.id]));
  await assert.rejects(
    s.pool.query(
      `INSERT INTO complaints (property_id, category, description) VALUES ($1, 'ac', 'nobody raised')`,
      [x.propertyId],
    ),
  );
});
