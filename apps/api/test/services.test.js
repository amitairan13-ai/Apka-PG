// Services set once per PG (food, laundry, parking, Wi-Fi, electricity, the PG's own), inherited
// by every tenant, with per-tenant exceptions only. Includes moving the old per-tenant amounts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildLines } from '../src/billing.js';
import { addMonths, todayIndia } from '../src/dates.js';
import { createPool } from '../src/db/pool.js';
import { migrate, MIGRATIONS_DIR } from '../src/db/migrate.js';
import { loadExceptions, loadServices, monthlyAmount, serviceCharges } from '../src/services.js';
import {
  agent,
  createTestDatabase,
  newMobile,
  PASSWORD,
  signUpOwner,
  startTestApp,
  testConfig,
} from './helpers.js';

let s;
before(async () => {
  s = await startTestApp();
});
after(async () => s.stop());

const today = todayIndia();
const thisMonth = today.slice(0, 7);
const lastMonth = addMonths(`${thisMonth}-01`, -1).slice(0, 7);
const linesOf = (inv) => inv.lines.map((l) => [l.kind, l.amount]);

/** A PG billing from last month: room 101 (3 beds, no electricity), rent ₹8,000. */
async function setup(o = null) {
  o ??= await signUpOwner(s.base, { pg_name: `Sai PG ${newMobile()}` });
  const base = `/properties/${o.propertyId}`;
  assert.equal((await o.a.patch(base, { first_bill_month: lastMonth })).status, 200);
  const floor = (await o.a.post(`${base}/floors`, { name: 'Ground' })).body.id;
  const r = await o.a.post(`${base}/rooms`, {
    floor_id: floor,
    room_nos: ['101', '102'],
    sharing: 3,
    ac: false,
    balcony: false,
    attached_bath: true,
    rent_per_bed: 800000,
    elec_mode: 'none',
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const beds = r.body.rooms.flatMap((x) => x.beds.map((b) => b.id));
  const services = async () => (await o.a.get(`${base}/services`)).body.services;
  const svc = async (key) => (await services()).find((x) => x.key === key);
  const set = async (key, mode, amount, who = o.a) => {
    const x = await svc(key);
    return who.patch(`${base}/services/${x.id}`, {
      mode,
      ...(amount !== undefined ? { amount } : {}),
      version: x.version,
    });
  };
  let n = 0;
  const tenant = async (move_in = `${lastMonth}-01`) => {
    const t = await o.a.post(`${base}/tenants`, {
      name: `Tenant ${newMobile()}`,
      mobile: newMobile(),
      move_in,
      bed_id: beds[n++],
    });
    assert.equal(t.status, 201, JSON.stringify(t.body));
    return t.body;
  };
  const except = (t, service, body, who = o.a) =>
    who.put(`${base}/tenants/${t.id}/services/${service.id}`, body);
  const gen = (ym) => o.a.post(`${base}/billing/${ym}/generate`, {});
  const billOf = async (ym, t) => {
    const list = (await o.a.get(`${base}/billing/${ym}`)).body.bills;
    const b = list.find((x) => x.tenant_id === t.id);
    return (await o.a.get(`${base}/invoices/${b.id}`)).body;
  };
  const detail = async (t) => (await o.a.get(`${base}/tenants/${t.id}`)).body;
  return { ...o, base, beds, services, svc, set, tenant, except, gen, billOf, detail };
}

test('sign-up: defaults are saved (nothing offered, electricity by meter); a new PG can copy them', async () => {
  const g = await setup();
  const list = await g.services();
  assert.deepEqual(
    list.map((x) => [x.key, x.mode, x.amount]),
    [
      ['electricity', 'meter', 0],
      ['food', 'off', 0],
      ['laundry', 'off', 0],
      ['parking', 'off', 0],
      ['wifi', 'off', 0],
    ],
  );
  assert.equal((await g.set('food', 'charged', 300000)).status, 200);
  assert.equal((await g.set('electricity', 'charged', 60000)).status, 200);
  const extra = await g.a.post(`${g.base}/services`, {
    name: 'Housekeeping',
    mode: 'charged',
    amount: 30000,
  });
  assert.equal(extra.status, 201, JSON.stringify(extra.body));

  const copy = await g.a.post('/properties', { name: `Copy ${newMobile()}`, copy_from: g.propertyId });
  assert.equal(copy.status, 201);
  const copied = (await g.a.get(`/properties/${copy.body.id}/services`)).body.services;
  assert.deepEqual(
    copied.map((x) => [x.key, x.name, x.mode, x.amount]),
    list
      .map((x) => [x.key, x.name, x.mode, x.amount])
      .map((x) => (x[0] === 'food' ? ['food', 'Food', 'charged', 300000] : x))
      .map((x) => (x[0] === 'electricity' ? ['electricity', 'Electricity', 'charged', 60000] : x))
      .concat([['custom', 'Housekeeping', 'charged', 30000]]),
  );
  const fresh = await g.a.post('/properties', { name: `Fresh ${newMobile()}` });
  const plain = (await g.a.get(`/properties/${fresh.body.id}/services`)).body.services;
  assert.equal(plain.find((x) => x.key === 'food').mode, 'off', 'without copy: the defaults');

  const { rows } = await s.pool.query(
    "SELECT detail FROM audit_log WHERE property_id = $1 AND action = 'service.edit' ORDER BY id",
    [g.propertyId],
  );
  assert.equal(rows.length, 2, 'every change is in the activity log');
  assert.deepEqual(rows[0].detail.to, { mode: 'charged', amount: 300000, name: 'Food' });
});

test('a new tenant follows the PG with nothing typed; included means no line; not offered means nothing', async () => {
  const g = await setup();
  await g.set('food', 'charged', 300000);
  await g.set('laundry', 'included');
  await g.set('wifi', 'charged', 50000);
  const t = await g.tenant();
  const mine = (await g.detail(t)).services;
  assert.deepEqual(
    mine.filter((x) => x.key !== 'electricity').map((x) => [x.key, x.monthly, x.exception]),
    [
      ['food', 300000, null],
      ['laundry', 0, null],
      ['wifi', 50000, null],
    ],
    'parking (not offered) is not listed at all',
  );
  assert.equal((await g.gen(lastMonth)).status, 201);
  assert.deepEqual(linesOf(await g.billOf(lastMonth, t)), [
    ['rent', 800000],
    ['food', 300000],
    ['wifi', 50000],
  ]);
  // Not offered: no exception can be made for it.
  const parking = await g.svc('parking');
  const r = await g.except(t, parking, { mode: 'amount', amount: 10000 });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /not offered/);
});

test('a PG price change counts from the next bill; bills already made never change', async () => {
  const g = await setup();
  await g.set('food', 'charged', 300000);
  const t = await g.tenant();
  assert.equal((await g.gen(lastMonth)).status, 201);
  const before = await g.billOf(lastMonth, t);
  await g.set('food', 'charged', 350000);
  assert.equal((await g.gen(thisMonth)).status, 201);
  assert.deepEqual(linesOf(await g.billOf(thisMonth, t)), [
    ['rent', 800000],
    ['food', 350000],
  ]);
  assert.deepEqual(await g.billOf(lastMonth, t), before, 'last month’s bill is exactly as it was');
});

test('exceptions: doesn’t take it, a different amount; they survive a price change; back on the PG price', async () => {
  const g = await setup();
  await g.set('food', 'charged', 300000);
  await g.set('parking', 'charged', 100000);
  const a = await g.tenant();
  const b = await g.tenant();
  const food = await g.svc('food');
  const parking = await g.svc('parking');
  assert.equal((await g.except(a, parking, { mode: 'none', reason: 'No vehicle' })).status, 200);
  const x = await g.except(b, food, { mode: 'amount', amount: 250000, reason: 'Lunch only' });
  assert.equal(x.status, 200, JSON.stringify(x.body));
  assert.deepEqual(x.body.services.find((v) => v.key === 'food').exception.reason, 'Lunch only');
  assert.equal((await g.except(b, food, { mode: 'amount' })).status, 400, 'an amount is needed');
  assert.equal((await g.except(b, food, { mode: 'amount', amount: 6000000 })).status, 400);

  await g.set('food', 'charged', 320000);
  await g.set('parking', 'charged', 120000);
  assert.equal((await g.gen(lastMonth)).status, 201);
  assert.deepEqual(linesOf(await g.billOf(lastMonth, a)), [
    ['rent', 800000],
    ['food', 320000],
  ]);
  assert.deepEqual(linesOf(await g.billOf(lastMonth, b)), [
    ['rent', 800000],
    ['food', 250000],
    ['parking', 120000],
  ]);

  // Back on the PG price; the old exception is ended, not deleted.
  const back = await g.a.del(`${g.base}/tenants/${b.id}/services/${food.id}`);
  assert.equal(back.status, 200);
  assert.equal(back.body.services.find((v) => v.key === 'food').monthly, 320000);
  assert.equal((await g.gen(thisMonth)).status, 201);
  assert.deepEqual(linesOf(await g.billOf(thisMonth, b)), [
    ['rent', 800000],
    ['food', 320000],
    ['parking', 120000],
  ]);
  const { rows } = await s.pool.query(
    'SELECT mode, amount, ended_at IS NOT NULL AS ended FROM tenant_service_exceptions WHERE tenant_id = $1',
    [b.id],
  );
  assert.deepEqual(rows, [{ mode: 'amount', amount: 250000, ended: true }]);
  const log = await s.pool.query(
    "SELECT count(*)::int AS n FROM audit_log WHERE property_id = $1 AND action = 'tenant.service_exception'",
    [g.propertyId],
  );
  assert.equal(log.rows[0].n, 3);
});

test('not offered any more: refused while current tenants have their own amount, with their names', async () => {
  const g = await setup();
  await g.set('food', 'charged', 300000);
  const t = await g.tenant();
  const food = await g.svc('food');
  await g.except(t, food, { mode: 'amount', amount: 200000 });
  const r = await g.set('food', 'off');
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'PENDING');
  assert.deepEqual(r.body.details.names, [t.name]);
  await g.a.del(`${g.base}/tenants/${t.id}/services/${food.id}`);
  assert.equal((await g.set('food', 'off')).status, 200);
  assert.equal((await g.gen(lastMonth)).status, 201);
  assert.deepEqual(linesOf(await g.billOf(lastMonth, t)), [['rent', 800000]]);
  assert.equal((await g.set('electricity', 'off')).status, 400, 'electricity is never “not offered”');
  assert.equal((await g.set('food', 'meter')).status, 400, 'only electricity is by meter');
  assert.equal((await g.set('food', 'charged')).status, 400, 'charged needs an amount');
  const stale = await g.a.patch(`${g.base}/services/${food.id}`, { mode: 'included', version: 1 });
  assert.equal(stale.status, 409, 'someone changed it meanwhile');
});

