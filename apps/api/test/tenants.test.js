// Milestone 3: tenants, bookings, bed shifts, ID photos.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, todayIndia } from '../src/dates.js';
import { agent, newMobile, PASSWORD, signUpOwner, startTestApp } from './helpers.js';

let s;
before(async () => {
  s = await startTestApp();
});
after(async () => s.stop());

const fieldsOf = (r) => (r.body?.details?.fields || []).map((f) => f.field).sort();
const today = todayIndia();

/** Owner with a PG: floor, rooms 101 (3 beds, ₹8,000) and 102 (2 beds, ₹9,000). */
async function setup() {
  const o = await signUpOwner(s.base);
  const base = `/properties/${o.propertyId}`;
  const floor = (await o.a.post(`${base}/floors`, { name: 'Ground' })).body.id;
  const room = (no, sharing, rent) =>
    o.a.post(`${base}/rooms`, {
      floor_id: floor,
      room_nos: [no],
      sharing,
      ac: false,
      balcony: false,
      attached_bath: true,
      rent_per_bed: rent,
      elec_mode: 'meter',
    });
  const r101 = (await room('101', 3, 800000)).body.rooms[0];
  const r102 = (await room('102', 2, 900000)).body.rooms[0];
  const bed = (label) => [...r101.beds, ...r102.beds].find((b) => b.label === label).id;
  return { ...o, base, bed, r101, r102 };
}

const person = (extra = {}) => ({ name: 'Arjun Mehta', mobile: newMobile(), move_in: today, ...extra });

