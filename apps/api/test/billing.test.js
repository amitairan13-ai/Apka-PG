// Milestone 5: monthly billing (brief §5 rules 3, 4, 5, 6, 7, 8, 10, 11) and the date edge cases.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  allocate,
  buildLines,
  dueDateFor,
  overlapDays,
  periodFor,
  proRata,
  splitByDays,
} from '../src/billing.js';
import { addMonths, todayIndia } from '../src/dates.js';
import { agent, newMobile, PASSWORD, signUpOwner, startTestApp, giveService } from './helpers.js';

let s;
before(async () => {
  s = await startTestApp();
});
after(async () => s.stop());

const today = todayIndia();
const thisMonth = today.slice(0, 7);
const nextMonth = addMonths(`${thisMonth}-01`, 1).slice(0, 7);

// ── The maths ────────────────────────────────────────────────────────────
test('periods: calendar months, February, leap years, anniversary move-ins on the 29th–31st', () => {
  assert.deepEqual(periodFor('calendar', '2026-01-31', '2026-02'), ['2026-02-01', '2026-02-28']);
  assert.deepEqual(periodFor('calendar', '2026-01-31', '2028-02'), ['2028-02-01', '2028-02-29']);
  assert.deepEqual(periodFor('anniversary', '2026-01-31', '2026-01'), ['2026-01-31', '2026-02-27']);
  assert.deepEqual(periodFor('anniversary', '2026-01-31', '2026-02'), ['2026-02-28', '2026-03-30']);
  assert.deepEqual(periodFor('anniversary', '2026-01-31', '2026-04'), ['2026-04-30', '2026-05-30']);
  assert.deepEqual(periodFor('anniversary', '2026-01-30', '2026-02'), ['2026-02-28', '2026-03-29']);
  assert.deepEqual(periodFor('anniversary', '2026-01-29', '2026-02'), ['2026-02-28', '2026-03-28']);
  assert.deepEqual(periodFor('anniversary', '2026-01-29', '2028-02'), ['2028-02-29', '2028-03-28']);
  assert.deepEqual(periodFor('anniversary', '2026-12-15', '2026-12'), ['2026-12-15', '2027-01-14']);
  // Periods follow each other with no gap and no overlap, for every move-in day, for 3 years.
  for (let day = 1; day <= 31; day++) {
    const mi = `2027-01-${String(day).padStart(2, '0')}`;
    let prevEnd = null;
    for (let i = 0; i < 36; i++) {
      const ym = addMonths('2027-01-01', i).slice(0, 7);
      const [a, b] = periodFor('anniversary', mi, ym);
      if (prevEnd) assert.equal(a, nextDay(prevEnd), `${mi} ${ym}: no gap, no overlap`);
      prevEnd = b;
    }
  }
  assert.equal(dueDateFor('calendar', 5, '2026-02', '2026-02-01', '2026-01-01'), '2026-02-05');
  assert.equal(
    dueDateFor('calendar', 5, '2026-02', '2026-02-01', '2026-02-20'),
    '2026-02-20',
    'never before move-in',
  );
  assert.equal(dueDateFor('anniversary', 5, '2026-02', '2026-02-28', '2026-01-31'), '2026-02-28');
  assert.equal(overlapDays('2026-09-01', '2026-09-30', '2026-09-15', null), 16);
  assert.equal(
    overlapDays('2026-09-01', '2026-09-30', '2026-09-10', '2026-09-20'),
    10,
    'leaving day not counted',
  );
  assert.equal(overlapDays('2026-09-01', '2026-09-30', '2026-09-10', '2026-09-10'), 0);
  assert.equal(overlapDays('2026-09-01', '2026-09-30', '2026-10-01', null), 0);
});
function nextDay(d) {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
}

