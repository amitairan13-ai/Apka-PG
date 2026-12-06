import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { agent, newMobile, PASSWORD, signUpOwner, startTestApp } from './helpers.js';
import { PRESETS } from '../src/auth/permissions.js';

let s;
before(async () => {
  s = await startTestApp();
});
after(async () => s.stop());

const fieldsOf = (r) => (r.body?.details?.fields || []).map((f) => f.field).sort();

async function addStaff(owner, propertyIds, role = 'caretaker', extra = {}) {
  const mobile = newMobile();
  const r = await owner.post('/staff', {
    name: `Staff ${mobile}`,
    mobile,
    role,
    password: PASSWORD,
    property_ids: propertyIds,
    ...extra,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const a = agent(s.base);
  assert.equal((await a.post('/auth/login', { mobile, password: PASSWORD })).status, 200);
  return { a, id: r.body.id, mobile };
}

test('PGs: add, list, edit, tidy input, clear fields, refuse duplicates', async () => {
  const { a, propertyId } = await signUpOwner(s.base);
  const r = await a.post('/properties', {
    name: 'Green Valley PG',
    address: 'Plot 4, Baner',
    city: 'Pune',
    phone: '020 2567 8901',
    gstin: '27abcde1234f1z5',
    upi_id: 'greenvalley@okhdfc',
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.phone, '+912025678901');
  assert.equal(r.body.gstin, '27ABCDE1234F1Z5');

  const list = await a.get('/properties');
  assert.deepEqual(
    list.body.map((p) => p.name).sort(),
    ['Green Valley PG', (await a.get(`/properties/${propertyId}`)).body.name].sort(),
  );

  const dup = await a.post('/properties', { name: '  green valley pg ' });
  assert.equal(dup.status, 409, 'same name, any capitals');
  assert.deepEqual(fieldsOf(dup), ['body.name']);

  const bad = await a.post('/properties', { name: 'X', gstin: '123', upi_id: 'nope', phone: '12' });
  assert.deepEqual(fieldsOf(bad), ['body.gstin', 'body.phone', 'body.upi_id']);

  const edit = await a.patch(`/properties/${r.body.id}`, { city: 'Mumbai', gstin: '', upi_id: '' });
  assert.equal(edit.status, 200);
  assert.equal(edit.body.city, 'Mumbai');
  assert.equal(edit.body.gstin, null, 'empty clears the field');
  assert.equal(edit.body.upi_id, null);
  assert.equal(edit.body.phone, '+912025678901', 'fields not sent are unchanged');
  assert.equal((await a.patch(`/properties/${r.body.id}`, {})).status, 400, 'nothing to change');
  assert.equal(
    (await a.patch(`/properties/${r.body.id}`, { name: '' })).status,
    400,
    'name can’t be emptied',
  );
  assert.equal((await a.get('/properties/not-an-id')).status, 404);
  assert.equal((await a.get('/properties/00000000-0000-4000-8000-000000000000')).status, 404);
});

test('PGs: 8 "add PG" taps at once with the same name → exactly one PG, no errors', async () => {
  const { a } = await signUpOwner(s.base);
  const rs = await Promise.all(Array.from({ length: 8 }, () => a.post('/properties', { name: 'Rush PG' })));
  const codes = rs.map((r) => r.status).sort();
  assert.equal(codes.filter((c) => c === 201).length, 1, codes.join(','));
  assert.ok(
    codes.every((c) => c === 201 || c === 409),
    codes.join(','),
  );
});

test('staff: caretaker and manager see only their PGs and none of the owner-only screens', async () => {
  const { a: owner, propertyId: p1 } = await signUpOwner(s.base);
  const p2 = (await owner.post('/properties', { name: 'Second PG' })).body.id;
  const care = await addStaff(owner, [p1], 'caretaker');
  const mgr = await addStaff(owner, [p1, p2], 'manager');

  const careMe = (await care.a.get('/auth/me')).body;
  assert.equal(careMe.user.role, 'caretaker');
  assert.deepEqual(
    careMe.properties.map((p) => p.id),
    [p1],
  );
  assert.deepEqual(careMe.permissions, [], 'nothing outside the PG (no team, no new PGs)');
  assert.deepEqual(careMe.properties[0].permissions, ['property.view', ...PRESETS.caretaker]);
  assert.equal(careMe.properties[0].role, 'caretaker');
  assert.equal((await care.a.get(`/properties/${p2}`)).status, 404, 'not assigned = invisible');
  assert.equal((await mgr.a.get('/properties')).body.length, 2);

  // Role matrix: every owner-only route refuses manager and caretaker.
  const ownerOnly = [
    ['GET', '/staff'],
    ['GET', `/staff/${care.id}`],
    [
      'POST',
      '/staff',
      { name: 'X', mobile: newMobile(), role: 'caretaker', password: PASSWORD, property_ids: [p1] },
    ],
    ['PATCH', `/staff/${care.id}`, { active: false }],
    ['POST', `/staff/${care.id}/reset-password`, { new_password: 'Hacked#Pass1' }],
    ['POST', '/properties', { name: 'Staff PG' }],
    ['PATCH', `/properties/${p1}`, { name: 'Renamed' }],
  ];
  for (const who of [care, mgr]) {
    for (const [method, path, body] of ownerOnly) {
      const r = await who.a.call(method, path, body);
      assert.equal(r.status, 403, `${method} ${path} must be refused`);
    }
  }
  for (const [method, path, body] of ownerOnly.slice(0, 2)) {
    assert.equal((await owner.call(method, path, body)).status, 200, `owner may ${method} ${path}`);
  }
  // Signed-out: everything is 401.
  for (const [method, path, body] of [...ownerOnly, ['GET', '/properties'], ['GET', '/auth/me']]) {
    assert.equal((await agent(s.base).call(method, path, body)).status, 401, `${method} ${path} signed out`);
  }
});

test('staff: switch off, role change and password reset sign them out at once', async () => {
  const { a: owner, propertyId } = await signUpOwner(s.base);
  const care = await addStaff(owner, [propertyId]);

  const off = await owner.patch(`/staff/${care.id}`, { active: false });
  assert.equal(off.status, 200);
  assert.equal(off.body.active, false);
  assert.equal((await care.a.get('/auth/me')).status, 401, 'signed out immediately');
  const again = await agent(s.base).post('/auth/login', { mobile: care.mobile, password: PASSWORD });
  assert.equal(again.status, 403);
  assert.match(again.body.error, /switched off/);
  const wrongPw = await agent(s.base).post('/auth/login', { mobile: care.mobile, password: 'Wrong#Pass1' });
  assert.equal(wrongPw.status, 401, 'a wrong password never learns the login is switched off');

  await owner.patch(`/staff/${care.id}`, { active: true });
  const back = agent(s.base);
  assert.equal((await back.post('/auth/login', { mobile: care.mobile, password: PASSWORD })).status, 200);
  await owner.patch(`/staff/${care.id}`, { role: 'manager' });
  const now = await back.get('/auth/me');
  assert.equal(now.status, 200, 'a role change needs no new sign-in…');
  assert.equal(now.body.properties[0].role, 'manager', '…the new rights apply at the next tap');

  const fresh = agent(s.base);
  await fresh.post('/auth/login', { mobile: care.mobile, password: PASSWORD });
  const reset = await owner.post(`/staff/${care.id}/reset-password`, { new_password: 'Naya#Pass77' });
  assert.equal(reset.status, 200);
  assert.equal((await fresh.get('/auth/me')).status, 401);
  assert.equal(
    (await agent(s.base).post('/auth/login', { mobile: care.mobile, password: 'Naya#Pass77' })).status,
    200,
  );

  const { rows } = await s.pool.query(
    "SELECT action FROM audit_log WHERE action LIKE 'staff.%' AND detail->>'staff_id' = $1 ORDER BY id",
    [care.id],
  );
  assert.deepEqual(
    rows.map((r) => r.action),
    ['staff.create', 'staff.edit', 'staff.edit', 'staff.edit', 'staff.password_reset'],
  );
});

test('staff: input checks, duplicate mobile, owner can’t be edited as staff, PG access replaced', async () => {
  const { a: owner, propertyId: p1, profile } = await signUpOwner(s.base);
  const p2 = (await owner.post('/properties', { name: 'Annex' })).body.id;
  const bad = await owner.post('/staff', {
    name: '',
    mobile: '1',
    role: 'owner',
    password: 'x',
    property_ids: [],
  });
  assert.deepEqual(fieldsOf(bad), [
    'body.mobile',
    'body.name',
    'body.password',
    'body.property_ids',
    'body.role',
  ]);

  const care = await addStaff(owner, [p1]);
  const dup = await owner.post('/staff', {
    name: 'Dup',
    mobile: care.mobile,
    role: 'manager',
    password: PASSWORD,
    property_ids: [p1],
  });
  assert.equal(dup.status, 409);
  assert.deepEqual(fieldsOf(dup), ['body.mobile']);

  assert.equal(
    (await owner.patch(`/staff/${profile.user.id}`, { active: false })).status,
    404,
    'owner is not staff',
  );
  assert.equal(
    (await owner.post(`/staff/${profile.user.id}/reset-password`, { new_password: 'Naya#Pass77' })).status,
    404,
  );

  const moved = await owner.patch(`/staff/${care.id}`, { property_ids: [p2, p2] });
  assert.deepEqual(moved.body.property_ids, [p2], 'replaced, duplicates ignored');
  const careFresh = agent(s.base);
  await careFresh.post('/auth/login', { mobile: care.mobile, password: PASSWORD });
  assert.deepEqual(
    (await careFresh.get('/properties')).body.map((p) => p.id),
    [p2],
  );
});

test('two owners never see each other’s PGs or staff — every route answers 404', async () => {
  const A = await signUpOwner(s.base);
  const B = await signUpOwner(s.base);
  const aStaff = await addStaff(A.a, [A.propertyId]);

  assert.equal((await B.a.get(`/properties/${A.propertyId}`)).status, 404);
  assert.equal((await B.a.patch(`/properties/${A.propertyId}`, { name: 'Mine now' })).status, 404);
  assert.equal((await B.a.get(`/staff/${aStaff.id}`)).status, 404);
  assert.equal((await B.a.patch(`/staff/${aStaff.id}`, { active: false })).status, 404);
  assert.equal(
    (await B.a.post(`/staff/${aStaff.id}/reset-password`, { new_password: 'Hacked#Pass1' })).status,
    404,
  );
  const steal = await B.a.post('/staff', {
    name: 'Spy',
    mobile: newMobile(),
    role: 'manager',
    password: PASSWORD,
    property_ids: [A.propertyId],
  });
  assert.equal(steal.status, 400, 'can’t give your staff another owner’s PG');
  assert.deepEqual(
    (await B.a.get('/properties')).body.map((p) => p.id),
    [B.propertyId],
  );
  assert.deepEqual((await B.a.get('/staff')).body, []);
  assert.equal((await aStaff.a.get('/auth/me')).status, 200, 'A’s caretaker untouched');
  assert.equal((await A.a.get(`/properties/${A.propertyId}`)).body.name, A.profile.properties[0].name);

  // Even a direct database write can't link B's staff to A's PG.
  const bStaff = await addStaff(B.a, [B.propertyId]);
  await assert.rejects(
    s.pool.query(
      "INSERT INTO property_access (account_id, user_id, property_id, role, permissions) VALUES ($1, $2, $3, 'admin', '{}')",
      [
        B.profile.user.id
          ? (await s.pool.query('SELECT account_id FROM users WHERE id = $1', [bStaff.id])).rows[0].account_id
          : null,
        bStaff.id,
        A.propertyId,
      ],
    ),
    /foreign key/,
  );
  assert.ok(!s.logs.some((l) => /"level":"error"/.test(l)), 'no server errors:\n' + s.logs.join('\n'));
});
