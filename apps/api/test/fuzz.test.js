// "Try to break it": every route gets junk input. Nothing may ever answer 500 or crash.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { todayIndia } from '../src/dates.js';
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
  'category',
  'description',
  'assignee_id',
  'room_id',
  'text',
  'status',
  'notice_date',
  'last_day',
  'move_out',
  'waive_short_notice',
  'waive_reason',
  'meter',
  'charges',
  'checklist',
  'refund_mode',
  'refund_reference',
  'type',
  'months',
  'signed',
  'start',
  'reason',
  'dry_run',
  'opening',
  'closing',
  'from_month',
  'rent',
  'billing_cycle',
  'due_day',
  'grace_days',
  'late_fee',
  'unit_rate',
  'gst_pct',
  'first_bill_month',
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
  'floor_id',
  'floor_ids',
  'room_no',
  'room_nos',
  'sharing',
  'ac',
  'balcony',
  'attached_bath',
  'rent_per_bed',
  'elec_mode',
  'elec_fixed_per_bed',
  'version',
  'move_in',
  'bed_id',
  'rent',
  'monthly_discount',
  'deposit_agreed',
  'agreement_type',
  'agreement_start',
  'agreement_end',
  'id_type',
  'id_number',
  'guardian_mobile',
  'notice_days',
  'date',
  'reason',
  'headers',
  'rows',
  'dry_run',
  'type',
  'amount',
  'mode',
  'reference',
  'note',
  'idempotency_key',
  'deposit_refund',
  'refund_mode',
  'refund_reference',
  'receipt_code',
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
  const pg = `/properties/${propertyId}`;
  const floor = (await a.post(`${pg}/floors`, { name: 'Fuzz floor' })).body;
  const room = await a.post(`${pg}/rooms`, {
    floor_id: floor.id,
    room_nos: ['F1'],
    sharing: 2,
    ac: true,
    balcony: true,
    attached_bath: false,
    rent_per_bed: 500000,
    elec_mode: 'none',
  });
  assert.equal(room.status, 201);
  const roomId = room.body.rooms[0].id;
  const bedId = room.body.rooms[0].beds[0].id;
  const tenant = await a.post(`${pg}/tenants`, {
    name: 'Fuzz Tenant',
    mobile: '9000000002',
    move_in: '2026-11-01',
    bed_id: bedId,
  });
  assert.equal(tenant.status, 201);
  const tid = tenant.body.id;
  const pay = await a.post(`${pg}/tenants/${tid}/entries`, {
    type: 'payment',
    amount: 100000,
    date: todayIndia(),
    mode: 'cash',
    idempotency_key: 'fuzz-payment-key-0001',
  });
  const eid = pay.body.id;
  const thisMonth = todayIndia().slice(0, 7);
  await a.patch(`/properties/${propertyId}`, { first_bill_month: thisMonth });
  const gen = await a.post(`${pg}/billing/${thisMonth}/generate`, {});
  assert.equal(gen.status, 201, JSON.stringify(gen.body));
  const bills = (await a.get(`${pg}/billing/${thisMonth}`)).body.bills;
  const iid = bills[0].id;
  const cid = (await a.post(`${pg}/complaints`, { category: 'other', description: 'Fuzz complaint' })).body
    .id;
  const vid = (await a.post(`${pg}/visitors`, { name: 'Fuzz visitor' })).body.id;
  const nid = (await a.post(`${pg}/notices`, { text: 'Fuzz notice' })).body.id;
  const xid = (
    await a.post(`${pg}/expenses`, {
      date: todayIndia(),
      category: 'other',
      amount: 100,
      idempotency_key: 'fuzz-expense-key-0001',
    })
  ).body.id;
  const routes = [
    ['POST', `${pg}/tenants/${tid}/reminded`],
    ['POST', `${pg}/complaints`],
    ['POST', `${pg}/complaints/${cid}/status`],
    ['POST', `${pg}/complaints/${cid}/assign`],
    ['POST', `${pg}/visitors`],
    ['POST', `${pg}/visitors/${vid}/out`],
    ['POST', `${pg}/notices`],
    ['POST', `${pg}/notices/${nid}/remove`],
    ['POST', `${pg}/expenses`],
    ['POST', `${pg}/expenses/${xid}/void`],
    ['POST', `${pg}/billing/${thisMonth}/generate`],
    ['POST', `${pg}/tenants/${tid}/notice`],
    ['POST', `${pg}/tenants/${tid}/notice/withdraw`],
    ['POST', `${pg}/tenants/${tid}/agreement`],
    ['POST', `${pg}/tenants/${tid}/settlement`],
    ['POST', `${pg}/settlements/${tid}/undo`],
    ['POST', `${pg}/billing/${thisMonth}/late-fees`],
    ['PUT', `${pg}/meter-readings/${thisMonth}/${roomId}`],
    ['POST', `${pg}/tenants/${tid}/rent`],
    ['POST', `${pg}/invoices/${iid}/link`],
    ['POST', `${pg}/invoices/${iid}/link/off`],
    ['POST', `${pg}/tenants/${tid}/entries`],
    ['POST', `${pg}/entries/${eid}/reverse`],
    ['POST', `${pg}/entries/${eid}/link`],
    ['POST', `${pg}/entries/${eid}/link/off`],
    ['POST', `${pg}/tenants`],
    ['PATCH', `${pg}/tenants/${tid}`],
    ['POST', `${pg}/tenants/${tid}/shift`],
    ['POST', `${pg}/tenants/import`],
    ['POST', `${pg}/tenants/${tid}/cancel`],
    ['POST', '/auth/signup'],
    ['POST', '/auth/login'],
    ['POST', '/auth/change-password'],
    ['POST', '/properties'],
    ['PATCH', `/properties/${propertyId}`],
    ['POST', '/staff'],
    ['PATCH', `/staff/${staff.body.id}`],
    ['POST', `/staff/${staff.body.id}/reset-password`],
    ['POST', `${pg}/floors`],
    ['PATCH', `${pg}/floors/${floor.id}`],
    ['PUT', `${pg}/floors/order`],
    ['POST', `${pg}/rooms`],
    ['PATCH', `${pg}/rooms/${roomId}`],
    ['DELETE', `${pg}/rooms/${roomId}`],
    ['DELETE', `${pg}/floors/${floor.id}`],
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
    for (const p of [
      `/properties/${id}`,
      `/staff/${id}`,
      `/properties/${id}/rooms`,
      `${pg}/rooms/${id}`,
      `${pg}/tenants/${id}/account`,
      `${pg}/entries/${id}/receipt`,
      `${pg}/invoices/${id}`,
      `${pg}/settlements/${id}`,
      `${pg}/billing/${id}`,
      `/r/${id}`,
      `${pg}/payments?from=${id}&q=${id}`,
      `${pg}/expenses?month=${id}`,
      `${pg}/reports?month=${id}`,
      `${pg}/activity?before=${id}`,
      `${pg}/complaints/${id}/status`,
    ]) {
      const r = await a.get(p);
      calls++;
      const ok = [400, 404].includes(r.status) || (id === '1' && p.includes('/activity') && r.status === 200);
      assert.ok(ok, `${p} → ${r.status}`);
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
