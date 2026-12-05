// "Try to break it": every route gets junk input. Nothing may ever answer 500 or crash.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { agent, signUpOwner, startTestApp } from './helpers.js';

let s;
before(async () => {
  s = await startTestApp();
});
after(async () => s.stop());

const JUNK = [
  null,
  true,
  0,
  -1,
  1e308,
  '',
  ' ',
  'x'.repeat(5000),
  '\u0000\u0007\u001b[31m',
  "'; DROP TABLE users; --",
  '<script>alert(1)</script>',
  '😀🏠',
  [],
  ['a'],
  {},
  { $gt: '' },
  '00000000-0000-0000-0000-000000000000',
];

const FIELDS = [
  'name',
  'mobile',
  'password',
  'pg_name',
  'city',
  'address',
  'phone',
  'gstin',
  'upi_id',
  'role',
  'active',
  'property_ids',
  'current_password',
  'new_password',
];

test('junk in every field of every route never causes a server error', async () => {
  const { a, propertyId } = await signUpOwner(s.base);
  const staff = await a.post('/staff', {
    name: 'Fuzz Staff',
    mobile: '9000000001',
    role: 'caretaker',
    password: 'Fuzz#Pass1',
    property_ids: [propertyId],
  });
  assert.equal(staff.status, 201);
  const routes = [
    ['POST', '/auth/signup'],
    ['POST', '/auth/login'],
    ['POST', '/auth/change-password'],
    ['POST', '/properties'],
    ['PATCH', `/properties/${propertyId}`],
    ['POST', '/staff'],
    ['PATCH', `/staff/${staff.body.id}`],
    ['POST', `/staff/${staff.body.id}/reset-password`],
  ];
  let calls = 0;
  for (const [method, path] of routes) {
    for (const junk of JUNK) {
      // one field at a time, all fields at once, and a junk body itself
      const bodies = [
        ...FIELDS.map((f) => ({ [f]: junk })),
        Object.fromEntries(FIELDS.map((f) => [f, junk])),
        junk,
      ];
      for (const body of bodies) {
        const r = await a.call(method, path, JSON.stringify(body));
        calls++;
        assert.ok(r.status < 500, `${method} ${path} ${JSON.stringify(body).slice(0, 80)} → ${r.status}`);
      }
    }
  }
  // Odd ids and paths.
  for (const id of ['x', '1', '%00', '..%2F..', '00000000-0000-0000-0000-00000000000g', 'a'.repeat(500)]) {
    for (const p of [`/properties/${id}`, `/staff/${id}`]) {
      const r = await a.get(p);
      calls++;
      assert.ok([400, 404].includes(r.status), `${p} → ${r.status}`);
    }
  }
  assert.ok(calls > 2000);
  assert.equal((await a.get('/auth/me')).status, 200, 'still signed in and working afterwards');
  assert.equal((await agent(s.base).get('/health')).status, 200);
  assert.ok(
    !s.logs.some((l) => /"level":"error"/.test(l)),
    'no server errors:\n' + s.logs.slice(-5).join('\n'),
  );
});