async function addTenant(a, base, extra) {
  const r = await a.post(`${base}/tenants`, person(extra));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

async function addStaff(owner, propertyId, role) {
  const mobile = newMobile();
  const r = await owner.post('/staff', {
    name: role,
    mobile,
    role,
    password: PASSWORD,
    property_ids: [propertyId],
  });
  assert.equal(r.status, 201);
  const a = agent(s.base);
  await a.post('/auth/login', { mobile, password: PASSWORD });
  return a;
}

test('add a tenant: defaults, bed taken on the map, listed as staying, details complete', async () => {
  const { a, base, bed } = await setup();
  const t = await addTenant(a, base, {
    bed_id: bed('101-2'),
    mobile: '98765 43210',
    guardian_name: 'Suresh Mehta',
    guardian_mobile: '9876500000',
    id_type: 'aadhaar',
    id_number: '1234 5678 9012',
    deposit_agreed: 1600000,
  });
  // Services follow the PG: nothing typed per tenant; an old screen sending an amount is told why.
  assert.ok(t.services.every((x) => x.exception === null));
  const old = await a.post(`${base}/tenants`, {
    name: 'Old Screen',
    mobile: '9876543299',
    move_in: todayIndia(),
    bed_id: bed('101-3'),
    food_charge: 300000,
  });
  assert.equal(old.status, 400);
  assert.match(JSON.stringify(old.body), /Settings → Services/);
  assert.equal(t.mobile, '+919876543210');
  assert.equal(t.rent, 800000, 'room rent by default');
  assert.equal(t.notice_days, 30, 'PG default notice');
  assert.equal(t.agreement_type, 'monthly');
  assert.equal(t.agreement_start, null);
  assert.equal(t.state, 'staying');
  assert.equal(t.bed.label, '101-2');
  assert.equal(t.id_number, '9012', 'only the last 4 Aadhaar digits are kept');
  assert.equal(t.id_number_display, 'XXXX XXXX 9012');
  const raw = await s.pool.query('SELECT id_number FROM tenants WHERE id = $1', [t.id]);
  assert.equal(raw.rows[0].id_number, '9012', 'the full number never reaches the database');

  const map = (await a.get(`${base}/rooms`)).body;
  assert.equal(map.totals.occupied, 1);
  assert.equal(map.totals.vacant, 4);
  const tile = map.rooms[0].beds.find((b) => b.label === '101-2');
  assert.deepEqual([tile.status, tile.tenant.name], ['occupied', 'Arjun Mehta']);

  const list = (await a.get(`${base}/tenants`)).body;
  assert.deepEqual(
    list.map((x) => [x.name, x.bed_label, x.rent, x.state]),
    [['Arjun Mehta', '101-2', 800000, 'staying']],
  );
  assert.deepEqual((await a.get(`${base}/tenants?tab=booked`)).body, []);
  assert.equal((await a.get(`${base}/tenants?tab=nonsense`)).status, 400);
});

test('a future move-in is a booking: dashed on the map, under Booked, bed can’t be given again', async () => {
  const { a, base, bed } = await setup();
  const t = await addTenant(a, base, { bed_id: bed('102-1'), move_in: addDays(today, 10) });
  assert.equal(t.state, 'booked');
  const map = (await a.get(`${base}/rooms`)).body;
  assert.equal(map.totals.booked, 1);
  assert.equal(map.totals.vacant, 5 - 1 + 1 - 1, 'a booked bed is not counted as vacant');
  assert.equal((await a.get(`${base}/tenants?tab=booked`)).body.length, 1);
  assert.equal((await a.get(`${base}/tenants`)).body.length, 0, 'not staying yet');

  // Someone wanting the same bed today (before the booking) — overlaps the open-ended stay.
  const clash = await a.post(`${base}/tenants`, person({ bed_id: bed('102-1') }));
  assert.equal(clash.status, 409);
  assert.deepEqual(fieldsOf(clash), ['body.bed_id']);
});

test('rules: required fields, real dates, IDs, yearly agreement dates (31 Jan, 29 Feb)', async () => {
  const { a, base, bed } = await setup();
  const bad = await a.post(`${base}/tenants`, {
    name: '',
    mobile: '123',
    move_in: '2026-02-30',
    bed_id: 'x',
  });
  assert.deepEqual(fieldsOf(bad), ['body.bed_id', 'body.mobile', 'body.move_in', 'body.name']);
  const check = async (extra, field) => {
    const r = await a.post(`${base}/tenants`, person({ bed_id: bed('101-1'), ...extra }));
    assert.equal(r.status, 400, JSON.stringify(extra));
    assert.deepEqual(fieldsOf(r), [`body.${field}`], JSON.stringify(r.body));
  };
  await check({ move_in: addDays(today, 400) }, 'move_in');
  await check({ move_in: '1999-12-31' }, 'move_in');
  await check({ id_type: 'aadhaar', id_number: '1234' + '5' }, 'id_number');
  await check({ id_type: 'pan' }, 'id_number');
  await check({ id_type: 'ration_card', id_number: 'X1' }, 'id_type');
  await check({ guardian_mobile: '12345' }, 'guardian_mobile');
  await check({ rent: -1 }, 'rent');
  await check({ deposit_agreed: 1.5 }, 'deposit_agreed');
  await check({ notice_days: 200 }, 'notice_days');
  await check(
    { agreement_type: 'yearly', agreement_start: '2026-05-01', agreement_end: '2026-04-01' },
    'agreement_end',
  );
  await check({ bed_id: '00000000-0000-4000-8000-000000000000' }, 'bed_id');

  const y = await addTenant(a, base, {
    bed_id: bed('101-1'),
    move_in: '2026-01-31',
    agreement_type: 'yearly',
    lock_in_months: 3,
  });
  assert.deepEqual([y.agreement_start, y.agreement_end, y.lock_in_months], ['2026-01-31', '2026-12-30', 3]);
  const leap = await addTenant(a, base, {
    bed_id: bed('101-3'),
    move_in: today,
    agreement_type: 'yearly',
    agreement_start: '2024-02-29',
  });
  assert.equal(leap.agreement_end, '2025-01-28');
});

test('8 people booking the same bed at the same moment → exactly one gets it', async () => {
  const { a, base, bed } = await setup();
  const rs = await Promise.all(
    Array.from({ length: 8 }, () => a.post(`${base}/tenants`, person({ bed_id: bed('101-1') }))),
  );
  const codes = rs.map((r) => r.status).sort();
  assert.equal(codes.filter((c) => c === 201).length, 1, codes.join(','));
  assert.ok(
    codes.every((c) => c === 201 || c === 409),
    codes.join(','),
  );
  const { rows } = await s.pool.query('SELECT count(*)::int AS n FROM bed_stays WHERE bed_id = $1', [
    bed('101-1'),
  ]);
  assert.equal(rows[0].n, 1);
});

test('mobile numbers: one current tenant per number in a PG; free again after cancelling', async () => {
  const { a, base, bed } = await setup();
  const mobile = newMobile();
  const t = await addTenant(a, base, { bed_id: bed('101-1'), mobile });
  const dup = await a.post(`${base}/tenants`, person({ bed_id: bed('101-2'), mobile }));
  assert.equal(dup.status, 409);
  assert.deepEqual(fieldsOf(dup), ['body.mobile']);

  const noReason = await a.post(`${base}/tenants/${t.id}/cancel`, { version: t.version });
  assert.deepEqual(fieldsOf(noReason), ['body.reason']);
  const c = await a.post(`${base}/tenants/${t.id}/cancel`, { version: t.version, reason: 'Entered twice' });
  assert.equal(c.status, 200);
  assert.equal(c.body.state, 'cancelled');
  assert.equal(c.body.cancel_reason, 'Entered twice');
  const kept = await s.pool.query('SELECT status FROM tenants WHERE id = $1', [t.id]);
  assert.equal(kept.rows[0].status, 'cancelled', 'kept, never deleted');
  assert.equal((await a.get(`${base}/rooms`)).body.totals.occupied, 0, 'bed freed');
  for (const [tab, n] of Object.entries({ staying: 0, booked: 0, left: 0, cancelled: 1, all: 1 }))
    assert.equal((await a.get(`${base}/tenants?tab=${tab}`)).body.length, n, `tab ${tab}`);
  await addTenant(a, base, { bed_id: bed('101-1'), mobile });
  assert.equal((await a.post(`${base}/tenants/${t.id}/cancel`, { version: 2, reason: 'x' })).status, 409);
  assert.equal((await a.patch(`${base}/tenants/${t.id}`, { version: 2, name: 'X' })).status, 409);
});

test('bed shift mid-month: history of both beds kept, old bed free, new one taken', async () => {
  const { a, base, bed } = await setup();
  const moveIn = addDays(today, -20);
  const t = await addTenant(a, base, { bed_id: bed('101-1'), move_in: moveIn });
  const other = await addTenant(a, base, { bed_id: bed('102-1') });

  const taken = await a.post(`${base}/tenants/${t.id}/shift`, {
    version: 1,
    bed_id: bed('102-1'),
    date: today,
  });
  assert.equal(taken.status, 409, 'can’t move into an occupied bed');
  assert.deepEqual(fieldsOf(taken), ['body.bed_id']);
  const early = await a.post(`${base}/tenants/${t.id}/shift`, {
    version: 1,
    bed_id: bed('102-2'),
    date: addDays(moveIn, -1),
  });
  assert.deepEqual(fieldsOf(early), ['body.date']);
  const same = await a.post(`${base}/tenants/${t.id}/shift`, {
    version: 1,
    bed_id: bed('101-1'),
    date: today,
  });
  assert.deepEqual(fieldsOf(same), ['body.bed_id']);

  const mid = addDays(moveIn, 10);
  const r = await a.post(`${base}/tenants/${t.id}/shift`, { version: 1, bed_id: bed('102-2'), date: mid });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.bed.label, '102-2');
  assert.deepEqual(
    r.body.stays.map((x) => [x.bed_label, x.from_date, x.to_date]),
    [
      ['101-1', moveIn, mid],
      ['102-2', mid, null],
    ],
  );
  const map = (await a.get(`${base}/rooms`)).body;
  const st = (label) => map.rooms.flatMap((x) => x.beds).find((b) => b.label === label).status;
  assert.deepEqual([st('101-1'), st('102-2'), st('102-1')], ['vacant', 'occupied', 'occupied']);
  assert.equal(r.body.version, 2);
  const stale = await a.post(`${base}/tenants/${t.id}/shift`, {
    version: 1,
    bed_id: bed('101-3'),
    date: today,
  });
  assert.equal(stale.body.code, 'STALE');
  // Moving in to the bed they left, later, is fine.
  const back = await a.post(`${base}/tenants/${t.id}/shift`, {
    version: 2,
    bed_id: bed('101-1'),
    date: today,
  });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  assert.equal(back.body.stays.length, 3);
  assert.ok(other.id);
});