test('pro-rata (rule 8) rounds to whole rupees (rule 4); a full month is charged exactly', () => {
  assert.equal(proRata(800000, 16, 30), 426700); // ₹4,266.67 → ₹4,267
  assert.equal(proRata(800000, 1, 31), 25800); // ₹258.06 → ₹258
  assert.equal(proRata(800050, 31, 31), 800050, 'full month keeps its paise');
  assert.equal(proRata(300, 1, 2), 200, '₹1.50 rounds half up to ₹2');
  assert.equal(proRata(0, 3, 30), 0);
  for (let i = 0; i < 2000; i++) {
    const full = Math.floor(Math.random() * 50_000_000);
    const len = 28 + Math.floor(Math.random() * 4);
    const days = 1 + Math.floor(Math.random() * len);
    const v = proRata(full, days, len);
    if (days < len) {
      assert.equal(v % 100, 0, 'whole rupees');
      assert.ok(Math.abs(v - (full * days) / len) <= 50, 'within 50 paise of exact');
    } else assert.equal(v, full);
  }
});

test('electricity split (rule 7): 1,000 random rooms — shares add up exactly, the rest goes to the longest stay', () => {
  for (let i = 0; i < 1000; i++) {
    const n = 1 + Math.floor(Math.random() * 8);
    const people = Array.from({ length: n }, (_, k) => ({
      id: `t${k}`,
      days: 1 + Math.floor(Math.random() * 31),
      order: k,
    }));
    const cost = Math.floor(Math.random() * 5_000_000);
    const shares = splitByDays(cost, people);
    const sum = [...shares.values()].reduce((a, b) => a + b, 0);
    assert.equal(sum, cost, 'adds up exactly');
    const top = people.reduce((a, b) => (b.days > a.days ? b : a));
    for (const p of people) {
      assert.ok(shares.get(p.id) >= 0);
      if (p.id !== top.id) assert.equal(shares.get(p.id) % 100, 0, 'whole rupees');
    }
  }
  const s3 = splitByDays(310000, [
    { id: 'a', days: 31, order: 0 },
    { id: 'b', days: 1, order: 1 },
  ]);
  assert.deepEqual([s3.get('a'), s3.get('b')], [300400, 9600]);
  const tie = splitByDays(10000, [
    { id: 'a', days: 10, order: 1 },
    { id: 'b', days: 10, order: 0 },
    { id: 'c', days: 10, order: 2 },
  ]);
  assert.deepEqual(
    [tie.get('a'), tie.get('b'), tie.get('c')],
    [3300, 3400, 3300],
    'tie: earliest gets the rest',
  );
});

test('bill lines: discount never below zero, GST on what is left', () => {
  const b = buildLines({
    rent: 800000,
    food: 300000,
    laundry: 0,
    parking: 50000,
    discount: 100000,
    days: 30,
    len: 30,
    gstPct: 12,
  });
  assert.deepEqual(
    b.lines.map((l) => [l.kind, l.amount]),
    [
      ['rent', 800000],
      ['food', 300000],
      ['parking', 50000],
      ['disc', -100000],
      ['gst', 126000],
    ],
  );
  assert.equal(b.total, 1176000);
  const big = buildLines({
    rent: 100000,
    food: 0,
    laundry: 0,
    parking: 0,
    discount: 500000,
    days: 30,
    len: 30,
  });
  assert.equal(big.total, 0);
  const part = buildLines({ rent: 800000, food: 0, laundry: 0, parking: 0, discount: 0, days: 16, len: 30 });
  assert.equal(part.lines[0].label, 'Rent · 16 of 30 days');
});

