// Milestone 6: notice, move-out settlement, agreements (brief §5 rules 13 and 14).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  daysInMonth,
  meterParts,
  meterShares,
  noticeServed,
  proRata,
  shortenedTotal,
  shortNoticeCharge,
} from '../src/billing.js';
import { addDays, addMonths, todayIndia } from '../src/dates.js';
import { agent, newMobile, PASSWORD, signUpOwner, startTestApp, giveService } from './helpers.js';

let s;
before(async () => {
  s = await startTestApp();
});
after(async () => s.stop());

const today = todayIndia();
const ym = (n) => addMonths(`${today.slice(0, 7)}-01`, n).slice(0, 7);
const day = Number(today.slice(8, 10));
let keyNo = 0;
const key = () => `moveout-key-${Date.now()}-${++keyNo}`.padEnd(20, 'x');

// ── The maths ────────────────────────────────────────────────────────────
test('short notice: rent × short days ÷ 30 in whole rupees; days served from the notice date', () => {
  assert.equal(shortNoticeCharge(800000, 11), 293300); // ₹2,933.33 → ₹2,933
  assert.equal(shortNoticeCharge(800000, 30), 800000);
  assert.equal(shortNoticeCharge(800000, 45), 1200000, 'a 45-day notice period can cost more than a month');
  assert.equal(shortNoticeCharge(0, 10), 0);
  assert.equal(shortNoticeCharge(800000, 0), 0);
  assert.deepEqual(noticeServed('2026-12-01', '2026-12-31', 30), { served: 30, short: 0 });
  assert.deepEqual(noticeServed('2026-12-01', '2026-12-20', 30), { served: 19, short: 11 });
  assert.deepEqual(noticeServed(null, '2026-12-20', 30), { served: 0, short: 30 }, 'no notice at all');
  assert.deepEqual(noticeServed('2026-12-20', '2026-12-20', 0), { served: 0, short: 0 });
  assert.deepEqual(noticeServed('2027-01-05', '2026-12-20', 30), { served: 0, short: 30 });
});

test('a bill cut short at move-out: unused days come back; meter electricity stays; discount and GST follow', () => {
  const lines = [
    { kind: 'rent', full_month_amount: 800000, amount: 800000 },
    { kind: 'food', full_month_amount: 300000, amount: 300000 },
    { kind: 'elec', full_month_amount: null, amount: 75000, label: 'meter' },
    { kind: 'elec', full_month_amount: 50000, amount: 50000, label: 'fixed' },
    { kind: 'disc', full_month_amount: -100000, amount: -100000 },
  ];
  // 19 of 31 days: rent 4,903, food 1,839, fixed 306, meter 750 as billed, discount −613.
  assert.equal(
    shortenedTotal(lines, { newDays: 19, len: 31, gstPct: 0 }),
    490300 + 183900 + 75000 + 30600 - 61300,
  );
  assert.equal(shortenedTotal(lines, { newDays: 0, len: 31, gstPct: 0 }), 75000, 'left before the period');
  assert.equal(shortenedTotal(lines, { newDays: 31, len: 31, gstPct: 0 }), 1125000, 'no change');
  const g = shortenedTotal([{ kind: 'rent', full_month_amount: 1000000, amount: 1000000 }], {
    newDays: 15,
    len: 30,
    gstPct: 12,
  });
  assert.equal(g, 560000);
});