test('part months are charged by the days stayed, as before', async () => {
  const g = await setup();
  await g.set('food', 'charged', 300000);
  await g.set('wifi', 'charged', 60000);
  const t = await g.tenant(`${lastMonth}-16`);
  assert.equal((await g.gen(lastMonth)).status, 201);
  const bill = await g.billOf(lastMonth, t);
  const len = new Date(
    Date.UTC(Number(lastMonth.slice(0, 4)), Number(lastMonth.slice(5, 7)), 0),
  ).getUTCDate();
  const days = len - 15;
  const expect = buildLines({
    rent: 800000,
    charges: [
      { kind: 'food', label: 'Food', full: 300000 },
      { kind: 'wifi', label: 'Wi-Fi', full: 60000 },
    ],
    discount: 0,
    days,
    len,
  });
  assert.deepEqual(
    bill.lines.map((l) => [l.kind, l.label, l.amount]),
    expect.lines.map((l) => [l.kind, l.label, l.amount]),
  );
  assert.equal(bill.lines[1].label, `Food · ${days} of ${len} days`);
});

test('a service of the PG’s own: on the bill, renamed, stopped from the next bill; history stays', async () => {
  const g = await setup();
  const add = await g.a.post(`${g.base}/services`, { name: 'Housekeeping', mode: 'charged', amount: 30000 });
  assert.equal(add.status, 201);
  assert.equal(
    (await g.a.post(`${g.base}/services`, { name: 'housekeeping', mode: 'included' })).status,
    409,
    'same name twice',
  );
  assert.equal((await g.a.post(`${g.base}/services`, { name: 'Food', mode: 'included' })).status, 409);
  const t = await g.tenant();
  assert.equal((await g.gen(lastMonth)).status, 201);
  assert.deepEqual(
    (await g.billOf(lastMonth, t)).lines.map((l) => [l.kind, l.label, l.amount]),
    [
      ['rent', 'Rent', 800000],
      ['service', 'Housekeeping', 30000],
    ],
  );
  const hk = (await g.services()).find((x) => x.name === 'Housekeeping');
  const ren = await g.a.patch(`${g.base}/services/${hk.id}`, {
    mode: 'charged',
    amount: 30000,
    name: 'Room cleaning',
    version: hk.version,
  });
  assert.equal(ren.body.name, 'Room cleaning');
  await g.except(t, ren.body, { mode: 'none' });
  assert.equal((await g.a.post(`${g.base}/services/${hk.id}/stop`)).status, 409, 'an exception is open');
  await g.a.del(`${g.base}/tenants/${t.id}/services/${hk.id}`);
  const stop = await g.a.post(`${g.base}/services/${hk.id}/stop`);
  assert.equal(stop.status, 200);
  assert.equal(stop.body.stopped, true);
  assert.ok(!(await g.services()).some((x) => x.id === hk.id), 'not listed any more');
  assert.equal((await g.gen(thisMonth)).status, 201);
  assert.deepEqual(linesOf(await g.billOf(thisMonth, t)), [['rent', 800000]]);
  assert.equal((await g.billOf(lastMonth, t)).lines[1].label, 'Housekeeping', 'the old bill still shows it');
  const { rows } = await s.pool.query(
    'SELECT stopped_at IS NOT NULL AS stopped FROM property_services WHERE id = $1',
    [hk.id],
  );
  assert.equal(rows[0].stopped, true, 'kept, never deleted');
  const food = await g.svc('food');
  assert.equal((await g.a.post(`${g.base}/services/${food.id}/stop`)).status, 400);
});