test('oldest due first (rule 10): 1,000 random histories', () => {
  for (let i = 0; i < 1000; i++) {
    const rows = [];
    let seq = 0;
    for (let k = 0; k < 12; k++) {
      const day = `2026-${String(1 + Math.floor(Math.random() * 11)).padStart(2, '0')}-0${1 + Math.floor(Math.random() * 9)}`;
      const charge = Math.random() < 0.5;
      rows.push({
        id: `r${k}`,
        kind: charge ? 'invoice' : 'payment',
        amount: (charge ? 1 : -1) * (100 + Math.floor(Math.random() * 100000)),
        entry_date: day,
        seq: ++seq,
        invoice_id: charge ? `i${k}` : null,
        due_date: charge ? day : null,
      });
    }
    // Some reversals.
    for (const r of rows.slice(0, 3))
      if (Math.random() < 0.5)
        rows.push({
          id: `x${r.id}`,
          kind: 'reversal',
          amount: -r.amount,
          entry_date: '2026-12-01',
          seq: ++seq,
          reverses_id: r.id,
        });
    const a = allocate(rows, { today: '2026-12-05', graceDays: 3 });
    assert.equal(
      a.dues,
      rows.reduce((x, r) => x + r.amount, 0),
      'dues = sum of rows',
    );
    const charged = a.charges.reduce((x, c) => x + c.amount, 0);
    const paid = a.charges.reduce((x, c) => x + c.paid, 0);
    assert.equal(charged - paid, Math.max(a.dues, 0) + Math.max(0, charged - paid - Math.max(a.dues, 0)));
    let seenDue = false;
    for (const c of a.charges) {
      assert.ok(c.paid >= 0 && c.paid <= c.amount);
      if (seenDue) assert.equal(c.paid, 0, 'nothing later is paid while something older is due');
      if (c.due > 0) seenDue = true;
    }
    if (a.dues <= 0)
      assert.ok(
        a.charges.every((c) => c.due === 0),
        'paid up or in advance: all paid',
      );
  }
});