test('meter split at move-out readings: 1,000 random rooms — the parts add up to the room exactly', () => {
  for (let i = 0; i < 1000; i++) {
    const m = `2027-0${1 + Math.floor(Math.random() * 9)}`;
    const len = daysInMonth(m);
    const nCuts = Math.floor(Math.random() * 3);
    const dates = [
      ...new Set(Array.from({ length: nCuts }, () => 2 + Math.floor(Math.random() * (len - 1)))),
    ].sort((a, b) => a - b);
    let r = Math.floor(Math.random() * 10000);
    const opening = r;
    const cuts = dates.map((d) => ({
      cut_date: `${m}-${String(d).padStart(2, '0')}`,
      reading: (r += Math.floor(Math.random() * 300)),
    }));
    const closing = r + Math.floor(Math.random() * 300);
    const people = Array.from({ length: 1 + Math.floor(Math.random() * 4) }, (_, k) => {
      const from = 1 + Math.floor(Math.random() * len);
      const to = Math.random() < 0.5 ? null : from + 1 + Math.floor(Math.random() * (len - from + 1));
      const iso = (d) => (d > len ? addDays(`${m}-${len}`, d - len) : `${m}-${String(d).padStart(2, '0')}`);
      return { id: `p${k}`, order: k, stays: [{ from: iso(from), to: to ? iso(to) : null }] };
    });
    const parts = meterParts(m, opening, closing, cuts);
    assert.equal(
      parts.reduce((x, p) => x + p.units, 0),
      closing - opening,
    );
    const shares = meterShares(parts, 1000, people);
    const billedParts = parts.filter((p) =>
      people.some((x) => x.stays.some((st) => st.from < p.to && (!st.to || st.to > p.from))),
    );
    const sum = [...shares.values()].reduce((x, y) => x + y.amount, 0);
    assert.equal(
      sum,
      billedParts.reduce((x, p) => x + p.units * 1000, 0),
      'every part someone stayed in is paid in full',
    );
  }
});

// ── Through the app ──────────────────────────────────────────────────────
async function setup({ first = ym(-2), roomMode = 'none' } = {}) {
  const o = await signUpOwner(s.base, { pg_name: `Om Sai PG ${newMobile()}` });
  const base = `/properties/${o.propertyId}`;
  assert.equal((await o.a.patch(base, { first_bill_month: first })).status, 200);
  const floor = (await o.a.post(`${base}/floors`, { name: 'Ground' })).body.id;
  const r = await o.a.post(`${base}/rooms`, {
    floor_id: floor,
    room_nos: ['101'],
    sharing: 3,
    ac: false,
    balcony: false,
    attached_bath: true,
    rent_per_bed: 800000,
    elec_mode: roomMode,
  });
  const room = r.body.rooms[0];
  const beds = room.beds.map((b) => b.id);
  // food_charge: that tenant's own food amount (the PG offers food, included in rent).
  const tenant = async (name, bed, move_in, { food_charge, ...extra } = {}) => {
    const x = await o.a.post(`${base}/tenants`, {
      name,
      mobile: newMobile(),
      bed_id: beds[bed],
      move_in,
      ...extra,
    });
    assert.equal(x.status, 201, JSON.stringify(x.body));
    if (food_charge) await giveService(o.a, base, x.body.id, 'food', food_charge);
    return x.body;
  };
  const detail = async (t) => (await o.a.get(`${base}/tenants/${t.id}`)).body;
  const pay = (t, type, amount, extra = {}) =>
    o.a.post(`${base}/tenants/${t.id}/entries`, {
      type,
      amount,
      mode: 'cash',
      date: today,
      idempotency_key: key(),
      ...extra,
    });
  const settle = async (t, body, who = o.a) =>
    who.post(`${base}/tenants/${t.id}/settlement`, { version: (await detail(t)).version, ...body });
  const ALL = { inspected: true, keys: true, belongings: true };
  const account = async (t) => (await o.a.get(`${base}/tenants/${t.id}/account`)).body;
  return { ...o, base, room, beds, tenant, detail, pay, settle, ALL, account };
}