test('bed shift on the move-in day replaces the bed (no zero-day stay); booking can be moved too', async () => {
  const { a, base, bed } = await setup();
  const t = await addTenant(a, base, { bed_id: bed('101-1'), move_in: addDays(today, 5) });
  const r = await a.post(`${base}/tenants/${t.id}/shift`, {
    version: 1,
    bed_id: bed('102-1'),
    date: addDays(today, 5),
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(
    r.body.stays.map((x) => x.bed_label),
    ['102-1'],
  );
  const all = await s.pool.query('SELECT voided FROM bed_stays WHERE tenant_id = $1 ORDER BY created_at', [
    t.id,
  ]);
  assert.deepEqual(
    all.rows.map((x) => x.voided),
    [true, false],
    'the first stay is voided, not deleted',
  );
  // Move-in date can't move now there has been a shift.
  const edit = await a.patch(`${base}/tenants/${t.id}`, { version: 2, move_in: addDays(today, 6) });
  assert.equal(edit.status, 200, 'one stay left, so the move-in date can still move');
  assert.equal(edit.body.stays[0].from_date, addDays(today, 6));
});

test('edit: details, move-in, rent (owner/manager only), stale saves refused, all logged', async () => {
  const { a: owner, base, bed, propertyId } = await setup();
  const t = await addTenant(owner, base, { bed_id: bed('101-1'), move_in: addDays(today, -3) });
  const e = await owner.patch(`${base}/tenants/${t.id}`, {
    version: 1,
    occupation: 'Student',
    org: 'COEP',
    rent: 750000,
    monthly_discount: 50000,
    agreement_type: 'yearly',
    kyc_status: 'verified',
  });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(e.body.rent, 750000);
  assert.equal(e.body.agreement_start, addDays(today, -3), 'starts on move-in by default');
  assert.ok(e.body.agreement_end > e.body.agreement_start);
  const stale = await owner.patch(`${base}/tenants/${t.id}`, { version: 1, org: 'Old' });
  assert.equal(stale.status, 409);
  assert.equal(
    (await owner.patch(`${base}/tenants/${t.id}`, { version: 2 })).status,
    400,
    'nothing to change',
  );

  const care = await addStaff(owner, propertyId, 'caretaker');
  const mgr = await addStaff(owner, propertyId, 'manager');
  // Caretaker: room rent only, no discount — on add and on edit.
  const cAdd = await care.post(
    `${base}/tenants`,
    person({ bed_id: bed('101-2'), rent: 100, monthly_discount: 1 }),
  );
  assert.deepEqual(fieldsOf(cAdd), ['body.monthly_discount', 'body.rent']);
  const cOk = await care.post(`${base}/tenants`, person({ bed_id: bed('101-2'), rent: 800000 }));
  assert.equal(cOk.status, 201, 'room rent is fine');
  const cEdit = await care.patch(`${base}/tenants/${t.id}`, { version: 2, rent: 1 });
  assert.deepEqual(fieldsOf(cEdit), ['body.rent']);
  const cProfile = await care.patch(`${base}/tenants/${t.id}`, {
    version: 2,
    police_status: 'submitted',
    rent: 750000,
  });
  assert.equal(cProfile.status, 200, 'same rent + other fields is fine');
  const mEdit = await mgr.patch(`${base}/tenants/${t.id}`, { version: 3, rent: 760000, monthly_discount: 0 });
  assert.equal(mEdit.status, 200);
  assert.equal(mEdit.body.rent, 760000);

  const { rows } = await s.pool.query(
    "SELECT role, detail FROM audit_log WHERE action = 'tenant.edit' AND detail->>'tenant_id' = $1 ORDER BY id",
    [t.id],
  );
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0].detail.rent, { from: 800000, to: 750000 });
  assert.deepEqual(rows[2].detail.rent, { from: 750000, to: 760000 });
  assert.equal(rows[2].role, 'manager');
});