// ── Bills through the app ────────────────────────────────────────────────
/** A PG billing from `first`: room 101 (meter, 3 beds), 102 (fixed ₹500/bed), 103 (included). Rent ₹8,000. */
async function setup({ cycle = 'calendar', first = '2026-09' } = {}) {
  const o = await signUpOwner(s.base, { pg_name: `Om Sai PG ${newMobile()}` });
  const base = `/properties/${o.propertyId}`;
  const set = await o.a.patch(base, { first_bill_month: first, billing_cycle: cycle });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const floor = (await o.a.post(`${base}/floors`, { name: 'Ground' })).body.id;
  const beds = {};
  const rooms = {};
  for (const [no, sharing, mode] of [
    ['101', 3, 'meter'],
    ['102', 2, 'fixed'],
    ['103', 2, 'none'],
  ]) {
    const r = await o.a.post(`${base}/rooms`, {
      floor_id: floor,
      room_nos: [no],
      sharing,
      ac: false,
      balcony: false,
      attached_bath: true,
      rent_per_bed: 800000,
      elec_mode: mode,
      ...(mode === 'fixed' ? { elec_fixed_per_bed: 50000 } : {}),
    });
    rooms[no] = r.body.rooms[0].id;
    for (const b of r.body.rooms[0].beds) beds[b.label] = b.id;
  }
  // food_charge: that tenant's own food amount (the PG offers food, included in rent).
  const tenant = async (name, bed, move_in, { food_charge, ...extra } = {}) => {
    const r = await o.a.post(`${base}/tenants`, {
      name,
      mobile: newMobile(),
      bed_id: beds[bed],
      move_in,
      ...extra,
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    if (food_charge) await giveService(o.a, base, r.body.id, 'food', food_charge);
    return r.body;
  };
  const gen = (ym, dry = false) => o.a.post(`${base}/billing/${ym}/generate`, { dry_run: dry });
  const reading = (ym, room, opening, closing, who = o.a) =>
    who.put(`${base}/meter-readings/${ym}/${rooms[room]}`, { opening, closing });
  const bills = async (ym) => (await o.a.get(`${base}/billing/${ym}`)).body.bills;
  const invoice = async (id) => (await o.a.get(`${base}/invoices/${id}`)).body;
  return { ...o, base, beds, rooms, tenant, gen, reading, bills, invoice };
}

const linesOf = (inv) => inv.lines.map((l) => [l.kind, l.amount]);

test('generate: pro-rata, extras, fixed electricity, then meter units split by bed-days; twice makes nothing new', async () => {
  const g = await setup();
  const C = await g.tenant('Chitra', '102-1', '2026-09-01', { food_charge: 300000, monthly_discount: 50000 });
  const A = await g.tenant('Anil', '101-1', '2026-09-15');
  const B = await g.tenant('Bina', '101-2', '2026-10-31');

  const preview = await g.gen('2026-09', true);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.count, 2);
  assert.equal((await g.bills('2026-09')).length, 0, 'preview saves nothing');

  const sep = await g.gen('2026-09');
  assert.equal(sep.status, 201, JSON.stringify(sep.body));
  assert.equal(sep.body.created, 2);
  const sepBills = await g.bills('2026-09');
  const byName = (list, n) => list.find((b) => b.tenant_name === n);
  const c9 = await g.invoice(byName(sepBills, 'Chitra').id);
  assert.equal(c9.invoice_no, 'OSP/INV/26-27/0001');
  assert.deepEqual(linesOf(c9), [
    ['rent', 800000],
    ['food', 300000],
    ['elec', 50000],
    ['disc', -50000],
  ]);
  assert.equal(c9.total, 1100000);
  assert.equal(c9.total_words, 'Rupees Eleven Thousand only');
  assert.equal(c9.due_date, '2026-09-05');
  const a9 = await g.invoice(byName(sepBills, 'Anil').id);
  assert.deepEqual(linesOf(a9), [['rent', 426700]], 'Sept 15–30: 16 of 30 days, whole rupees');
  assert.equal(a9.lines[0].label, 'Rent · 16 of 30 days');
  assert.equal(a9.due_date, '2026-09-15', 'due date never before move-in');

  const again = await g.gen('2026-09');
  assert.equal(again.status, 200);
  assert.equal(again.body.created, 0);
  assert.match(again.body.message, /All 2 bills for Sep 2026 already exist/);

  // October needs September's meter reading for room 101: nothing is made until it's entered.
  const blocked = await g.gen('2026-10');
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'MISSING_READINGS');
  assert.deepEqual(blocked.body.details.rooms, ['101']);
  assert.equal((await g.bills('2026-10')).length, 0, 'all or nothing');
  assert.equal((await g.gen('2026-10', true)).body.ok, false);
  assert.equal((await g.reading('2026-09', '101', 1100, 1000)).status, 400, 'closing below opening');
  assert.equal((await g.reading('2026-09', '101', 1000, 1100)).status, 200);
  const oct = await g.gen('2026-10');
  assert.equal(oct.status, 201, JSON.stringify(oct.body));
  const octBills = await g.bills('2026-10');
  const a10 = await g.invoice(byName(octBills, 'Anil').id);
  assert.deepEqual(linesOf(a10), [
    ['rent', 800000],
    ['elec', 100000],
  ]);
  assert.match(a10.lines[1].label, /room 101: 100 units × ₹10, 16 of 16 bed-days/);
  const b10 = await g.invoice(byName(octBills, 'Bina').id);
  assert.deepEqual(linesOf(b10), [['rent', 25800]], 'moved in on the 31st: 1 of 31 days');

  // The billed reading is locked, in the app and in the database.
  assert.equal((await g.reading('2026-09', '101', 1000, 1200)).status, 409);
  await assert.rejects(
    s.pool.query("UPDATE meter_readings SET closing = 1 WHERE month = '2026-09' AND property_id = $1", [
      g.propertyId,
    ]),
    /billed and can't change/,
  );

  // November: October's 310 units shared 31 : 1 bed-days, the rest to the longest stay.
  await g.reading('2026-10', '101', 1100, 1410);
  await g.gen('2026-11');
  const novBills = await g.bills('2026-11');
  const elecOf = async (n) =>
    (await g.invoice(byName(novBills, n).id)).lines.find((l) => l.kind === 'elec').amount;
  assert.equal(await elecOf('Anil'), 300400);
  assert.equal(await elecOf('Bina'), 9600);

  // Bed shift mid-month: Chitra moves into meter room 101 on 16 Nov — her Nov days count there.
  const shift = await g.a.post(`${g.base}/tenants/${C.id}/shift`, {
    version: C.version,
    bed_id: g.beds['101-3'],
    date: '2026-11-16',
  });
  assert.equal(shift.status, 200, JSON.stringify(shift.body));
  await g.reading('2026-11', '101', 1410, 1560);
  const dec = await g.gen('2026-12');
  assert.equal(dec.status, 201, JSON.stringify(dec.body));
  const decBills = await g.bills('2026-12');
  const decElec = async (n) =>
    (await g.invoice(byName(decBills, n).id)).lines.filter((l) => l.kind === 'elec');
  assert.deepEqual(
    (await decElec('Anil')).map((l) => l.amount),
    [60000],
  );
  assert.deepEqual(
    (await decElec('Bina')).map((l) => l.amount),
    [60000],
  );
  assert.deepEqual(
    (await decElec('Chitra')).map((l) => l.amount),
    [30000],
    '15 of 75 bed-days; no fixed charge any more',
  );
  assert.equal(A.name, 'Anil');
  assert.equal(B.name, 'Bina');
});