test('notice: warnings first (short notice, lock-in), then saved; bed shows On notice; withdraw with a reason', async () => {
  const g = await setup();
  const t = await g.tenant('Anil', 0, `${ym(-2)}-01`, { lock_in_months: 6, deposit_agreed: 1000000 });
  const d = await g.detail(t);
  const body = { version: d.version, notice_date: addDays(today, -5), last_day: addDays(today, 5) };
  const dry = await g.a.post(`${g.base}/tenants/${t.id}/notice`, { ...body, dry_run: true });
  assert.equal(dry.status, 200);
  assert.equal(dry.body.warnings.served, 10);
  assert.equal(dry.body.warnings.short, 20);
  assert.equal(dry.body.warnings.charge, shortNoticeCharge(800000, 20));
  assert.equal(dry.body.warnings.lock_in_until, addMonths(`${ym(-2)}-01`, 6));
  assert.equal(dry.body.warnings.lock_in_broken, true);
  assert.equal((await g.detail(t)).notice_date, null, 'the preview saves nothing');
  assert.equal(
    (await g.a.post(`${g.base}/tenants/${t.id}/notice`, { ...body, notice_date: addDays(today, 1) })).status,
    400,
    'no future notice',
  );
  assert.equal(
    (await g.a.post(`${g.base}/tenants/${t.id}/notice`, { ...body, last_day: addDays(today, -6) })).status,
    400,
    'leaving before the notice',
  );
  const ok = await g.a.post(`${g.base}/tenants/${t.id}/notice`, body);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.tenant.state, 'notice');
  assert.equal(ok.body.tenant.expected_out, addDays(today, 5));
  const bed = (await g.a.get(`${g.base}/rooms`)).body.rooms[0].beds[0];
  assert.equal(bed.status, 'notice');
  const mo = (await g.a.get(`${g.base}/move-out`)).body;
  assert.deepEqual(
    mo.on_notice.map((x) => [x.name, x.short]),
    [['Anil', 20]],
  );
  assert.equal((await g.a.post(`${g.base}/tenants/${t.id}/notice`, body)).status, 409, 'old version');
  const w = await g.a.post(`${g.base}/tenants/${t.id}/notice/withdraw`, {
    version: ok.body.tenant.version,
    reason: 'Decided to stay',
  });
  assert.equal(w.status, 200);
  assert.equal(w.body.state, 'staying');
  // A booking can't give notice.
  const b = await g.tenant('Later', 1, addDays(today, 3));
  const bd = await g.detail(b);
  assert.equal(
    (
      await g.a.post(`${g.base}/tenants/${b.id}/notice`, {
        version: bd.version,
        notice_date: today,
        last_day: addDays(today, 30),
      })
    ).status,
    409,
  );
});