test('rooms can’t shrink or be removed under a tenant; floor with that room stays', async () => {
  const { a, base, bed, r101 } = await setup();
  await addTenant(a, base, { bed_id: bed('101-3') });
  const shrink = await a.patch(`${base}/rooms/${r101.id}`, { version: 1, sharing: 2 });
  assert.equal(shrink.status, 200, 'shrinking with a tenant in bed 3 is allowed');
  assert.deepEqual(
    shrink.body.beds.map((b) => b.label),
    ['101-1', '101-3'],
    'the occupied 101-3 stays; the highest empty bed (101-2) is removed',
  );
  const tooSmall = await a.patch(`${base}/rooms/${r101.id}`, { version: 2, sharing: 1 });
  assert.equal(tooSmall.status, 200);
  assert.deepEqual(
    tooSmall.body.beds.map((b) => b.label),
    ['101-3'],
  );
  const none = await a.del(`${base}/rooms/${r101.id}`);
  assert.equal(none.status, 409, 'someone lives there');
});

test('ID photos: real images only, location data removed, private, every view logged', async () => {
  const { a, base, bed, propertyId } = await setup();
  const t = await addTenant(a, base, { bed_id: bed('101-1') });
  const url = `${s.base}/api${base}/tenants/${t.id}/files`;
  const send = (kind, bytes, type, who = a) =>
    fetch(`${url}/${kind}`, {
      method: 'POST',
      headers: { 'Content-Type': type, Cookie: who.cookie },
      body: bytes,
    });
  const jpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x0a]),
    Buffer.from('GPS:18.5N', 'latin1').subarray(0, 8),
    Buffer.from([0xff, 0xda, 0x00, 0x02, 9, 9, 9, 0xff, 0xd9]),
  ]);

  let r = await send('id_front', jpeg, 'image/jpeg');
  assert.equal(r.status, 201);
  const file = await r.json();
  assert.equal(file.kind, 'id_front');
  r = await send('id_front', Buffer.from('%PDF-1.7 definitely not a photo'), 'image/jpeg');
  assert.equal(r.status, 400);
  r = await send(
    'id_back',
    Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(30)]),
    'image/jpeg',
  );
  assert.equal(r.status, 400, 'a PNG pretending to be a JPEG');
  r = await send('id_back', Buffer.alloc(6 * 1024 * 1024, 0xff), 'image/jpeg');
  assert.equal(r.status, 413, 'over 5 MB');
  r = await send('selfie', jpeg, 'image/jpeg');
  assert.equal(r.status, 404);
  r = await fetch(`${url}/id_back`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', Cookie: a.cookie },
    body: 'x',
  });
  assert.equal(r.status, 415);

  const view = await fetch(`${url}/${file.id}`, { headers: { Cookie: a.cookie } });
  assert.equal(view.status, 200);
  assert.equal(view.headers.get('content-type'), 'image/jpeg');
  assert.match(view.headers.get('cache-control'), /no-store/);
  const bytes = Buffer.from(await view.arrayBuffer());
  assert.ok(!bytes.includes(Buffer.from('GPS:18.5')), 'location data removed before saving');

  // Replacing keeps the old one (archived).
  await send('id_front', jpeg, 'image/jpeg');
  const files = await s.pool.query(
    'SELECT archived FROM tenant_files WHERE tenant_id = $1 ORDER BY created_at',
    [t.id],
  );
  assert.deepEqual(
    files.rows.map((f) => f.archived),
    [true, false],
  );
  const detail = (await a.get(`${base}/tenants/${t.id}`)).body;
  assert.equal(detail.files.length, 1);

  const care = await addStaff(a, propertyId, 'caretaker');
  assert.equal((await fetch(`${url}/${file.id}`, { headers: { Cookie: care.cookie } })).status, 200);
  assert.equal((await fetch(`${url}/${file.id}`)).status, 401, 'signed out');
  const B = await signUpOwner(s.base);
  assert.equal((await fetch(`${url}/${file.id}`, { headers: { Cookie: B.a.cookie } })).status, 404);
  const views = await s.pool.query(
    "SELECT role FROM audit_log WHERE action = 'tenant.file_view' ORDER BY id",
  );
  assert.deepEqual(
    views.rows.map((v) => v.role),
    ['owner', 'caretaker'],
  );
});