test('rule 3: bills, their lines and late fees are frozen in the database', async () => {
  const g = await setup();
  await g.tenant('Anil', '103-1', '2026-09-01');
  await g.gen('2026-09');
  const [bill] = await g.bills('2026-09');
  await assert.rejects(
    s.pool.query('UPDATE invoices SET total = 1 WHERE id = $1', [bill.id]),
    /can't be changed/,
  );
  await assert.rejects(
    s.pool.query('DELETE FROM invoice_lines WHERE invoice_id = $1', [bill.id]),
    /can't be changed/,
  );
  await assert.rejects(
    s.pool.query(
      "INSERT INTO rent_history (property_id, tenant_id, from_month, rent) VALUES ($1, $2, '2026-09', 1)",
      [g.propertyId, bill.tenant_id],
    ),
    /already billed/,
  );
  // Billing cycle can't change any more.
  const cyc = await g.a.patch(g.base, { billing_cycle: 'anniversary' });
  assert.equal(cyc.status, 409);
  assert.deepEqual(
    cyc.body.details.fields.map((f) => f.field),
    ['body.billing_cycle'],
  );
});

test('anniversary cycle: move-ins on the 29th, 30th and 31st through February', async () => {
  const g = await setup({ cycle: 'anniversary', first: '2026-01' });
  for (const [n, bed, day] of [
    ['Day31', '103-1', '2026-01-31'],
    ['Day30', '103-2', '2026-01-30'],
    ['Day29', '102-1', '2026-01-29'],
  ])
    await g.tenant(n, bed, day);
  assert.equal((await g.gen('2026-01')).status, 201);
  assert.equal((await g.gen('2026-02')).status, 201);
  const feb = await g.bills('2026-02');
  const periods = [];
  for (const b of feb) {
    const inv = await g.invoice(b.id);
    periods.push([b.tenant_name, inv.period_start, inv.period_end, inv.lines[0].amount]);
  }
  assert.deepEqual(periods.sort(), [
    ['Day29', '2026-02-28', '2026-03-28', 800000],
    ['Day30', '2026-02-28', '2026-03-29', 800000],
    ['Day31', '2026-02-28', '2026-03-30', 800000],
  ]);
  const jan = await g.bills('2026-01');
  const d31 = await g.invoice(jan.find((b) => b.tenant_name === 'Day31').id);
  assert.deepEqual(
    [d31.period_start, d31.period_end, d31.days, d31.period_days],
    ['2026-01-31', '2026-02-27', 28, 28],
  );
});

test('move-in and move-out in the same month: charged by the days stayed', async () => {
  const g = await setup();
  const t = await g.tenant('Short Stay', '103-1', '2026-09-10');
  await s.pool.query("UPDATE tenants SET move_out = '2026-09-20', status = 'left' WHERE id = $1", [t.id]);
  await g.gen('2026-09');
  const [bill] = await g.bills('2026-09');
  const inv = await g.invoice(bill.id);
  assert.deepEqual(linesOf(inv), [['rent', proRata(800000, 10, 30)]]);
  assert.equal(inv.lines[0].label, 'Rent · 10 of 30 days');
  assert.equal((await g.gen('2026-10')).body.created, 0, 'nothing after leaving');
});

test('which months: not before the first billing month, not beyond next month', async () => {
  const g = await setup();
  await g.tenant('Anil', '103-1', '2026-08-01');
  assert.equal((await g.gen('2026-08')).status, 400);
  assert.match((await g.gen('2026-08')).body.error, /Billing starts from Sep 2026/);
  const far = addMonths(`${nextMonth}-01`, 1).slice(0, 7);
  assert.equal((await g.gen(far)).status, 400);
  assert.equal((await g.gen('2026-13')).status, 404);
  assert.equal((await g.a.patch(g.base, { first_bill_month: far })).status, 400);
});