test('settlement: unused days credited, short notice charged, deposit pays the dues, the rest refunded', async () => {
  const g = await setup();
  const t = await g.tenant('Anil', 0, `${ym(-2)}-01`, { deposit_agreed: 2000000 });
  for (const m of [ym(-2), ym(-1), ym(0)])
    assert.equal((await g.a.post(`${g.base}/billing/${m}/generate`, {})).status, 201);
  await g.pay(t, 'deposit', 2000000);
  await g.pay(t, 'payment', 1600000); // the two past months
  const d = await g.detail(t);
  await g.a.post(`${g.base}/tenants/${t.id}/notice`, {
    version: d.version,
    notice_date: addDays(today, -10),
    last_day: today,
  });

  const preview = await g.settle(t, { dry_run: true, move_out: today });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const w = preview.body;
  const len = daysInMonth(ym(0));
  const credit = 800000 - proRata(800000, day - 1, len);
  const short = shortNoticeCharge(800000, 20);
  assert.deepEqual(
    w.items.map((x) => [x.kind, x.amount]),
    [...(credit ? [['credit', -credit]] : []), ['short_notice', short]],
  );
  assert.equal(w.balance_before, 800000);
  assert.equal(w.final_dues, 800000 - credit + short);
  assert.equal(w.deposit_held, 2000000);
  assert.equal(w.adjusted, w.final_dues);
  assert.equal(w.refund, 2000000 - w.final_dues);
  assert.equal(w.still_owed, 0);
  assert.equal(w.ready, true);
  assert.equal((await g.detail(t)).status, 'active', 'the preview saves nothing');

  // Checklist and refund details are required.
  assert.deepEqual(
    (await g.settle(t, { move_out: today })).body.details.fields.map((f) => f.field),
    ['body.checklist'],
  );
  assert.deepEqual(
    (await g.settle(t, { move_out: today, checklist: g.ALL, refund_mode: 'upi' })).body.details.fields.map(
      (f) => f.field,
    ),
    ['body.refund_reference'],
  );
  assert.equal(
    (await g.settle(t, { move_out: today, checklist: { ...g.ALL, keys: false }, refund_mode: 'cash' }))
      .status,
    400,
  );
  const done = await g.settle(t, {
    move_out: today,
    checklist: g.ALL,
    refund_mode: 'upi',
    refund_reference: 'utr 5501',
  });
  assert.equal(done.status, 201, JSON.stringify(done.body));
  assert.equal(done.body.refund, w.refund);
  assert.equal(done.body.refund_reference, 'UTR5501');

  const after_ = await g.account(t);
  assert.equal(after_.dues, 0);
  assert.equal(after_.deposit_held, 0);
  const dt = await g.detail(t);
  assert.equal(dt.status, 'left');
  assert.equal(dt.move_out, today);
  assert.equal(dt.settlement_id, done.body.id);
  const bed = (await g.a.get(`${g.base}/rooms`)).body.rooms[0].beds[0];
  assert.equal(bed.status, 'vacant', 'the bed is free');
  assert.equal((await g.settle(t, { move_out: today, checklist: g.ALL })).status, 409, 'settled once');
  // No more bills for them.
  assert.equal((await g.a.post(`${g.base}/billing/${ym(1)}/generate`, {})).body.created ?? 0, 0);
  await assert.rejects(
    s.pool.query('UPDATE settlements SET still_owed = 0 WHERE id = $1', [done.body.id]),
    /can't be changed/,
  );
  await assert.rejects(
    s.pool.query('DELETE FROM settlements WHERE id = $1', [done.body.id]),
    /can't be changed/,
  );
  // Its entries can't be reversed one by one, nor its bills cancelled.
  const row = after_.entries.find((e) => e.kind === 'charge');
  assert.equal((await g.a.post(`${g.base}/entries/${row.id}/reverse`, { reason: 'x' })).status, 409);
  const bill = after_.entries.find((e) => e.kind === 'invoice');
  assert.match(
    (await g.a.post(`${g.base}/entries/${bill.id}/reverse`, { reason: 'x' })).body.error,
    /settled/,
  );

  // The statement, and its WhatsApp link without the phone number.
  const st = (await g.a.get(`${g.base}/settlements/${done.body.id}`)).body;
  assert.equal(st.type, 'settlement');
  const link = await g.a.post(`${g.base}/settlements/${done.body.id}/link`);
  const pub = await agent(s.base).get(`/r/${link.body.token}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.body.type, 'settlement');
  assert.equal(pub.body.refund, w.refund);
  assert.doesNotMatch(JSON.stringify(pub.body), /\+91|checklist|UTR5501/);
});

test('days not billed yet are charged; a waived short notice charges nothing (but needs a reason)', async () => {
  const g = await setup({ first: ym(-1) });
  const t = await g.tenant('Bina', 0, `${ym(-1)}-01`, { food_charge: 300000, notice_days: 30 });
  assert.equal((await g.a.post(`${g.base}/billing/${ym(-1)}/generate`, {})).status, 201);
  assert.equal(
    (await g.settle(t, { dry_run: true, move_out: today, waive_short_notice: true })).body.details.fields[0]
      .field,
    'body.waive_reason',
  );
  const w = (
    await g.settle(t, {
      dry_run: true,
      move_out: today,
      waive_short_notice: true,
      waive_reason: 'Family emergency',
    })
  ).body;
  const len = daysInMonth(ym(0));
  const days = day - 1;
  const expect = days ? proRata(800000, days, len) + proRata(300000, days, len) : 0;
  assert.deepEqual(
    w.items.map((x) => [x.kind, x.amount]),
    [...(expect ? [['charge', expect]] : []), ['short_notice', 0]],
  );
  assert.equal(w.items.find((x) => x.kind === 'short_notice').waived, shortNoticeCharge(800000, 30));
  // Nothing paid, no deposit: everything stays owed.
  const done = await g.settle(t, {
    move_out: today,
    waive_short_notice: true,
    waive_reason: 'Family emergency',
    checklist: g.ALL,
  });
  assert.equal(done.status, 201, JSON.stringify(done.body));
  assert.equal(done.body.still_owed, 800000 + expect + 300000);
  const mo = (await g.a.get(`${g.base}/move-out`)).body;
  assert.deepEqual(
    mo.left_with_dues.map((x) => [x.name, x.dues_now]),
    [['Bina', done.body.still_owed]],
  );
  // They can still pay it later.
  assert.equal((await g.pay(t, 'payment', done.body.still_owed)).status, 201);
  assert.equal((await g.a.get(`${g.base}/move-out`)).body.left_with_dues.length, 0);
});

test('an advance is refunded with the deposit; settlement on the move-in day', async () => {
  const g = await setup({ first: ym(0) });
  const t = await g.tenant('Chitra', 0, today, { deposit_agreed: 500000 });
  await g.a.post(`${g.base}/billing/${ym(0)}/generate`, {});
  await g.pay(t, 'deposit', 500000);
  await g.pay(t, 'payment', 1000000); // more than the bill
  const w = (
    await g.settle(t, {
      dry_run: true,
      move_out: today,
      waive_short_notice: true,
      waive_reason: 'Left the same day',
    })
  ).body;
  const billed = (await g.account(t)).bills[0]?.total ?? 0;
  assert.equal(w.final_dues, 0 - 1000000, 'the whole bill is credited back: 0 days stayed');
  assert.equal(w.items[0].amount, -billed);
  assert.equal(w.refund_advance, 1000000);
  assert.equal(w.refund_deposit, 500000);
  const done = await g.settle(t, {
    move_out: today,
    waive_short_notice: true,
    waive_reason: 'Left the same day',
    checklist: g.ALL,
    refund_mode: 'cash',
  });
  assert.equal(done.status, 201, JSON.stringify(done.body));
  const a = await g.account(t);
  assert.equal(a.dues, 0);
  assert.equal(a.deposit_held, 0);
  const d = await g.detail(t);
  assert.equal(d.stays.length, 0, 'the move-in-day stay is voided');
});

test('meter room: reading on the move-out day; the roommate pays only what is left — every unit once', async () => {
  const g = await setup({ first: ym(-1), roomMode: 'meter' });
  const A = await g.tenant('Anil', 0, `${ym(-1)}-01`);
  await g.tenant('Bina', 1, `${ym(-1)}-01`);
  await g.a.post(`${g.base}/billing/${ym(-1)}/generate`, {});
  const D = `${ym(-1)}-16`; // Anil leaves after 15 nights
  const opts = { move_out: D, waive_short_notice: true, waive_reason: 'Agreed' };
  const need = (await g.settle(A, { dry_run: true, ...opts })).body;
  assert.equal(need.ready, false);
  assert.deepEqual(
    need.needs.map((n) => [n.room_no, n.month, n.opening_known]),
    [['101', ym(-1), false]],
  );
  assert.equal(
    (await g.settle(A, { ...opts, checklist: g.ALL })).body.details.fields[0].field,
    'body.meter',
    'can’t settle without the reading',
  );
  const meter = [{ room_id: g.room.id, opening: 1000, reading: 1300 }];
  const w = (await g.settle(A, { dry_run: true, ...opts, meter })).body;
  const elec = w.items.find((x) => x.kind === 'electricity');
  assert.equal(elec.amount, 150000, '300 units × ₹10, half: 15 of 30 bed-days');
  const done = await g.settle(A, { ...opts, meter, checklist: g.ALL });
  assert.equal(done.status, 201, JSON.stringify(done.body));

  // The month-end reading must agree with the move-out reading.
  const put = (o, c) =>
    g.a.put(`${g.base}/meter-readings/${ym(-1)}/${g.room.id}`, { opening: o, closing: c });
  assert.match((await put(999, 1500)).body.error, /opening must be 1000/);
  assert.match((await put(1000, 1200)).body.error, /can’t be less than 1300/);
  assert.equal((await put(1000, 1500)).status, 200);
  // Next month's bill: Bina pays her half of the first 300 units and all of the last 200.
  const gen = await g.a.post(`${g.base}/billing/${ym(0)}/generate`, {});
  assert.equal(gen.status, 201, JSON.stringify(gen.body));
  assert.equal(gen.body.count, 1, 'only Bina is billed');
  const bill = gen.body.bills[0];
  assert.equal(bill.tenant.name, 'Bina');
  assert.equal(bill.lines.find((l) => l.kind === 'elec').amount, 350000);
  assert.equal(150000 + 350000, 500 * 1000, 'the room’s 500 units paid exactly once');
  // Undo now refused: those bills counted on the settlement.
  const u = await g.a.post(`${g.base}/settlements/${done.body.id}/undo`, { reason: 'Mistake' });
  assert.equal(u.status, 409);
  assert.match(u.body.error, /billed since/);
});

test('undo (owner only): everything put back; refused when the bed is taken; then settle again', async () => {
  const g = await setup();
  const t = await g.tenant('Dev', 0, `${ym(-2)}-01`, { deposit_agreed: 1000000 });
  await g.pay(t, 'deposit', 1000000);
  await g.pay(t, 'payment', 200000);
  const before_ = await g.account(t);
  const opts = {
    move_out: today,
    waive_short_notice: true,
    waive_reason: 'Agreed',
    checklist: g.ALL,
    refund_mode: 'cash',
  };
  const done = await g.settle(t, opts);
  assert.equal(done.status, 201, JSON.stringify(done.body));

  const mobile = newMobile();
  await g.a.post('/staff', {
    name: 'Meera',
    mobile,
    role: 'manager',
    password: PASSWORD,
    property_ids: [g.propertyId],
  });
  const mgr = agent(s.base);
  await mgr.post('/auth/login', { mobile, password: PASSWORD });
  assert.equal((await mgr.post(`${g.base}/settlements/${done.body.id}/undo`, { reason: 'x' })).status, 403);
  assert.equal(
    (await g.a.post(`${g.base}/settlements/${done.body.id}/undo`, {})).status,
    400,
    'reason needed',
  );

  // Someone else is booked into the bed: undo refused, nothing changes.
  const other = await g.tenant('New', 0, addDays(today, 1));
  const refused = await g.a.post(`${g.base}/settlements/${done.body.id}/undo`, { reason: 'Mistake' });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /given to someone else/);
  assert.equal((await g.detail(t)).status, 'left');
  await g.a.post(`${g.base}/tenants/${other.id}/cancel`, {
    version: (await g.detail(other)).version,
    reason: 'Moved elsewhere',
  });

  const u = await g.a.post(`${g.base}/settlements/${done.body.id}/undo`, {
    reason: 'Settled the wrong person',
  });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.ok(u.body.undone);
  const back = await g.account(t);
  assert.equal(back.dues, before_.dues);
  assert.equal(back.deposit_held, before_.deposit_held);
  const d = await g.detail(t);
  assert.equal(d.status, 'active');
  assert.equal(d.move_out, null);
  assert.equal(d.settlement_id, null);
  assert.equal((await g.a.get(`${g.base}/rooms`)).body.rooms[0].beds[0].status, 'occupied');
  assert.equal(
    (await g.a.post(`${g.base}/settlements/${done.body.id}/undo`, { reason: 'again' })).status,
    409,
  );
  assert.equal((await g.settle(t, opts)).status, 201, 'settled again, properly');
});

test('two people press Settle at the same moment: one settlement', async () => {
  const g = await setup();
  const t = await g.tenant('Esha', 0, `${ym(-1)}-01`, { deposit_agreed: 300000 });
  await g.pay(t, 'deposit', 300000);
  const v = (await g.detail(t)).version;
  const body = {
    version: v,
    move_out: today,
    waive_short_notice: true,
    waive_reason: 'Ok',
    checklist: g.ALL,
    refund_mode: 'cash',
  };
  const [x, y] = await Promise.all([
    g.a.post(`${g.base}/tenants/${t.id}/settlement`, body),
    g.a.post(`${g.base}/tenants/${t.id}/settlement`, body),
  ]);
  assert.deepEqual([x.status, y.status].sort(), [201, 409]);
  const { rows } = await s.pool.query('SELECT count(*)::int AS n FROM settlements WHERE tenant_id = $1', [
    t.id,
  ]);
  assert.equal(rows[0].n, 1);
  assert.equal((await g.account(t)).deposit_held, 0, 'refunded once, not twice');
});

test('dates: not in the future, not before move-in, at most 60 days back', async () => {
  const g = await setup({ first: ym(-3) });
  const t = await g.tenant('Farah', 0, addDays(today, -100));
  const field = async (move_out) =>
    (await g.settle(t, { dry_run: true, move_out })).body.details?.fields?.[0]?.field;
  assert.equal(await field(addDays(today, 1)), 'body.move_out');
  assert.equal(await field(addDays(today, -61)), 'body.move_out');
  assert.equal(await field('2026-02-30'), 'body.move_out');
  const ok = await g.settle(t, { dry_run: true, move_out: addDays(today, -60) });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const b = await g.tenant('Booked', 1, addDays(today, 2));
  assert.equal((await g.settle(b, { dry_run: true, move_out: today })).status, 409);
});

test('agreements: renew yearly from the day after it ends, or switch to monthly; ending soon is listed', async () => {
  const g = await setup();
  const start = addDays(today, -340);
  const t = await g.tenant('Gita', 0, start, {
    agreement_type: 'yearly',
    agreement_start: start,
    agreement_months: 11,
  });
  const d = await g.detail(t);
  const mo = (await g.a.get(`${g.base}/move-out`)).body;
  assert.deepEqual(
    mo.agreements_ending.map((a) => a.name),
    ['Gita'],
    'ends within 45 days',
  );
  const r = await g.a.post(`${g.base}/tenants/${t.id}/agreement`, {
    version: d.version,
    type: 'yearly',
    months: 11,
    signed: true,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.agreement_start, addDays(d.agreement_end, 1));
  assert.equal(r.body.agreement_end, addDays(addMonths(addDays(d.agreement_end, 1), 11), -1));
  assert.equal(r.body.agreement_signed, true);
  const m = await g.a.post(`${g.base}/tenants/${t.id}/agreement`, {
    version: r.body.version,
    type: 'monthly',
  });
  assert.equal(m.status, 200);
  assert.equal(m.body.agreement_type, 'monthly');
  assert.equal(m.body.agreement_end, null);
  assert.equal(
    (
      await g.a.post(`${g.base}/tenants/${t.id}/agreement`, {
        version: m.body.version,
        type: 'yearly',
        start: '2000-01-01',
      })
    ).status,
    400,
  );
});

test('roles and other owners: caretaker gives notice but can’t settle or renew', async () => {
  const g = await setup();
  const t = await g.tenant('Hari', 0, `${ym(-1)}-01`);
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
  const v = (await g.detail(t)).version;
  const n = await care.post(`${g.base}/tenants/${t.id}/notice`, {
    version: v,
    notice_date: today,
    last_day: addDays(today, 30),
  });
  assert.equal(n.status, 200);
  assert.equal(
    (
      await care.post(`${g.base}/tenants/${t.id}/settlement`, {
        version: v + 1,
        move_out: today,
        dry_run: true,
      })
    ).status,
    403,
  );
  assert.equal(
    (await care.post(`${g.base}/tenants/${t.id}/agreement`, { version: v + 1, type: 'monthly' })).status,
    403,
  );
  assert.equal((await care.get(`${g.base}/move-out`)).status, 200);
  const other = await setup();
  assert.equal(
    (
      await other.a.post(`${g.base}/tenants/${t.id}/settlement`, {
        version: v + 1,
        move_out: today,
        dry_run: true,
      })
    ).status,
    404,
  );
  assert.equal((await other.a.get(`${g.base}/move-out`)).status, 404);
});

test('no server errors during the move-out tests', () => {
  assert.deepEqual(
    s.logs.filter((l) => /"level":"error"/.test(l)),
    [],
  );
});