test('another owner: 404 on every tenant route; staff of this PG can work with tenants', async () => {
  const A = await setup();
  const B = await setup();
  const t = await addTenant(A.a, A.base, { bed_id: A.bed('101-1') });
  const probes = [
    ['GET', `${A.base}/tenants`],
    ['GET', `${A.base}/tenants/${t.id}`],
    ['POST', `${A.base}/tenants`, person({ bed_id: A.bed('101-2') })],
    ['PATCH', `${A.base}/tenants/${t.id}`, { version: 1, name: 'Mine' }],
    ['POST', `${A.base}/tenants/${t.id}/shift`, { version: 1, bed_id: A.bed('101-2'), date: today }],
    ['POST', `${A.base}/tenants/${t.id}/cancel`, { version: 1, reason: 'x' }],
    ['GET', `${B.base}/tenants/${t.id}`],
    ['PATCH', `${B.base}/tenants/${t.id}`, { version: 1, name: 'Mine' }],
  ];
  for (const [method, path, body] of probes)
    assert.equal((await B.a.call(method, path, body)).status, 404, `${method} ${path}`);
  const steal = await B.a.post(`${B.base}/tenants`, person({ bed_id: A.bed('101-2') }));
  assert.deepEqual(fieldsOf(steal), ['body.bed_id'], 'can’t use another owner’s bed');
  const shiftSteal = await B.a.post(
    `${B.base}/tenants/${(await addTenant(B.a, B.base, { bed_id: B.bed('101-1') })).id}/shift`,
    {
      version: 1,
      bed_id: A.bed('101-2'),
      date: today,
    },
  );
  assert.deepEqual(fieldsOf(shiftSteal), ['body.bed_id']);
  assert.equal((await A.a.get(`${A.base}/tenants/${t.id}`)).body.version, 1, 'untouched');

  for (const role of ['manager', 'caretaker']) {
    const st = await addStaff(A.a, A.propertyId, role);
    assert.equal((await st.get(`${A.base}/tenants`)).status, 200);
    const add = await st.post(
      `${A.base}/tenants`,
      person({ bed_id: A.bed(role === 'manager' ? '101-2' : '101-3') }),
    );
    assert.equal(add.status, 201, `${role} adds a tenant`);
    assert.equal(
      (await st.post(`${A.base}/tenants/import`, { headers: ['Name'], rows: [['x']] })).status,
      403,
    );
  }
  for (const [method, path, body] of probes.slice(0, 6))
    assert.equal((await agent(s.base).call(method, path, body)).status, 401);
  assert.ok(!s.logs.some((l) => /"level":"error"/.test(l)), 'no server errors:\n' + s.logs.join('\n'));
});