test('two people press Generate at the same moment: one set of bills', async () => {
  const g = await setup();
  for (let i = 1; i <= 2; i++) await g.tenant(`T${i}`, `103-${i}`, '2026-09-01');
  const [x, y] = await Promise.all([g.gen('2026-09'), g.gen('2026-09')]);
  assert.deepEqual([x.status, y.status].sort(), [200, 201]);
  const { rows } = await s.pool.query('SELECT count(*)::int AS n FROM invoices WHERE property_id = $1', [
    g.propertyId,
  ]);
  assert.equal(rows[0].n, 2);
  const { rows: l } = await s.pool.query(
    "SELECT count(*)::int AS n FROM ledger WHERE property_id = $1 AND kind = 'invoice'",
    [g.propertyId],
  );
  assert.equal(l[0].n, 2);
});

test('status oldest-first, and late fees (rule 11): once, only overdue, never after a waiver', async () => {
  const g = await setup();
  const A = await g.tenant('Anil', '103-1', '2026-09-01');
  const C = await g.tenant('Chitra', '103-2', '2026-09-01');
  await g.gen('2026-09');
  await g.gen('2026-10');
  const pay = (t, amount) =>
    g.a.post(`${g.base}/tenants/${t.id}/entries`, {
      type: 'payment',
      amount,
      mode: 'cash',
      date: today,
      idempotency_key: `k${Math.random().toString(36).slice(2)}xxxxxxxx`,
    });
  await pay(C, 800000); // pays Chitra's oldest bill (September) in full
  await pay(A, 1000000); // Anil: September in full, ₹2,000 towards October
  const acc = (await g.a.get(`${g.base}/tenants/${A.id}/account`)).body;
  assert.deepEqual(
    acc.bills.map((b) => [b.month, b.status, b.paid, b.due]),
    [
      ['2026-10', 'overdue', 200000, 600000],
      ['2026-09', 'paid', 800000, 0],
    ],
  );
  assert.equal(acc.overdue, 600000);

  const dry = await g.a.post(`${g.base}/billing/2026-10/late-fees`, { dry_run: true });
  assert.deepEqual(dry.body.fees.map((f) => [f.tenant.name, f.unpaid, f.fee]).sort(), [
    ['Anil', 600000, 20000],
    ['Chitra', 800000, 20000],
  ]);
  assert.equal(
    (await g.a.post(`${g.base}/billing/2026-09/late-fees`, {})).body.count,
    0,
    'September is paid',
  );
  const go = await g.a.post(`${g.base}/billing/2026-10/late-fees`, {});
  assert.equal(go.body.count, 2);
  assert.equal((await g.a.post(`${g.base}/billing/2026-10/late-fees`, {})).body.count, 0, 'once per bill');
  // Waive Chitra's fee: it is never charged again.
  const cAcc = (await g.a.get(`${g.base}/tenants/${C.id}/account`)).body;
  const fee = cAcc.entries.find((e) => e.kind === 'latefee');
  assert.match(fee.label, /^Late fee · OSP\/INV\/26-27\/000/);
  assert.equal(
    (await g.a.post(`${g.base}/entries/${fee.id}/reverse`, { reason: 'First time, waived' })).status,
    200,
  );
  assert.equal(
    (await g.a.post(`${g.base}/billing/2026-10/late-fees`, {})).body.count,
    0,
    'a waived fee stays waived',
  );
  await assert.rejects(
    s.pool.query(
      `INSERT INTO ledger (account_id, property_id, tenant_id, group_id, bucket, kind, amount, entry_date, invoice_id, created_by)
       SELECT account_id, property_id, tenant_id, gen_random_uuid(), 'dues', 'latefee', 100, entry_date, invoice_id, created_by
         FROM ledger WHERE id = $1`,
      [fee.id],
    ),
    /ledger_once_per_invoice/,
  );
  // Cancelling Anil's October bill cancels its late fee too, and nothing stays owed on it.
  const aAcc = (await g.a.get(`${g.base}/tenants/${A.id}/account`)).body;
  const octBill = aAcc.bills.find((x) => x.month === '2026-10');
  const octRow = (await g.invoice(octBill.id)).ledger_id;
  const cancel = await g.a.post(`${g.base}/entries/${octRow}/reverse`, { reason: 'Wrong bill' });
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(cancel.body.dues, -200000, 'his ₹2,000 towards October is now in advance');
  assert.equal(cancel.body.entries.filter((x) => x.kind === 'reversal').length, 2, 'bill + late fee');
  assert.equal(cancel.body.bills.find((x) => x.month === '2026-10').status, 'cancelled');
  assert.equal((await g.invoice(octBill.id)).status, 'cancelled');
  // A bill not yet past due date + grace gets no fee.
  await g.a.patch(g.base, { grace_days: 60 });
  const cur = await g.a.post(`${g.base}/billing/2026-11/late-fees`, { dry_run: true });
  assert.equal(cur.body.count, 0);
});