test('electricity: rooms follow the PG unless they have their own; fixed per bed can differ per tenant', async () => {
  const o = await signUpOwner(s.base, { pg_name: `Volt PG ${newMobile()}` });
  const base = `/properties/${o.propertyId}`;
  await o.a.patch(base, { first_bill_month: lastMonth });
  const floor = (await o.a.post(`${base}/floors`, { name: 'G' })).body.id;
  const room = (no, extra = {}) =>
    o.a.post(`${base}/rooms`, {
      floor_id: floor,
      room_nos: [no],
      sharing: 2,
      ac: false,
      balcony: false,
      attached_bath: true,
      rent_per_bed: 700000,
      ...extra,
    });
  const follows = (await room('201')).body.rooms[0];
  assert.equal(follows.elec_mode, 'meter', 'no setting given: the PG’s');
  assert.equal(follows.elec_own, false);
  const own = (await room('202', { elec_mode: 'none' })).body.rooms[0];
  assert.equal(own.elec_own, true);

  const list = (await o.a.get(`${base}/services`)).body;
  assert.equal(list.rooms_with_own_electricity, 1);
  const elec = list.services.find((x) => x.key === 'electricity');
  const r = await o.a.patch(`${base}/services/${elec.id}`, {
    mode: 'charged',
    amount: 50000,
    version: elec.version,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rooms = (await o.a.get(`${base}/rooms`)).body.rooms;
  const byNo = (no) => rooms.find((x) => x.room_no === no);
  assert.deepEqual([byNo('201').elec_mode, byNo('201').elec_fixed_per_bed], ['fixed', 50000]);
  assert.deepEqual([byNo('202').elec_mode, byNo('202').elec_own], ['none', true], 'its own setting is kept');

  const mk = async (bed) =>
    (
      await o.a.post(`${base}/tenants`, {
        name: `T ${newMobile()}`,
        mobile: newMobile(),
        move_in: `${lastMonth}-01`,
        bed_id: bed,
      })
    ).body;
  const t1 = await mk(byNo('201').beds[0].id);
  const t2 = await mk(byNo('201').beds[1].id);
  const x = await o.a.put(`${base}/tenants/${t2.id}/services/${elec.id}`, { mode: 'amount', amount: 30000 });
  assert.equal(x.status, 200, JSON.stringify(x.body));
  assert.equal((await o.a.post(`${base}/billing/${lastMonth}/generate`, {})).status, 201);
  const bills = (await o.a.get(`${base}/billing/${lastMonth}`)).body.bills;
  const total = (t) => bills.find((b) => b.tenant_id === t.id).total;
  assert.equal(total(t1), 750000);
  assert.equal(total(t2), 730000);

  // Back to meter: a per-tenant amount makes no sense there and is refused.
  const e2 = (await o.a.get(`${base}/services`)).body.services.find((v) => v.key === 'electricity');
  await o.a.del(`${base}/tenants/${t2.id}/services/${elec.id}`);
  assert.equal(
    (await o.a.patch(`${base}/services/${elec.id}`, { mode: 'meter', version: e2.version })).status,
    200,
  );
  assert.equal((await o.a.put(`${base}/tenants/${t1.id}/services/${elec.id}`, { mode: 'none' })).status, 409);
});

test('two PGs: each bills by its own services', async () => {
  const g = await setup();
  await g.set('food', 'charged', 300000);
  const p2 = await g.a.post('/properties', { name: `Second ${newMobile()}` });
  const h = await setup({ ...g, propertyId: p2.body.id });
  const a = await g.tenant();
  const b = await h.tenant();
  await g.gen(lastMonth);
  await h.gen(lastMonth);
  assert.deepEqual(linesOf(await g.billOf(lastMonth, a)), [
    ['rent', 800000],
    ['food', 300000],
  ]);
  assert.deepEqual(linesOf(await h.billOf(lastMonth, b)), [['rent', 800000]]);
  // A PG's service can't be used through another PG's address.
  const food = await g.svc('food');
  assert.equal((await h.except(b, food, { mode: 'none' })).status, 404);
});

test('who may change: PG services need PG settings; a tenant’s own amount needs the rent right', async () => {
  const g = await setup();
  await g.set('food', 'charged', 300000);
  const t = await g.tenant();
  const mobile = newMobile();
  const add = await g.a.post('/staff', {
    name: 'Care Taker',
    mobile,
    password: PASSWORD,
    access: [{ property_id: g.propertyId, role: 'caretaker' }],
  });
  assert.equal(add.status, 201, JSON.stringify(add.body));
  const c = agent(s.base);
  await c.post('/auth/login', { mobile, password: PASSWORD });
  assert.equal((await c.get(`${g.base}/services`)).status, 200, 'everyone may see them');
  assert.equal((await g.set('food', 'off', undefined, c)).status, 403);
  assert.equal((await c.post(`${g.base}/services`, { name: 'Gym', mode: 'included' })).status, 403);
  const food = await g.svc('food');
  assert.equal((await g.except(t, food, { mode: 'none' }, c)).status, 403);
  assert.equal((await c.del(`${g.base}/tenants/${t.id}/services/${food.id}`)).status, 403);
});

test('import: a food / laundry / parking column becomes an exception only where it differs', async () => {
  const g = await setup();
  await g.set('food', 'charged', 300000);
  const headers = ['Name', 'Mobile', 'Room', 'Bed', 'Move-in date', 'Food', 'Parking'];
  const row = (bed, food, parking) => [
    `T ${newMobile()}`,
    newMobile(),
    '101',
    bed,
    `01-${lastMonth.slice(5, 7)}-${lastMonth.slice(0, 4)}`,
    food,
    parking,
  ];
  const refused = await g.a.post(`${g.base}/tenants/import`, {
    headers,
    rows: [row('1', '3000', '500')],
    dry_run: true,
  });
  assert.equal(refused.body.ok, false);
  assert.match(JSON.stringify(refused.body.errors), /Parking is not offered/);
  const r = await g.a.post(`${g.base}/tenants/import`, {
    headers,
    rows: [row('1', '3000', ''), row('2', '2500', ''), row('3', '0', '')],
    dry_run: false,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const { rows } = await s.pool.query(
    `SELECT t.name, x.mode, x.amount FROM tenant_service_exceptions x JOIN tenants t ON t.id = x.tenant_id
      WHERE x.property_id = $1 ORDER BY x.amount DESC`,
    [g.propertyId],
  );
  assert.deepEqual(
    rows.map((x) => [x.mode, x.amount]),
    [
      ['amount', 250000],
      ['none', 0],
    ],
    'the ₹3,000 tenant just follows the PG',
  );
});

// ── Moving the old per-tenant amounts (migration 0015) ─────────────────────

test('upgrade: old per-tenant food / laundry / parking and room electricity move over; every bill is the same', async () => {
  const db = await createTestDatabase();
  const pool = createPool(testConfig(db.url));
  const dir = await mkdtemp(path.join(tmpdir(), 'apka-upgrade-'));
  try {
    for (const f of await readdir(MIGRATIONS_DIR))
      if (f.endsWith('.sql') && f < '0015') await copyFile(path.join(MIGRATIONS_DIR, f), path.join(dir, f));
    await migrate(pool, { dir });

    // The world before: amounts typed per tenant, electricity per room.
    const one = async (sql, params) => (await pool.query(sql, params)).rows[0];
    const acc = await one("INSERT INTO accounts (business_name) VALUES ('Old PG Co') RETURNING id");
    const pg = (name, facilities) =>
      one(
        'INSERT INTO properties (account_id, name, facilities) VALUES ($1, $2, $3) RETURNING id, account_id',
        [acc.id, name, facilities],
      );
    const P1 = await pg('Lotus', ['bike_parking']);
    const P2 = await pg('Lily', ['meals', 'wifi']);
    const P3 = await pg('Empty', []);
    const floor = (p) =>
      one(
        "INSERT INTO floors (account_id, property_id, name, sort_order) VALUES ($1, $2, 'G', 1) RETURNING id",
        [acc.id, p.id],
      );
    const room = async (p, f, no, mode, fixed = null) =>
      one(
        `INSERT INTO rooms (account_id, property_id, floor_id, room_no, sharing, ac, balcony, attached_bath,
                            rent_per_bed, elec_mode, elec_fixed_per_bed)
         VALUES ($1, $2, $3, $4, 2, false, false, true, 800000, $5, $6) RETURNING id`,
        [acc.id, p.id, f.id, no, mode, fixed],
      );
    const f1 = await floor(P1);
    for (const no of ['101', '102', '103']) await room(P1, f1, no, 'meter');
    const fixedRoom = await room(P1, f1, '104', 'fixed', 50000);
    const noneRoom = await room(P1, f1, '105', 'none');
    const f2 = await floor(P2);
    await room(P2, f2, '201', 'fixed', 40000);
    await room(P2, f2, '202', 'fixed', 40000);
    let k = 0;
    const tenant = (p, food, laundry, parking, status = 'active') =>
      one(
        `INSERT INTO tenants (account_id, property_id, name, mobile, move_in, notice_days, agreement_type,
                              food_charge, laundry_charge, parking_charge, status, cancel_reason, move_out)
         VALUES ($1, $2, $3, $4, '2026-01-01', 30, 'monthly', $5, $6, $7, $8, $9, $10) RETURNING *`,
        [
          acc.id,
          p.id,
          `T${++k}`,
          `+9198765${String(10000 + k).slice(-5)}`,
          food,
          laundry,
          parking,
          status,
          status === 'cancelled' ? 'Did not come' : null,
          status === 'left' ? '2026-03-31' : null,
        ],
      );
    // Lotus: most pay ₹3,000 food; one ₹2,500, one nothing; one who left paid ₹3,000.
    //        laundry: most pay nothing, one pays ₹500; parking: nobody pays (bike parking listed).
    const old = [];
    for (const x of [
      [300000, 0, 0],
      [300000, 0, 0],
      [300000, 50000, 0],
      [250000, 0, 0],
      [0, 0, 0],
      [300000, 0, 0, 'left'],
    ])
      old.push(await tenant(P1, ...x));
    // Lily: nobody pays food or anything (meals and Wi-Fi listed); a cancelled booking had food.
    old.push(await tenant(P2, 0, 0, 0));
    old.push(await tenant(P2, 100000, 0, 0, 'cancelled'));

    // Upgrade with the real migrations.
    const applied = await migrate(pool);
    assert.deepEqual(applied, ['0015_pg_services']);

    const modes = async (p) =>
      Object.fromEntries((await loadServices(pool, p.id)).map((x) => [x.key, [x.mode, x.amount]]));
    assert.deepEqual(await modes(P1), {
      electricity: ['meter', 0],
      food: ['charged', 300000],
      laundry: ['charged', 50000],
      parking: ['included', 0],
      wifi: ['off', 0],
    });
    assert.deepEqual(await modes(P2), {
      electricity: ['charged', 40000],
      food: ['included', 0],
      laundry: ['off', 0],
      parking: ['off', 0],
      wifi: ['included', 0],
    });
    assert.deepEqual((await modes(P3)).electricity, ['meter', 0], 'a PG without rooms: the default');

    // Every tenant pays exactly what they paid before, service by service and on the whole bill.
    for (const t of old) {
      const services = await loadServices(pool, t.property_id);
      const mine = (await loadExceptions(pool, t.property_id, [t.id])).get(t.id) || new Map();
      for (const key of ['food', 'laundry', 'parking'])
        assert.equal(
          monthlyAmount(
            services.find((x) => x.key === key),
            mine.get(services.find((x) => x.key === key).id),
          ),
          t[`${key}_charge`],
          `${t.name} ${key}`,
        );
      for (const [days, len] of [
        [30, 30],
        [13, 31],
      ]) {
        const before = buildLines({
          rent: 800000,
          food: t.food_charge,
          laundry: t.laundry_charge,
          parking: t.parking_charge,
          discount: 20000,
          days,
          len,
          gstPct: 12,
        });
        const now = buildLines({
          rent: 800000,
          charges: serviceCharges(services, mine),
          discount: 20000,
          days,
          len,
          gstPct: 12,
        });
        assert.deepEqual(now, before, `${t.name}: same bill, ${days} of ${len} days`);
      }
    }
    const kept = await pool.query('SELECT food_charge FROM tenants ORDER BY name');
    assert.deepEqual(
      kept.rows.map((x) => x.food_charge),
      [300000, 300000, 300000, 250000, 0, 300000, 0, 100000],
      'the old amounts are kept, untouched',
    );

    // Rooms: the PG's setting, or their own, exactly as before.
    const { rows: rooms } = await pool.query(
      'SELECT id, room_no, elec_mode, elec_fixed_per_bed, elec_own FROM rooms ORDER BY room_no',
    );
    assert.deepEqual(
      rooms.map((x) => [x.room_no, x.elec_mode, x.elec_fixed_per_bed, x.elec_own]),
      [
        ['101', 'meter', null, false],
        ['102', 'meter', null, false],
        ['103', 'meter', null, false],
        ['104', 'fixed', 50000, true],
        ['105', 'none', null, true],
        ['201', 'fixed', 40000, false],
        ['202', 'fixed', 40000, false],
      ],
    );
    assert.ok(rooms.some((x) => x.id === fixedRoom.id) && rooms.some((x) => x.id === noneRoom.id));
  } finally {
    await pool.end();
    await db.drop();
    await rm(dir, { recursive: true, force: true });
  }
});
