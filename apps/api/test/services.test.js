// Services set once per PG (brief Part 5, 5.2a): food, laundry, parking, Wi-Fi, housekeeping,
// electricity, the PG's own. Every tenant inherits them; a tenant differs only through an exception
// (with a reason) or, where the PG lets tenants choose, their choice. Changes count from a month.
// Includes the 5.2a test list and moving the old per-tenant amounts (migrations 0015, 0016).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildLines, proRata } from '../src/billing.js';
import { addMonths, todayIndia } from '../src/dates.js';
import { createPool } from '../src/db/pool.js';
import { migrate, MIGRATIONS_DIR } from '../src/db/migrate.js';
import {
  loadExceptions,
  loadServices,
  monthlyAmount,
  serviceCharges,
  tenantCharge,
} from '../src/services.js';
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
const nextMonth = addMonths(`${thisMonth}-01`, 1).slice(0, 7);
const linesOf = (inv) => inv.lines.map((l) => [l.kind, l.amount]);
const labelled = (inv) => inv.lines.map((l) => [l.kind, l.label, l.amount]);
const daysIn = (ym) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();

/** A PG billing from last month: rooms 101, 102 (3 beds each, no electricity), rent ₹8,000. */
async function setup(o = null, { rooms = ['101', '102'], sharing = 3 } = {}) {
  o ??= await signUpOwner(s.base, { pg_name: `Sai PG ${newMobile()}` });
  const base = `/properties/${o.propertyId}`;
  assert.equal((await o.a.patch(base, { first_bill_month: lastMonth })).status, 200);
  const floor = (await o.a.post(`${base}/floors`, { name: 'Ground' })).body.id;
  const r = await o.a.post(`${base}/rooms`, {
    floor_id: floor,
    room_nos: rooms,
    sharing,
    ac: false,
    balcony: false,
    attached_bath: true,
    rent_per_bed: 800000,
    elec_mode: 'none',
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const beds = r.body.rooms.flatMap((x) => x.beds.map((b) => b.id));
  const services = async () => (await o.a.get(`${base}/services`)).body.services;
  const svc = async (key) => (await services()).find((x) => x.key === key || x.name === key);
  const set = async (key, mode, amount, extra = {}, who = o.a) => {
    const x = await svc(key);
    return who.patch(`${base}/services/${x.id}`, {
      mode,
      ...(amount !== undefined ? { amount } : {}),
      ...extra,
      version: x.version,
    });
  };
  let n = 0;
  const tenant = async (move_in = `${lastMonth}-01`, extra = {}) => {
    const t = await o.a.post(`${base}/tenants`, {
      name: `Tenant ${newMobile()}`,
      mobile: newMobile(),
      move_in,
      bed_id: beds[n++],
      ...extra,
    });
    assert.equal(t.status, 201, JSON.stringify(t.body));
    return t.body;
  };
  const except = (t, service, body, who = o.a) =>
    who.put(`${base}/tenants/${t.id}/services/${service.id}`, body);
  const back = (t, service, from) =>
    o.a.del(`${base}/tenants/${t.id}/services/${service.id}${from ? `?from_month=${from}` : ''}`);
  const gen = (ym) => o.a.post(`${base}/billing/${ym}/generate`, {});
  const billOf = async (ym, t) => {
    const list = (await o.a.get(`${base}/billing/${ym}`)).body.bills;
    const b = list.find((x) => x.tenant_id === t.id);
    return b ? (await o.a.get(`${base}/invoices/${b.id}`)).body : null;
  };
  const detail = async (t) => (await o.a.get(`${base}/tenants/${t.id}`)).body;
  return { ...o, base, beds, services, svc, set, tenant, except, back, gen, billOf, detail };
}

test('sign-up: defaults are saved (nothing offered, electricity included in rent); a new PG can copy them', async () => {
  const g = await setup();
  const list = await g.services();
  assert.deepEqual(
    list.map((x) => [x.key, x.mode, x.amount]),
    [
      ['electricity', 'included', 0],
      ['food', 'off', 0],
      ['laundry', 'off', 0],
      ['parking', 'off', 0],
      ['wifi', 'off', 0],
      ['housekeeping', 'off', 0],
    ],
  );
  // No amounts at sign-up: "charged" may wait for its rate (5.2a).
  const noRate = await g.set('food', 'charged');
  assert.equal(noRate.status, 200, JSON.stringify(noRate.body));
  assert.equal(noRate.body.rate_set, false);
  assert.equal((await g.set('food', 'charged', 300000)).status, 200);
  assert.equal((await g.set('laundry', 'optin', 80000, { default_opt_in: false })).status, 200);
  assert.equal((await g.set('electricity', 'charged', 60000)).status, 200);
  const extra = await g.a.post(`${g.base}/services`, { name: 'Gym', mode: 'charged', amount: 30000 });
  assert.equal(extra.status, 201, JSON.stringify(extra.body));
  assert.equal(
    (await g.a.post(`${g.base}/services`, { name: 'Housekeeping', mode: 'included' })).status,
    409,
    'housekeeping is a standard service now',
  );

  const copy = await g.a.post('/properties', { name: `Copy ${newMobile()}`, copy_from: g.propertyId });
  assert.equal(copy.status, 201);
  const copied = (await g.a.get(`/properties/${copy.body.id}/services`)).body.services;
  assert.deepEqual(
    copied.map((x) => [x.key, x.name, x.mode, x.amount, x.default_opt_in]),
    [
      ['electricity', 'Electricity', 'charged', 60000, true],
      ['food', 'Food', 'charged', 300000, true],
      ['laundry', 'Laundry', 'optin', 80000, false],
      ['parking', 'Parking', 'off', 0, true],
      ['wifi', 'Wi-Fi', 'off', 0, true],
      ['housekeeping', 'Housekeeping', 'off', 0, true],
      ['custom', 'Gym', 'charged', 30000, true],
    ],
  );
  const fresh = await g.a.post('/properties', { name: `Fresh ${newMobile()}` });
  const plain = (await g.a.get(`/properties/${fresh.body.id}/services`)).body.services;
  assert.equal(plain.find((x) => x.key === 'food').mode, 'off', 'without copy: the defaults');

  const { rows } = await s.pool.query(
    "SELECT detail FROM audit_log WHERE property_id = $1 AND action = 'service.edit' ORDER BY id",
    [g.propertyId],
  );
  assert.equal(rows.length, 4, 'every change is in the activity log');
  assert.equal(rows[0].detail.from.words, 'not offered');
  assert.equal(rows[0].detail.to.words, 'charged to everyone, rate not set yet');
  assert.equal(rows[1].detail.to.words, 'charged to everyone, ₹3,000 a month', 'old → new');
});

// 5.2a test: each mode × each service — invoice lines exactly right.
test('each mode × each service: not offered, included (₹0 line), charged to everyone, tenant chooses', async () => {
  const keys = ['food', 'laundry', 'parking', 'wifi', 'housekeeping', 'Gym'];
  const price = {
    food: 300000,
    laundry: 80000,
    parking: 50000,
    wifi: 40000,
    housekeeping: 30000,
    Gym: 20000,
  };
  const kind = {
    food: 'food',
    laundry: 'laundry',
    parking: 'parking',
    wifi: 'wifi',
    housekeeping: 'service',
    Gym: 'service',
  };
  const name = {
    food: 'Food',
    laundry: 'Laundry',
    parking: 'Parking',
    wifi: 'Wi-Fi',
    housekeeping: 'Housekeeping',
    Gym: 'Gym',
  };
  for (const mode of ['off', 'included', 'charged', 'optin']) {
    const g = await setup();
    const gym = await g.a.post(`${g.base}/services`, { name: 'Gym', mode: 'included' });
    assert.equal(gym.status, 201);
    for (const k of keys) {
      if (k === 'Gym' && mode === 'off') {
        assert.equal((await g.set(k, 'off')).status, 400, 'a PG’s own service is stopped, not “not offered”');
        continue;
      }
      const r = await g.set(k, mode, mode === 'charged' || mode === 'optin' ? price[k] : undefined);
      assert.equal(r.status, 200, `${mode} ${k}: ${JSON.stringify(r.body)}`);
    }
    const services = await g.services();
    // A: follows the PG. B: at move-in said no to everything they could choose.
    const a = await g.tenant();
    const choices = services
      .filter((x) => x.mode === 'optin')
      .map((x) => ({ service_id: x.id, take: false }));
    const b = await g.tenant(undefined, { services: choices });
    assert.equal((await g.gen(lastMonth)).status, 201, mode);
    const expectA = [['rent', 'Rent', 800000]];
    for (const k of keys) {
      const m = k === 'Gym' && mode === 'off' ? 'included' : mode;
      if (m === 'included') expectA.push([kind[k], `${name[k]} — included in rent`, 0]);
      if (m === 'charged' || m === 'optin') expectA.push([kind[k], name[k], price[k]]);
    }
    assert.deepEqual(
      labelled(await g.billOf(lastMonth, a)),
      expectA,
      `${mode}: the tenant who follows the PG`,
    );
    const expectB = mode === 'optin' ? [['rent', 'Rent', 800000]] : expectA;
    assert.deepEqual(labelled(await g.billOf(lastMonth, b)), expectB, `${mode}: the tenant who said no`);
    if (mode !== 'optin')
      assert.equal(choices.length, 0, 'nothing to choose unless the PG lets tenants choose');
  }
});

test('tenant chooses: asked at move-in (PG default pre-ticked), changed later from a month; food plans', async () => {
  const g = await setup();
  assert.equal((await g.set('laundry', 'optin', 80000)).status, 200, 'default: takes it');
  const food = await g.set('food', 'charged', undefined, {
    plans: [
      { name: 'Veg', amount: 300000 },
      { name: 'Non-veg', amount: 350000 },
    ],
    default_plan: 'Veg',
  });
  assert.equal(food.status, 200, JSON.stringify(food.body));
  assert.deepEqual(food.body.plans, [
    { code: 'veg', name: 'Veg', amount: 300000 },
    { code: 'non-veg', name: 'Non-veg', amount: 350000 },
  ]);
  const laundry = await g.svc('laundry');
  const yes = await g.tenant(); // unanswered: the PG default (takes it)
  const no = await g.tenant(undefined, { services: [{ service_id: laundry.id, take: false }] });
  const nonVeg = await g.tenant(undefined, { services: [{ service_id: food.body.id, plan: 'non-veg' }] });
  const bad = await g.a.post(`${g.base}/tenants`, {
    name: 'X',
    mobile: newMobile(),
    move_in: `${lastMonth}-01`,
    bed_id: g.beds[5],
    services: [{ service_id: food.body.id, take: false }],
  });
  assert.equal(bad.status, 400, 'everyone gets food here: not a choice');
  assert.equal((await g.gen(lastMonth)).status, 201);
  assert.deepEqual(labelled(await g.billOf(lastMonth, yes)), [
    ['rent', 'Rent', 800000],
    ['food', 'Food (Veg)', 300000],
    ['laundry', 'Laundry', 80000],
  ]);
  assert.deepEqual(linesOf(await g.billOf(lastMonth, no)), [
    ['rent', 800000],
    ['food', 300000],
  ]);
  assert.deepEqual(labelled(await g.billOf(lastMonth, nonVeg)).slice(1, 2), [
    ['food', 'Food (Non-veg)', 350000],
  ]);
  const page = (await g.detail(no)).services.find((x) => x.key === 'laundry');
  assert.deepEqual(
    [page.take, page.why, page.is_exception],
    [false, 'doesn’t take it', false],
    'a choice, not an exception',
  );

  // From this month, "no" takes laundry: last month's bill stays as it is.
  const r = await g.except(no, laundry, { mode: 'optin', from_month: thisMonth });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const early = await g.except(no, laundry, { mode: 'none', from_month: lastMonth });
  assert.equal(early.status, 400, 'a month already billed can’t change');
  assert.match(early.body.error, /already made/);
  assert.equal((await g.gen(thisMonth)).status, 201);
  assert.deepEqual(linesOf(await g.billOf(thisMonth, no)), [
    ['rent', 800000],
    ['food', 300000],
    ['laundry', 80000],
  ]);
  assert.deepEqual(linesOf(await g.billOf(lastMonth, no)), [
    ['rent', 800000],
    ['food', 300000],
  ]);
});

// 5.2a test: 100 tenants, "charged — everyone": all get the line with no per-tenant entry.
test('100 tenants, charged to everyone: all 100 get the line with nothing typed per tenant; one exception gets none', async () => {
  const rooms = Array.from({ length: 10 }, (_, i) => String(301 + i));
  const g = await setup(null, { rooms, sharing: 10 });
  assert.equal((await g.set('food', 'charged', 300000)).status, 200);
  const headers = ['Name', 'Mobile', 'Room', 'Bed', 'Move-in date'];
  const rows = [];
  for (const room of rooms)
    for (let bed = 1; bed <= 10; bed++)
      rows.push([
        `T ${room}-${bed}`,
        newMobile(),
        room,
        String(bed),
        `01-${lastMonth.slice(5, 7)}-${lastMonth.slice(0, 4)}`,
      ]);
  const imp = await g.a.post(`${g.base}/tenants/import`, { headers, rows, dry_run: false });
  assert.equal(imp.status, 201, JSON.stringify(imp.body).slice(0, 500));
  assert.equal(imp.body.count, 100);
  const { rows: typed } = await s.pool.query(
    'SELECT count(*)::int AS n FROM tenant_service_exceptions WHERE property_id = $1',
    [g.propertyId],
  );
  assert.equal(typed[0].n, 0, 'no per-tenant entry at all');
  const list = (await g.a.get(`${g.base}/tenants`)).body;
  const one = list.find((t) => t.name === 'T 301-1');
  const food = await g.svc('food');
  const ex = await g.except(one, food, { mode: 'none', reason: 'Eats at office' });
  assert.equal(ex.status, 200, JSON.stringify(ex.body));
  assert.equal((await g.gen(lastMonth)).status, 201);
  const { rows: lines } = await s.pool.query(
    `SELECT count(*) FILTER (WHERE l.kind = 'food')::int AS food, count(DISTINCT i.id)::int AS bills,
            count(*) FILTER (WHERE l.kind = 'food' AND l.amount = 300000)::int AS full
       FROM invoices i JOIN invoice_lines l ON l.invoice_id = i.id WHERE i.property_id = $1`,
    [g.propertyId],
  );
  assert.deepEqual(lines[0], { food: 99, bills: 100, full: 99 });
  assert.deepEqual(linesOf(await g.billOf(lastMonth, one)), [['rent', 800000]]);
  const listed = (await g.a.get(`${g.base}/services/exceptions`)).body.exceptions;
  assert.deepEqual(
    listed.map((x) => [x.tenant.name, x.service.name, x.mode, x.reason]),
    [['T 301-1', 'Food', 'none', 'Eats at office']],
    'Settings → Services → tenants with exceptions',
  );
});

// 5.2a test: mode or rate change mid-year — only invoices from the chosen month change.
test('a change from a later month: earlier bills are identical byte for byte; the preview says who changes', async () => {
  const g = await setup();
  await g.set('food', 'charged', 300000);
  await g.set('laundry', 'included');
  const a = await g.tenant();
  const b = await g.tenant();
  const c = await g.tenant();
  const food = await g.svc('food');
  await g.except(c, food, { mode: 'amount', amount: 250000, reason: 'Lunch only' });
  assert.equal((await g.gen(lastMonth)).status, 201);
  const before = await Promise.all([a, b, c].map((t) => g.billOf(lastMonth, t)));

  // Preview first: nothing is saved.
  const f = await g.svc('food');
  const preview = await g.a.post(`${g.base}/services/${f.id}/preview`, {
    mode: 'charged',
    amount: 330000,
    from_month: nextMonth,
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(
    preview.body.message,
    `From ${new Date(`${nextMonth}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })}: adds ₹300 a month for 2 tenants; 1 tenant with exceptions is not changed. Bills already made stay as they are.`,
  );
  assert.equal((await g.svc('food')).amount, 300000, 'a preview saves nothing');
  const tooEarly = await g.set('food', 'charged', 330000, { from_month: lastMonth });
  assert.equal(tooEarly.status, 400, 'last month is billed already');

  const r = await g.set('food', 'charged', 330000, { from_month: nextMonth });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.amount, 300000, 'this month: still the old price');
  assert.deepEqual(
    r.body.upcoming.map((x) => [x.from_month, x.amount]),
    [[nextMonth, 330000]],
  );
  await g.set('laundry', 'off', undefined, { from_month: nextMonth });

  assert.equal((await g.gen(thisMonth)).status, 201);
  assert.equal((await g.gen(nextMonth)).status, 201);
  assert.deepEqual(linesOf(await g.billOf(thisMonth, a)), [
    ['rent', 800000],
    ['food', 300000],
    ['laundry', 0],
  ]);
  assert.deepEqual(linesOf(await g.billOf(nextMonth, a)), [
    ['rent', 800000],
    ['food', 330000],
  ]);
  assert.deepEqual(linesOf(await g.billOf(nextMonth, c)), [
    ['rent', 800000],
    ['food', 250000],
  ]);
  const after_ = await Promise.all([a, b, c].map((t) => g.billOf(lastMonth, t)));
  assert.equal(JSON.stringify(after_), JSON.stringify(before), 'earlier bills: byte for byte the same');

  // A change for a month now billed can't be cancelled; one not billed yet can.
  await g.set('food', 'charged', 340000, { from_month: addMonths(`${nextMonth}-01`, 1).slice(0, 7) });
  const up = (await g.svc('food')).upcoming;
  const later = up.find((x) => x.amount === 340000);
  assert.equal((await g.a.del(`${g.base}/services/${food.id}/changes/${later.id}`)).status, 200);
  assert.equal(
    (await g.svc('food')).upcoming.some((x) => x.id === later.id),
    false,
  );
  const { rows } = await s.pool.query(
    'SELECT count(*)::int AS n FROM property_service_changes WHERE service_id = $1 AND cancelled_at IS NOT NULL',
    [food.id],
  );
  assert.equal(rows[0].n, 1, 'cancelled, kept');
});

// 5.2a test: "charged" with no rate ⇒ generation blocked, nothing made, no crash.
test('charged with no rate set: bills are refused with a clear message, nothing is made', async () => {
  const g = await setup();
  assert.equal((await g.set('food', 'charged')).status, 200);
  assert.equal((await g.set('wifi', 'optin', undefined, { default_opt_in: false })).status, 200);
  const t = await g.tenant();
  const dry = await g.a.post(`${g.base}/billing/${lastMonth}/generate`, { dry_run: true });
  assert.equal(dry.status, 200);
  assert.equal(dry.body.ok, false);
  assert.deepEqual(dry.body.unpriced, ['Food'], 'Wi-Fi: nobody takes it, so it doesn’t hold bills up');
  const r = await g.gen(lastMonth);
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'RATE_NOT_SET');
  assert.equal(r.body.error, 'Set the Food rate in Settings → Services first. No bills were made.');
  const { rows } = await s.pool.query('SELECT count(*)::int AS n FROM invoices WHERE property_id = $1', [
    g.propertyId,
  ]);
  assert.equal(rows[0].n, 0);
  // A move-out settlement can't charge ₹0 food either.
  const pv = await g.a.post(`${g.base}/tenants/${t.id}/settlement`, {
    version: (await g.detail(t)).version,
    dry_run: true,
    move_out: `${lastMonth}-20`,
    waive_short_notice: true,
    waive_reason: 'test',
  });
  assert.equal(pv.status, 409, JSON.stringify(pv.body));
  assert.equal(pv.body.code, 'RATE_NOT_SET');
  assert.equal((await g.set('food', 'charged', 300000)).status, 200);
  assert.equal((await g.gen(lastMonth)).status, 201);
  assert.deepEqual(linesOf(await g.billOf(lastMonth, t)), [
    ['rent', 800000],
    ['food', 300000],
  ]);
});

// 5.2a test: pro-rata for mid-month move-in on every charged service.
test('part months: every charged service by the days stayed; included stays ₹0', async () => {
  const g = await setup();
  await g.a.post(`${g.base}/services`, { name: 'Gym', mode: 'charged', amount: 25000 });
  await g.set('food', 'charged', 300000);
  await g.set('laundry', 'optin', 80000);
  await g.set('parking', 'charged', 50000);
  await g.set('wifi', 'charged', 60000);
  await g.set('housekeeping', 'included');
  const t = await g.tenant(`${lastMonth}-16`);
  assert.equal((await g.gen(lastMonth)).status, 201);
  const bill = await g.billOf(lastMonth, t);
  const len = daysIn(lastMonth);
  const days = len - 15;
  const expect = buildLines({
    rent: 800000,
    charges: [
      { kind: 'food', label: 'Food', full: 300000 },
      { kind: 'laundry', label: 'Laundry', full: 80000 },
      { kind: 'parking', label: 'Parking', full: 50000 },
      { kind: 'wifi', label: 'Wi-Fi', full: 60000 },
      { kind: 'service', label: 'Housekeeping — included in rent', included: true },
      { kind: 'service', label: 'Gym', full: 25000 },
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
  assert.equal(bill.lines[1].amount, proRata(300000, days, len));
  assert.equal(bill.lines[5].amount, 0);
});

test('exceptions: need a reason; doesn’t take it, a different amount; survive a price change; back on the PG price from a month', async () => {
  const g = await setup();
  await g.set('food', 'charged', 300000);
  await g.set('parking', 'charged', 100000);
  const a = await g.tenant();
  const b = await g.tenant();
  const food = await g.svc('food');
  const parking = await g.svc('parking');
  // 5.2a test: an exception with a reason is saved; without one it is refused.
  const noReason = await g.except(a, parking, { mode: 'none' });
  assert.equal(noReason.status, 400);
  assert.equal(noReason.body.details.fields[0].field, 'body.reason');
  assert.equal(
    (await g.except(a, parking, { mode: 'none', reason: '   ' })).status,
    400,
    'blank is no reason',
  );
  assert.equal((await g.except(a, parking, { mode: 'none', reason: 'No vehicle' })).status, 200);
  const x = await g.except(b, food, { mode: 'amount', amount: 250000, reason: 'Lunch only' });
  assert.equal(x.status, 200, JSON.stringify(x.body));
  const shown = x.body.services.find((v) => v.key === 'food');
  assert.deepEqual([shown.exception.reason, shown.is_exception, shown.monthly], ['Lunch only', true, 250000]);
  assert.equal((await g.except(b, food, { mode: 'amount', reason: 'x' })).status, 400, 'an amount is needed');
  assert.equal((await g.except(b, food, { mode: 'amount', amount: 6000000, reason: 'x' })).status, 400);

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

  // Back on the PG price from this month; the old exception keeps last month (never deleted).
  assert.equal((await g.back(b, food, lastMonth)).status, 400, 'last month is billed already');
  const r = await g.back(b, food);
  assert.equal(r.status, 200);
  assert.equal(r.body.services.find((v) => v.key === 'food').monthly, 320000);
  assert.equal((await g.gen(thisMonth)).status, 201);
  assert.deepEqual(linesOf(await g.billOf(thisMonth, b)), [
    ['rent', 800000],
    ['food', 320000],
    ['parking', 120000],
  ]);
  const { rows } = await s.pool.query(
    'SELECT mode, amount, to_month, ended_at IS NOT NULL AS cancelled FROM tenant_service_exceptions WHERE tenant_id = $1',
    [b.id],
  );
  assert.deepEqual(rows, [{ mode: 'amount', amount: 250000, to_month: lastMonth, cancelled: false }]);
  const log = await s.pool.query(
    "SELECT detail FROM audit_log WHERE property_id = $1 AND action = 'tenant.service_exception' ORDER BY id",
    [g.propertyId],
  );
  assert.equal(log.rows.length, 3);
  assert.deepEqual(log.rows[2].detail.from, { mode: 'amount', amount: 250000, plan: null });
  assert.equal(log.rows[2].detail.to, 'pg');
});

// 5.2a test: bulk opt-in/out from the chosen month only, logged per tenant.
test('bulk: turn a “tenant chooses” service on or off for many tenants from a month; logged per tenant', async () => {
  const g = await setup();
  await g.set('food', 'optin', 300000, { default_opt_in: false });
  const ts = [await g.tenant(), await g.tenant(), await g.tenant()];
  const food = await g.svc('food');
  assert.equal(food.takers, 0);
  assert.equal((await g.gen(lastMonth)).status, 201);
  const ids = [ts[0].id, ts[1].id];
  const early = await g.a.post(`${g.base}/services/${food.id}/choices`, {
    tenant_ids: ids,
    take: true,
    from_month: lastMonth,
  });
  assert.equal(early.status, 400, 'a billed month can’t change');
  const r = await g.a.post(`${g.base}/services/${food.id}/choices`, { tenant_ids: ids, take: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.from_month, thisMonth, 'default: the first month not billed yet');
  assert.equal(r.body.changed, 2);
  const again = await g.a.post(`${g.base}/services/${food.id}/choices`, { tenant_ids: ids, take: true });
  assert.equal(again.body.changed, 0, 'already on: nothing new');
  assert.equal((await g.svc('food')).takers, 2);
  // And off again for one, from next month.
  const off = await g.a.post(`${g.base}/services/${food.id}/choices`, {
    tenant_ids: [ts[1].id],
    take: false,
    from_month: nextMonth,
  });
  assert.equal(off.body.changed, 1);
  assert.equal((await g.gen(thisMonth)).status, 201);
  assert.equal((await g.gen(nextMonth)).status, 201);
  const foodOf = async (ym, t) =>
    (await g.billOf(ym, t)).lines.filter((l) => l.kind === 'food').map((l) => l.amount);
  assert.deepEqual(await Promise.all(ts.map((t) => foodOf(lastMonth, t))), [[], [], []]);
  assert.deepEqual(await Promise.all(ts.map((t) => foodOf(thisMonth, t))), [[300000], [300000], []]);
  assert.deepEqual(await Promise.all(ts.map((t) => foodOf(nextMonth, t))), [[300000], [], []]);
  const { rows } = await s.pool.query(
    `SELECT detail->>'name' AS name, detail->>'from_month' AS m FROM audit_log
      WHERE property_id = $1 AND action = 'tenant.service_exception' ORDER BY id`,
    [g.propertyId],
  );
  // Tenants are handled in a fixed order (by id, so two bulk changes never deadlock): compare as sets.
  assert.deepEqual(
    rows.map((x) => `${x.name} ${x.m}`).sort(),
    [`${ts[0].name} ${thisMonth}`, `${ts[1].name} ${thisMonth}`, `${ts[1].name} ${nextMonth}`].sort(),
  );
  // Only for "tenant chooses" services.
  await g.set('wifi', 'charged', 50000);
  const wifi = await g.svc('wifi');
  assert.equal(
    (await g.a.post(`${g.base}/services/${wifi.id}/choices`, { tenant_ids: ids, take: false })).status,
    409,
  );
  // Another PG's tenant can't be slipped in.
  const other = await setup();
  const stranger = await other.tenant();
  assert.equal(
    (await g.a.post(`${g.base}/services/${food.id}/choices`, { tenant_ids: [stranger.id], take: true }))
      .status,
    404,
  );
});

test('not offered any more: refused while current tenants have their own amount, with their names', async () => {
  const g = await setup();
  await g.set('food', 'charged', 300000);
  const t = await g.tenant();
  const food = await g.svc('food');
  await g.except(t, food, { mode: 'amount', amount: 200000, reason: 'Agreed' });
  const r = await g.set('food', 'off');
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'PENDING');
  assert.deepEqual(r.body.details.names, [t.name]);
  await g.back(t, food);
  assert.equal((await g.set('food', 'off')).status, 200);
  assert.equal((await g.gen(lastMonth)).status, 201);
  assert.deepEqual(linesOf(await g.billOf(lastMonth, t)), [['rent', 800000]]);
  assert.equal((await g.set('electricity', 'off')).status, 400, 'electricity is never “not offered”');
  assert.equal((await g.set('electricity', 'optin')).status, 400);
  assert.equal((await g.set('food', 'meter')).status, 400, 'only electricity is by meter');
  assert.equal(
    (await g.set('laundry', 'charged', undefined, { plans: [{ name: 'A', amount: 1 }] })).status,
    400,
  );
  const stale = await g.a.patch(`${g.base}/services/${food.id}`, { mode: 'included', version: 1 });
  assert.equal(stale.status, 409, 'someone changed it meanwhile');
});

test('a service of the PG’s own: on the bill, renamed, stopped from the next bill; history stays', async () => {
  const g = await setup();
  const add = await g.a.post(`${g.base}/services`, { name: 'Gym', mode: 'charged', amount: 30000 });
  assert.equal(add.status, 201);
  assert.equal(
    (await g.a.post(`${g.base}/services`, { name: 'gym', mode: 'included' })).status,
    409,
    'same name twice',
  );
  assert.equal((await g.a.post(`${g.base}/services`, { name: 'Food', mode: 'included' })).status, 409);
  const t = await g.tenant();
  assert.equal((await g.gen(lastMonth)).status, 201);
  assert.deepEqual(labelled(await g.billOf(lastMonth, t)), [
    ['rent', 'Rent', 800000],
    ['service', 'Gym', 30000],
  ]);
  const gym = await g.svc('Gym');
  const ren = await g.a.patch(`${g.base}/services/${gym.id}`, {
    mode: 'charged',
    amount: 30000,
    name: 'Fitness room',
    version: gym.version,
  });
  assert.equal(ren.status, 200, JSON.stringify(ren.body));
  assert.equal(ren.body.name, 'Fitness room');
  await g.except(t, ren.body, { mode: 'amount', amount: 10000, reason: 'Mornings only' });
  assert.equal((await g.a.post(`${g.base}/services/${gym.id}/stop`)).status, 409, 'an own amount is open');
  await g.back(t, ren.body);
  const stop = await g.a.post(`${g.base}/services/${gym.id}/stop`);
  assert.equal(stop.status, 200);
  assert.equal(stop.body.stopped, true);
  assert.ok(!(await g.services()).some((x) => x.id === gym.id), 'not listed any more');
  assert.equal((await g.gen(thisMonth)).status, 201);
  assert.deepEqual(linesOf(await g.billOf(thisMonth, t)), [['rent', 800000]]);
  assert.equal((await g.billOf(lastMonth, t)).lines[1].label, 'Gym', 'the old bill still shows it');
  const { rows } = await s.pool.query(
    'SELECT stopped_at IS NOT NULL AS stopped FROM property_services WHERE id = $1',
    [gym.id],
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
  assert.equal(follows.elec_mode, 'none', 'no setting given: the PG’s (included in rent)');
  assert.equal(follows.elec_own, false);
  const own = (await room('202', { elec_mode: 'meter' })).body.rooms[0];
  assert.equal(own.elec_own, true);

  const list = (await o.a.get(`${base}/services`)).body;
  assert.equal(list.rooms_with_own_electricity, 1);
  const elec = list.services.find((x) => x.key === 'electricity');
  const pv = await o.a.post(`${base}/services/${elec.id}/preview`, { mode: 'charged', amount: 50000 });
  assert.equal(
    pv.body.message,
    '1 room change from the next bill made; 1 room with their own setting is not changed.',
  );
  const r = await o.a.patch(`${base}/services/${elec.id}`, {
    mode: 'charged',
    amount: 50000,
    version: elec.version,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rooms = (await o.a.get(`${base}/rooms`)).body.rooms;
  const byNo = (no) => rooms.find((x) => x.room_no === no);
  assert.deepEqual([byNo('201').elec_mode, byNo('201').elec_fixed_per_bed], ['fixed', 50000]);
  assert.deepEqual([byNo('202').elec_mode, byNo('202').elec_own], ['meter', true], 'its own setting is kept');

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
  const x = await o.a.put(`${base}/tenants/${t2.id}/services/${elec.id}`, {
    mode: 'amount',
    amount: 30000,
    reason: 'Uses no AC',
  });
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
  assert.equal(
    (await o.a.put(`${base}/tenants/${t1.id}/services/${elec.id}`, { mode: 'none', reason: 'x' })).status,
    409,
  );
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
  assert.equal((await h.except(b, food, { mode: 'none', reason: 'x' })).status, 404);
  assert.equal((await h.a.post(`${h.base}/services/${food.id}/preview`, { mode: 'off' })).status, 404);
});

test('who may change: PG services need PG settings; a tenant’s own amount needs the rent right', async () => {
  const g = await setup();
  await g.set('food', 'optin', 300000);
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
  assert.equal((await c.get(`${g.base}/services/exceptions`)).status, 200);
  assert.equal((await g.set('food', 'off', undefined, {}, c)).status, 403);
  assert.equal((await c.post(`${g.base}/services`, { name: 'Gym', mode: 'included' })).status, 403);
  const food = await g.svc('food');
  assert.equal((await g.except(t, food, { mode: 'none', reason: 'x' }, c)).status, 403);
  assert.equal((await c.del(`${g.base}/tenants/${t.id}/services/${food.id}`)).status, 403);
  assert.equal(
    (await c.post(`${g.base}/services/${food.id}/choices`, { tenant_ids: [t.id], take: false })).status,
    403,
  );
  assert.equal((await c.del(`${g.base}/services/${food.id}/changes/${food.id}`)).status, 403);
});

test('import: a food / laundry / parking column becomes an exception only where it differs', async () => {
  const g = await setup();
  await g.set('food', 'charged', 300000);
  await g.set('laundry', 'optin', 50000, { default_opt_in: false });
  const headers = ['Name', 'Mobile', 'Room', 'Bed', 'Move-in date', 'Food', 'Parking', 'Laundry'];
  const row = (bed, food, parking, laundry = '') => [
    `T ${newMobile()}`,
    newMobile(),
    '101',
    bed,
    `01-${lastMonth.slice(5, 7)}-${lastMonth.slice(0, 4)}`,
    food,
    parking,
    laundry,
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
    rows: [row('1', '3000', '', '500'), row('2', '2500', ''), row('3', '0', '')],
    dry_run: false,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const { rows } = await s.pool.query(
    `SELECT x.mode, x.amount, x.reason FROM tenant_service_exceptions x WHERE x.property_id = $1
      ORDER BY x.amount DESC, x.mode`,
    [g.propertyId],
  );
  assert.deepEqual(
    rows.map((x) => [x.mode, x.amount, x.reason]),
    [
      ['amount', 250000, 'From the import file'],
      ['none', 0, 'From the import file'],
      ['optin', 0, 'From the import file'],
    ],
    'the ₹3,000 tenant just follows the PG; laundry ₹500 at the PG price = they take it',
  );
});

// ── Moving the old per-tenant amounts (migrations 0015 and 0016) ──────────────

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
    assert.deepEqual(applied, ['0015_pg_services', '0016_services_modes', '0017_tenant_app']);

    const modes = async (p) =>
      Object.fromEntries((await loadServices(pool, p.id)).map((x) => [x.key, [x.mode, x.amount]]));
    assert.deepEqual(await modes(P1), {
      electricity: ['meter', 0],
      food: ['charged', 300000],
      laundry: ['charged', 50000],
      parking: ['included', 0],
      wifi: ['off', 0],
      housekeeping: ['off', 0],
    });
    assert.deepEqual(await modes(P2), {
      electricity: ['charged', 40000],
      food: ['included', 0],
      laundry: ['off', 0],
      parking: ['off', 0],
      wifi: ['included', 0],
      housekeeping: ['off', 0],
    });
    assert.deepEqual((await modes(P3)).electricity, ['meter', 0], 'a PG without rooms: the default then');

    // Every tenant pays exactly what they paid before, service by service and on the whole bill,
    // in any month (exceptions moved over count from the start).
    for (const t of old)
      for (const month of ['2026-01', '2027-06']) {
        const services = await loadServices(pool, t.property_id, { month });
        const mine =
          (await loadExceptions(pool, t.property_id, { tenantIds: [t.id], month })).get(t.id) || new Map();
        for (const key of ['food', 'laundry', 'parking']) {
          const svc = services.find((x) => x.key === key);
          assert.equal(monthlyAmount(svc, mine.get(svc.id)), t[`${key}_charge`], `${t.name} ${key}`);
          if (t[`${key}_charge`]) assert.ok(!tenantCharge(svc, mine.get(svc.id)).unpriced);
        }
        for (const [days, len] of [
          [30, 30],
          [13, 31],
        ]) {
          const old_ = buildLines({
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
          assert.deepEqual(now, old_, `${t.name}: same bill, ${days} of ${len} days`);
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

// Seen on staging (Dec 2026): a PG with no rooms yet, listed before a PG with rooms, stopped
// migration 0015 ("type of parameter … (paise) does not match … (bigint)") and the server.
test('upgrade: a PG with no rooms before a PG with rooms still moves over', async () => {
  const db = await createTestDatabase();
  const pool = createPool(testConfig(db.url));
  const dir = await mkdtemp(path.join(tmpdir(), 'apka-upgrade-'));
  try {
    for (const f of await readdir(MIGRATIONS_DIR))
      if (f.endsWith('.sql') && f < '0015') await copyFile(path.join(MIGRATIONS_DIR, f), path.join(dir, f));
    await migrate(pool, { dir });
    const one = async (sql, params) => (await pool.query(sql, params)).rows[0];
    const acc = await one("INSERT INTO accounts (business_name) VALUES ('Order PG Co') RETURNING id");
    const pg = (name) =>
      one('INSERT INTO properties (account_id, name) VALUES ($1, $2) RETURNING id', [acc.id, name]);
    const empty1 = await pg('No rooms yet');
    const full = await pg('Has rooms');
    const empty2 = await pg('No rooms either');
    const f = await one(
      "INSERT INTO floors (account_id, property_id, name, sort_order) VALUES ($1, $2, 'G', 1) RETURNING id",
      [acc.id, full.id],
    );
    for (const no of ['1', '2'])
      await pool.query(
        `INSERT INTO rooms (account_id, property_id, floor_id, room_no, sharing, ac, balcony, attached_bath,
                            rent_per_bed, elec_mode, elec_fixed_per_bed)
         VALUES ($1, $2, $3, $4, 2, false, false, true, 800000, 'fixed', 45000)`,
        [acc.id, full.id, f.id, no],
      );

    assert.deepEqual(await migrate(pool), ['0015_pg_services', '0016_services_modes', '0017_tenant_app']);
    const elec = async (p) => (await loadServices(pool, p.id)).find((x) => x.key === 'electricity');
    assert.deepEqual([(await elec(empty1)).mode, (await elec(empty1)).amount], ['meter', 0]);
    assert.deepEqual([(await elec(full)).mode, (await elec(full)).amount], ['charged', 45000]);
    assert.deepEqual([(await elec(empty2)).mode, (await elec(empty2)).amount], ['meter', 0]);
  } finally {
    await pool.end();
    await db.drop();
    await rm(dir, { recursive: true, force: true });
  }
});