test('rent revision only for months not yet billed; the bill after uses the new rent', async () => {
  const g = await setup();
  const t = await g.tenant('Anil', '103-1', '2026-09-01');
  await g.gen('2026-09');
  const billed = await g.a.post(`${g.base}/tenants/${t.id}/rent`, { from_month: '2026-09', rent: 900000 });
  assert.equal(billed.status, 409);
  assert.deepEqual(
    billed.body.details.fields.map((f) => f.field),
    ['body.from_month'],
  );
  const ok = await g.a.post(`${g.base}/tenants/${t.id}/rent`, { from_month: '2026-10', rent: 900000 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(
    ok.body.rent_history.map((r) => [r.from_month, r.rent]),
    [
      ['2026-09', 800000],
      ['2026-10', 900000],
    ],
  );
  await g.gen('2026-10');
  const [oct] = await g.bills('2026-10');
  assert.equal(oct.total, 900000);
  // After billing, editing the move-in date (which would move the starting rent) is refused.
  const detail = (await g.a.get(`${g.base}/tenants/${t.id}`)).body;
  const edit = await g.a.patch(`${g.base}/tenants/${t.id}`, {
    version: detail.version,
    move_in: '2026-09-05',
  });
  assert.equal(edit.status, 409);
  assert.match(edit.body.error, /already has bills/);
});

test('roles and other owners: caretaker reads meters and views bills only', async () => {
  const g = await setup();
  await g.tenant('Anil', '101-1', '2026-09-01');
  const mobile = newMobile();
  await g.a.post('/staff', {
    name: 'Raju',
    mobile,
    role: 'caretaker',
    password: PASSWORD,
    property_ids: [g.propertyId],
  });
  const care = agent(s.base);
  await care.post('/auth/login', { mobile, password: PASSWORD });
  assert.equal((await g.reading('2026-09', '101', 10, 20, care)).status, 200);
  assert.equal((await care.post(`${g.base}/billing/2026-10/generate`, {})).status, 403);
  assert.equal((await care.post(`${g.base}/billing/2026-10/late-fees`, {})).status, 403);
  assert.equal((await g.gen('2026-10')).status, 201);
  const [bill] = await g.bills('2026-10');
  assert.equal((await care.get(`${g.base}/invoices/${bill.id}`)).status, 200);
  assert.equal((await care.get(`${g.base}/billing/2026-10`)).status, 200);
  const t = (await g.a.get(`${g.base}/tenants`)).body[0];
  assert.equal(
    (await care.post(`${g.base}/tenants/${t.id}/rent`, { from_month: '2027-01', rent: 1 })).status,
    403,
  );
  assert.equal((await care.patch(g.base, { late_fee: 0 })).status, 403);

  const other = await setup();
  assert.equal((await other.a.get(`${other.base}/invoices/${bill.id}`)).status, 404);
  assert.equal((await other.a.get(`${g.base}/invoices/${bill.id}`)).status, 404);
  assert.equal((await other.a.post(`${g.base}/billing/2026-10/generate`, {})).status, 404);
  assert.equal(
    (await other.a.put(`${other.base}/meter-readings/2026-09/${g.rooms['101']}`, { opening: 1, closing: 2 }))
      .status,
    404,
  );
});

test('bill page and its WhatsApp link; bed map shows only overdue dues', async () => {
  const g = await setup();
  await g.tenant('Anil', '103-1', '2026-09-01');
  await g.gen('2026-09');
  const [bill] = await g.bills('2026-09');
  const inv = await g.invoice(bill.id);
  assert.equal(inv.status, 'overdue');
  assert.match(inv.pg.name, /^Om Sai PG/);
  const link = await g.a.post(`${g.base}/invoices/${bill.id}/link`);
  const pub = await agent(s.base).get(`/r/${link.body.token}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.body.type, 'invoice');
  assert.equal(pub.body.invoice_no, inv.invoice_no);
  assert.doesNotMatch(JSON.stringify(pub.body), /\+91|mobile|link/);
  await g.a.post(`${g.base}/invoices/${bill.id}/link/off`);
  assert.equal((await agent(s.base).get(`/r/${link.body.token}`)).status, 404);

  let map = (await g.a.get(`${g.base}/rooms`)).body.rooms.flatMap((r) => r.beds);
  assert.equal(map.find((b) => b.tenant).dues, true, 'September bill is overdue');
  // A bill made today, still within due date + grace, doesn't turn the bed red.
  const fresh = await setup({ first: thisMonth });
  await fresh.a.patch(fresh.base, { grace_days: 60, due_day: 28 });
  await fresh.tenant('New', '103-1', `${thisMonth}-01`);
  assert.equal((await fresh.gen(thisMonth)).status, 201);
  map = (await fresh.a.get(`${fresh.base}/rooms`)).body.rooms.flatMap((r) => r.beds);
  assert.equal(map.find((b) => b.tenant).dues, false);
  const list = (await fresh.a.get(`${fresh.base}/tenants`)).body;
  assert.ok(list[0].dues > 0 && list[0].overdue === 0);
});

test('500 tenants billed in one go, within seconds', async () => {
  const g = await setup();
  const floor = (await g.a.post(`${g.base}/floors`, { name: 'Block B' })).body.id;
  const rooms = [];
  for (let start = 1; start <= 100; start += 50) {
    const r = await g.a.post(`${g.base}/rooms`, {
      floor_id: floor,
      room_nos: Array.from({ length: 50 }, (_, i) => `B${start + i}`),
      sharing: 5,
      ac: true,
      balcony: false,
      attached_bath: true,
      rent_per_bed: 600000,
      elec_mode: 'meter',
    });
    rooms.push(...r.body.rooms);
  }
  const headers = ['Name', 'Mobile', 'Room', 'Bed', 'Move-in date'];
  const rows = [];
  for (let i = 0; i < 100; i++)
    for (let b = 1; b <= 5; b++)
      rows.push([`T ${i}-${b}`, `8${100000000 + i * 10 + b}`, `B${i + 1}`, String(b), '01-09-2026']);
  assert.equal((await g.a.post(`${g.base}/tenants/import`, { headers, rows, dry_run: false })).status, 201);
  assert.equal((await g.gen('2026-09')).status, 201);
  for (const [i, r] of rooms.entries())
    assert.equal(
      (await g.a.put(`${g.base}/meter-readings/2026-09/${r.id}`, { opening: 0, closing: 100 + i })).status,
      200,
    );
  const started = Date.now();
  const oct = await g.gen('2026-10');
  assert.equal(oct.status, 201, JSON.stringify(oct.body).slice(0, 300));
  assert.equal(oct.body.created, 500);
  assert.ok(Date.now() - started < 30_000, `took ${Date.now() - started} ms`);
  const { rows: sums } = await s.pool.query(
    `SELECT sum(l.amount)::bigint AS s FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id
      WHERE i.property_id = $1 AND i.month = '2026-10' AND l.kind = 'elec'`,
    [g.propertyId],
  );
  const units = rooms.reduce((x, r, i) => x + 100 + i, 0);
  assert.equal(sums[0].s, units * 1000, 'electricity shares add up to every room’s bill exactly');
});

test('no server errors during the billing tests', () => {
  const errs = s.logs.filter((l) => /"level":"error"/.test(l));
  assert.deepEqual(errs, []);
});
