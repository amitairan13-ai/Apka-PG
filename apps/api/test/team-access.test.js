// Team access per PG, invites, archive, All PGs, paused accounts (brief Part 1 A5, D1–D10).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { agent, newMobile, PASSWORD, signUpOwner, startTestApp } from './helpers.js';
import { todayIndia } from '../src/dates.js';
import { PRESETS, SWITCHES, normalizeAccess, withNeeds } from '../src/auth/permissions.js';
import { requirePermission } from '../src/auth/middleware.js';
import { roomRoutes } from '../src/routes/rooms.js';
import { tenantImportRoutes } from '../src/routes/tenantImport.js';
import { tenantRoutes } from '../src/routes/tenants.js';
import { serviceRoutes } from '../src/routes/services.js';
import { moneyRoutes } from '../src/routes/money.js';
import { billingRoutes } from '../src/routes/billing.js';
import { moveOutRoutes } from '../src/routes/moveout.js';
import { duesRoutes } from '../src/routes/dues.js';
import { deskRoutes } from '../src/routes/desk.js';

let s;
before(async () => {
  s = await startTestApp();
});
after(async () => s.stop());

const today = todayIndia();
const key = () => randomBytes(12).toString('hex');

/** An owner with `n` PGs, each with one room of 3 beds. */
async function ownerWithPgs(n = 2) {
  const o = await signUpOwner(s.base, { pg_name: `Om PG ${newMobile()}` });
  const pgs = [o.propertyId];
  for (let i = 1; i < n; i++)
    pgs.push((await o.a.post('/properties', { name: `PG ${i} ${newMobile()}` })).body.id);
  const beds = {};
  for (const id of pgs) {
    const floor = (await o.a.post(`/properties/${id}/floors`, { name: 'Ground' })).body.id;
    const r = await o.a.post(`/properties/${id}/rooms`, {
      floor_id: floor,
      room_nos: ['101'],
      sharing: 3,
      ac: false,
      balcony: false,
      attached_bath: true,
      rent_per_bed: 800000,
      elec_mode: 'none',
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    beds[id] = r.body.rooms[0].beds.map((b) => b.id);
  }
  return { ...o, pgs, beds };
}

async function addTenant(o, pg, bed, extra = {}) {
  const r = await o.a.post(`/properties/${pg}/tenants`, {
    name: `Tenant ${newMobile()}`,
    mobile: newMobile(),
    move_in: today,
    bed_id: bed,
    deposit_agreed: 0,
    ...extra,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

/** Adds a person with a password and signs them in. */
async function person(o, access, who = o.a) {
  const mobile = newMobile();
  const r = await who.post('/staff', { name: `P ${mobile}`, mobile, password: PASSWORD, access });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const a = agent(s.base);
  assert.equal((await a.post('/auth/login', { mobile, password: PASSWORD })).status, 200);
  return { a, id: r.body.id, mobile };
}

// ── D1 + D7: the access sweep ────────────────────────────────────────────────
const PG_ROUTERS = [
  roomRoutes,
  tenantImportRoutes,
  tenantRoutes,
  serviceRoutes,
  moneyRoutes,
  billingRoutes,
  moveOutRoutes,
  duesRoutes,
  deskRoutes,
];

/** Every route of every per-PG router, read from the routers themselves (a new route is swept too). */
function pgRoutes() {
  const out = [];
  for (const make of PG_ROUTERS) {
    const router = make({ pool: null, config: {}, storage: null });
    for (const layer of router.stack) {
      if (!layer.route) continue;
      for (const m of Object.keys(layer.route.methods)) out.push([m.toUpperCase(), layer.route.path]);
    }
  }
  return out;
}

test('D1/D7 access sweep: someone with every switch in PG A gets 404 for every route of PG B', async () => {
  const o = await ownerWithPgs(2);
  const [A, B] = o.pgs;
  const t = await addTenant(o, B, o.beds[B][0]);
  const p = await person(o, [{ property_id: A, role: 'custom', permissions: SWITCHES }]);
  const routes = pgRoutes();
  assert.ok(routes.length > 50, `swept ${routes.length} routes`);
  for (const [method, path] of routes) {
    const url =
      `/properties/${B}` + path.replace(/:(\w+)/g, (_, name) => (name === 'tenantId' ? t.id : randomUUID()));
    const r = await p.a.call(method, url, {});
    assert.equal(
      r.status,
      404,
      `${method} ${url} must answer 404, got ${r.status} ${JSON.stringify(r.body)}`,
    );
  }
  // PG settings, archive, and B's tenant through A's address: all invisible too.
  assert.equal((await p.a.get(`/properties/${B}`)).status, 404);
  assert.equal((await p.a.patch(`/properties/${B}`, { name: 'x' })).status, 404);
  assert.equal((await p.a.get(`/properties/${A}/tenants/${t.id}`)).status, 404);
  // The owner, who may open B, gets real answers (the sweep isn't passing by accident).
  assert.equal((await o.a.get(`/properties/${B}/tenants/${t.id}`)).status, 200);
});

// ── D2: each switch allows with it and refuses without it ─────────────────────
test('D2 every switch: allowed with it, refused without it (server side)', () => {
  for (const sw of SWITCHES) {
    const call = (permissions, propertyId = 'b3f7a8f2-1c55-4a1e-9e57-111111111111') => {
      const req = {
        params: { propertyId },
        user: { isOwner: false, access: [{ property_id: propertyId, role: 'custom', permissions }] },
      };
      let err;
      requirePermission(sw)(req, {}, (e) => (err = e));
      return err;
    };
    assert.equal(call([sw]), undefined, `${sw} allowed with it`);
    assert.equal(call(SWITCHES.filter((k) => k !== sw))?.status, 403, `${sw} refused without it`);
    assert.equal(call([sw], 'not-an-id')?.status, 404);
  }
  assert.throws(() => requirePermission('money.typo'), /Unknown permission/, 'a typo fails loudly');
});

test('D2 in the app: no ID photos, no reversal, no older dates, no team without the switch', async () => {
  const o = await ownerWithPgs(1);
  const [A] = o.pgs;
  const t = await addTenant(o, A, o.beds[A][0]);
  const perms = PRESETS.manager.filter((k) => !['tenant.kyc', 'money.reverse', 'money.backdate'].includes(k));
  const p = await person(o, [{ property_id: A, role: 'custom', permissions: perms }]);
  const base = `/properties/${A}`;
  const pay = await p.a.post(`${base}/tenants/${t.id}/entries`, {
    type: 'payment',
    amount: 500000,
    mode: 'cash',
    date: today,
    idempotency_key: key(),
  });
  assert.equal(pay.status, 201, JSON.stringify(pay.body));
  assert.equal((await p.a.post(`${base}/entries/${pay.body.id}/reverse`, { reason: 'Typo' })).status, 403);
  assert.equal((await p.a.get(`${base}/tenants/${t.id}/files/${randomUUID()}`)).status, 403);
  const old = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
  const back = await p.a.post(`${base}/tenants/${t.id}/entries`, {
    type: 'payment',
    amount: 100,
    mode: 'cash',
    date: old,
    idempotency_key: key(),
  });
  assert.equal(back.status, 400);
  assert.match(back.body.error, /today’s or yesterday’s/);
  assert.equal((await p.a.get('/staff')).status, 403);
  // The owner turns the reversal switch on: it works at the person's next tap, no new sign-in.
  await o.a.patch(`/staff/${p.id}`, {
    access: [{ property_id: A, role: 'custom', permissions: [...perms, 'money.reverse'] }],
  });
  assert.equal((await p.a.post(`${base}/entries/${pay.body.id}/reverse`, { reason: 'Typo' })).status, 200);
});

test('presets: a changed preset becomes custom; ticking a switch ticks what it needs', () => {
  assert.deepEqual(normalizeAccess('manager'), { role: 'manager', permissions: PRESETS.manager });
  assert.equal(
    normalizeAccess(
      'manager',
      PRESETS.manager.filter((k) => k !== 'reports.view'),
    ).role,
    'custom',
  );
  assert.equal(normalizeAccess('custom', PRESETS.caretaker).role, 'caretaker', 'same as a preset → its name');
  assert.deepEqual(withNeeds(['money.backdate']), [
    'tenant.view',
    'money.view',
    'money.collect',
    'money.backdate',
  ]);
  for (const k of PRESETS.caretaker) assert.ok(PRESETS.manager.includes(k), `manager has ${k}`);
  for (const k of ['property.edit', 'rooms.manage', 'tenant.import', 'team.manage'])
    assert.ok(!PRESETS.manager.includes(k), `manager can't ${k}`);
  for (const k of [
    'money.reverse',
    'billing.generate',
    'tenant.settle',
    'tenant.rent',
    'expense.view',
    'reports.view',
  ])
    assert.ok(!PRESETS.caretaker.includes(k), `caretaker can't ${k}`);
});

// ── Per-PG roles ──────────────────────────────────────────────────────────────
test('A2: manager in PG A and caretaker in PG B — each PG uses its own role', async () => {
  const o = await ownerWithPgs(2);
  const [A, B] = o.pgs;
  const p = await person(o, [
    { property_id: A, role: 'manager' },
    { property_id: B, role: 'caretaker' },
  ]);
  const me = (await p.a.get('/auth/me')).body;
  assert.deepEqual(Object.fromEntries(me.properties.map((x) => [x.id, x.role])), {
    [A]: 'manager',
    [B]: 'caretaker',
  });
  assert.equal(me.user.role, 'mixed');
  assert.equal((await p.a.get(`/properties/${A}/expenses`)).status, 200);
  assert.equal((await p.a.get(`/properties/${B}/expenses`)).status, 403);
  // The activity log records the role used in that PG.
  await p.a.post(`/properties/${B}/notices`, { text: 'Water off at 2 pm' });
  const { rows } = await s.pool.query(
    'SELECT role FROM audit_log WHERE user_id = $1 AND property_id = $2 ORDER BY id DESC LIMIT 1',
    [p.id, B],
  );
  assert.equal(rows[0]?.role, 'caretaker');
});

test('A2: an admin with "All PGs" also gets PGs added later', async () => {
  const o = await ownerWithPgs(1);
  const p = await person(o, [{ property_id: 'all', role: 'admin' }]);
  const later = (await o.a.post('/properties', { name: `Later ${newMobile()}` })).body.id;
  const me = (await p.a.get('/auth/me')).body;
  assert.deepEqual(me.properties.map((x) => x.id).sort(), [o.propertyId, later].sort());
  assert.ok(me.properties.every((x) => x.role === 'admin'));
  assert.equal(
    (await p.a.patch(`/properties/${later}`, { city: 'Nashik' })).status,
    200,
    'admin edits PG settings',
  );
  assert.equal((await p.a.post('/properties', { name: 'Admin PG' })).status, 403, 'only the owner adds PGs');
  assert.equal((await p.a.post(`/properties/${later}/archive`)).status, 403, 'only the owner archives');
  // "All PGs" is for admins only.
  const bad = await o.a.post('/staff', {
    name: 'X',
    mobile: newMobile(),
    password: PASSWORD,
    access: [{ property_id: 'all', role: 'manager' }],
  });
  assert.equal(bad.status, 400);
});

// ── D3: switched off / access removed → next request refused ──────────────────
test('D3: switched off → signed out at once; access removed → that PG is gone at once', async () => {
  const o = await ownerWithPgs(2);
  const [A, B] = o.pgs;
  const p = await person(o, [
    { property_id: A, role: 'manager' },
    { property_id: B, role: 'manager' },
  ]);
  await o.a.patch(`/staff/${p.id}`, { access: [{ property_id: A, role: 'manager' }] });
  assert.equal((await p.a.get(`/properties/${B}/tenants`)).status, 404, 'B removed: invisible at once');
  assert.equal((await p.a.get(`/properties/${A}/tenants`)).status, 200, 'A kept');
  await o.a.patch(`/staff/${p.id}`, { active: false });
  assert.equal((await p.a.get('/auth/me')).status, 401);
  assert.equal(
    (await agent(s.base).post('/auth/login', { mobile: p.mobile, password: PASSWORD })).status,
    403,
  );
});

// ── D4 / A5.5 / A5.6: no lock-out, no escalation ──────────────────────────────
test('D4: nobody gives what they don’t have; only the owner makes admins; owner can’t be touched', async () => {
  const o = await ownerWithPgs(2);
  const [A, B] = o.pgs;
  // A team lead: manager switches + team, in PG A only.
  const lead = await person(o, [
    {
      property_id: A,
      role: 'custom',
      permissions: [...PRESETS.manager.filter((k) => k !== 'money.reverse'), 'team.manage'],
    },
  ]);
  const add = (access) =>
    lead.a.post('/staff', { name: 'New', mobile: newMobile(), password: PASSWORD, access });
  assert.equal((await add([{ property_id: A, role: 'caretaker' }])).status, 201, 'caretaker in A: fine');
  assert.equal(
    (await add([{ property_id: A, role: 'manager' }])).status,
    403,
    'manager includes reversal: no',
  );
  assert.equal((await add([{ property_id: A, role: 'admin' }])).status, 403, 'admin: owner only');
  assert.equal((await add([{ property_id: 'all', role: 'admin' }])).status, 403);
  assert.equal((await add([{ property_id: B, role: 'caretaker' }])).status, 403, 'a PG they don’t manage');
  const custom = await add([{ property_id: A, role: 'custom', permissions: ['money.reverse'] }]);
  assert.equal(custom.status, 403);
  assert.match(custom.body.error, /don’t have yourself/);

  // Can't change their own access, an admin, or the owner.
  assert.equal(
    (await lead.a.patch(`/staff/${lead.id}`, { access: [{ property_id: A, role: 'admin' }] })).status,
    403,
  );
  const admin = await person(o, [{ property_id: A, role: 'admin' }]);
  assert.equal((await lead.a.patch(`/staff/${admin.id}`, { active: false })).status, 403);
  const ownerId = o.profile.user.id;
  assert.equal((await lead.a.patch(`/staff/${ownerId}`, { active: false })).status, 404);
  assert.equal(
    (await o.a.patch(`/staff/${ownerId}`, { active: false })).status,
    404,
    'owner is never in the list',
  );
  const { rows } = await s.pool.query('SELECT active, role FROM users WHERE id = $1', [ownerId]);
  assert.deepEqual(rows[0], { active: true, role: 'owner' });

  // Someone who also works in B: the lead can change their A access only, not switch them off.
  const both = await person(o, [
    { property_id: A, role: 'caretaker' },
    { property_id: B, role: 'caretaker' },
  ]);
  const seen = (await lead.a.get(`/staff/${both.id}`)).body;
  assert.deepEqual(
    seen.access.map((x) => x.property_id),
    [A],
    'B is not even shown to the lead',
  );
  assert.equal(seen.other_pgs, 1);
  assert.equal((await lead.a.patch(`/staff/${both.id}`, { active: false })).status, 403);
  const narrowed = await lead.a.patch(`/staff/${both.id}`, {
    access: [{ property_id: A, role: 'custom', permissions: ['desk.view'] }],
  });
  assert.equal(narrowed.status, 200, JSON.stringify(narrowed.body));
  const { rows: left } = await s.pool.query(
    'SELECT property_id, role FROM property_access WHERE user_id = $1 ORDER BY role',
    [both.id],
  );
  assert.deepEqual(left, [
    { property_id: B, role: 'caretaker' },
    { property_id: A, role: 'custom' },
  ]);
  // A5.7: the change is in the activity log, from what to what.
  const { rows: log } = await s.pool.query(
    "SELECT user_id, detail FROM audit_log WHERE action = 'staff.edit' AND detail->>'staff_id' = $1",
    [both.id],
  );
  assert.equal(log[0].user_id, lead.id);
  assert.ok(log[0].detail.access_before[0].includes('caretaker'));
  assert.ok(log[0].detail.access[0].includes('custom'));
});

// ── Invites (A4) ─────────────────────────────────────────────────────────────
test('A4 invite: link works once, for 48 hours, can be cancelled or resent', async () => {
  const o = await ownerWithPgs(1);
  const m = newMobile();
  const made = await o.a.post('/staff', {
    name: 'Sunil Caretaker',
    mobile: m,
    access: [{ property_id: o.propertyId, role: 'caretaker' }],
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.status, 'invited');
  const { token } = made.body.invite;
  assert.ok(token.length >= 30);
  const { rows } = await s.pool.query('SELECT token_hash FROM invites WHERE user_id = $1', [made.body.id]);
  assert.notEqual(rows[0].token_hash, token, 'only a fingerprint is stored');
  // Can't sign in before joining (the password is random and unknown).
  assert.equal((await agent(s.base).post('/auth/login', { mobile: m, password: PASSWORD })).status, 401);

  const info = await agent(s.base).get(`/invites/${token}`);
  assert.equal(info.status, 200);
  assert.equal(info.body.state, 'open');
  assert.equal(info.body.name, 'Sunil Caretaker');
  assert.equal(info.body.mobile_end, m.slice(-4));
  assert.ok(!JSON.stringify(info.body).includes(m), 'the whole number is never shown');

  const j = agent(s.base);
  const weak = await j.post(`/invites/${token}/accept`, { password: '123' });
  assert.equal(weak.status, 400);
  const ok = await j.post(`/invites/${token}/accept`, { password: PASSWORD });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.properties[0].role, 'caretaker');
  assert.equal((await j.get('/auth/me')).status, 200, 'signed in');
  assert.equal(
    (await agent(s.base).post(`/invites/${token}/accept`, { password: PASSWORD })).status,
    410,
    'once',
  );
  assert.equal((await o.a.get(`/staff/${made.body.id}`)).body.status, 'active');

  // Expired and cancelled links.
  const second = await o.a.post('/staff', {
    name: 'Late',
    mobile: newMobile(),
    access: [{ property_id: o.propertyId, role: 'caretaker' }],
  });
  await s.pool.query("UPDATE invites SET expires_at = now() - interval '1 minute' WHERE user_id = $1", [
    second.body.id,
  ]);
  assert.equal((await agent(s.base).get(`/invites/${second.body.invite.token}`)).body.state, 'expired');
  assert.equal(
    (await agent(s.base).post(`/invites/${second.body.invite.token}/accept`, { password: PASSWORD })).status,
    410,
  );
  const resent = await o.a.post(`/staff/${second.body.id}/invite`);
  assert.equal(resent.status, 201);
  assert.notEqual(resent.body.invite.token, second.body.invite.token);
  assert.equal((await o.a.post(`/staff/${second.body.id}/invite/cancel`)).status, 200);
  assert.equal((await agent(s.base).get(`/invites/${resent.body.invite.token}`)).body.state, 'cancelled');
  assert.equal((await o.a.get(`/staff/${second.body.id}`)).body.status, 'off', 'never joined → switched off');
  assert.equal((await agent(s.base).get(`/invites/${'x'.repeat(32)}`)).status, 404);
});

// ── B5 / D9: archive ─────────────────────────────────────────────────────────
test('D9 archive: blocked while tenants stay; then read-only, out of totals; restore', async () => {
  const o = await ownerWithPgs(2);
  const [A, B] = o.pgs;
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const t = await addTenant(o, B, o.beds[B][0], { move_in: tomorrow });
  const blocked = await o.a.post(`/properties/${B}/archive`);
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /still staying/);
  const cancel = await o.a.post(`/properties/${B}/tenants/${t.id}/cancel`, {
    reason: 'Did not come',
    version: t.version,
  });
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal((await o.a.post(`/properties/${B}/archive`)).status, 200);
  const me = (await o.a.get('/auth/me')).body;
  assert.equal(me.properties.find((p) => p.id === B).archived, true);
  assert.equal((await o.a.get(`/properties/${B}/tenants`)).status, 200, 'history can still be read');
  const write = await o.a.post(`/properties/${B}/notices`, { text: 'Hello' });
  assert.equal(write.status, 409);
  assert.equal(write.body.code, 'PG_ARCHIVED');
  assert.equal((await o.a.patch(`/properties/${B}`, { city: 'X' })).body.code, 'PG_ARCHIVED');
  const all = (await o.a.get('/all-pgs')).body;
  assert.deepEqual(
    all.pgs.map((p) => p.id),
    [A],
    'archived PG drops out of All PGs',
  );
  assert.equal((await o.a.post(`/properties/${B}/restore`)).status, 200);
  assert.equal((await o.a.post(`/properties/${B}/notices`, { text: 'Back' })).status, 201);
});

test('B5 copy settings from another PG: rules and facilities, never rooms or tenants', async () => {
  const o = await ownerWithPgs(1);
  await o.a.patch(`/properties/${o.propertyId}`, {
    due_day: 7,
    grace_days: 3,
    late_fee: 20000,
    facilities: ['wifi', 'laundry'],
    upi_id: 'om@upi',
  });
  const c = await o.a.post('/properties', { name: `Copy ${newMobile()}`, copy_from: o.propertyId });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(c.body.due_day, 7);
  assert.equal(c.body.late_fee, 20000);
  assert.deepEqual(c.body.facilities, ['wifi', 'laundry']);
  assert.equal(c.body.upi_id, null, 'payment details are the new PG’s own');
  const rooms = (await o.a.get(`/properties/${c.body.id}/rooms`)).body;
  assert.equal(rooms.totals.beds, 0);
  const other = await signUpOwner(s.base);
  assert.equal((await other.a.post('/properties', { name: 'Steal', copy_from: o.propertyId })).status, 400);
});

// ── B2 / D5 / D6 / D10: All PGs ───────────────────────────────────────────────
test('D5 All PGs totals equal the sum of each PG, to the paisa (random data)', async () => {
  const o = await ownerWithPgs(3);
  for (const pg of o.pgs) {
    const n = 1 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) {
      const t = await addTenant(o, pg, o.beds[pg][i]);
      const amt = 100 + Math.floor(Math.random() * 900000);
      await o.a.post(`/properties/${pg}/tenants/${t.id}/entries`, {
        type: 'charge',
        amount: amt + 5000,
        note: 'Rent',
        date: today,
        idempotency_key: key(),
      });
      await o.a.post(`/properties/${pg}/tenants/${t.id}/entries`, {
        type: 'payment',
        amount: amt,
        mode: 'upi',
        reference: key(),
        date: today,
        idempotency_key: key(),
      });
    }
  }
  const all = (await o.a.get('/all-pgs')).body;
  assert.equal(all.pgs.length, 3);
  for (const k of ['collected', 'outstanding', 'deposits_held']) {
    let sum = 0;
    for (const pg of o.pgs) sum += (await o.a.get(`/properties/${pg}/overview`)).body.money[k];
    assert.equal(all.totals.money[k], sum, `${k}: all = sum of PGs`);
  }
  for (const k of ['total', 'occupied', 'vacant']) {
    let sum = 0;
    for (const pg of o.pgs) sum += (await o.a.get(`/properties/${pg}/overview`)).body.beds[k];
    assert.equal(all.totals.beds[k], sum, `beds ${k}`);
  }
  assert.equal(all.totals.money.net, all.totals.money.collected - all.totals.money.expenses);
});

test('D6 manager with 2 of 5 PGs sees only those 2 in All PGs and search', async () => {
  const o = await ownerWithPgs(5);
  const names = [];
  for (const pg of o.pgs)
    names.push((await addTenant(o, pg, o.beds[pg][0], { name: `Zebra ${pg.slice(0, 4)}` })).name);
  const mine = o.pgs.slice(0, 2);
  const p = await person(
    o,
    mine.map((id) => ({ property_id: id, role: 'manager' })),
  );
  const all = (await p.a.get('/all-pgs')).body;
  assert.deepEqual(all.pgs.map((x) => x.id).sort(), [...mine].sort());
  const found = (await p.a.get('/all-pgs/search?q=zebra')).body.results;
  assert.deepEqual(found.map((x) => x.property_id).sort(), [...mine].sort());
  assert.equal((await o.a.get('/all-pgs/search?q=zebra')).body.results.length, 5);
  // A caretaker sees beds but not money totals.
  const c = await person(o, [{ property_id: o.pgs[0], role: 'caretaker' }]);
  const cv = (await c.a.get('/all-pgs')).body;
  assert.equal(cv.totals.money, null);
  assert.equal(cv.pgs[0].money, null);
  assert.equal((await p.a.get('/all-pgs/search?q=a')).status, 400, 'at least 2 letters');
});

test('D10 All PGs answers fast for 10 PGs × 100 beds', async () => {
  const o = await signUpOwner(s.base);
  // Seed directly in the database (faster than 1000 API calls), then time the real endpoint.
  const acc = (await s.pool.query('SELECT account_id FROM users WHERE id = $1', [o.profile.user.id])).rows[0]
    .account_id;
  for (let i = 0; i < 9; i++) await o.a.post('/properties', { name: `Big ${i} ${newMobile()}` });
  const { rows: pgs } = await s.pool.query('SELECT id FROM properties WHERE account_id = $1', [acc]);
  for (const pg of pgs) {
    const floor = (await o.a.post(`/properties/${pg.id}/floors`, { name: 'G' })).body.id;
    const nos = Array.from({ length: 25 }, (_, i) => String(101 + i));
    const r = await o.a.post(`/properties/${pg.id}/rooms`, {
      floor_id: floor,
      room_nos: nos,
      sharing: 4,
      ac: false,
      balcony: false,
      attached_bath: false,
      rent_per_bed: 500000,
      elec_mode: 'none',
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  const t0 = Date.now();
  const all = await o.a.get('/all-pgs');
  const ms = Date.now() - t0;
  assert.equal(all.status, 200);
  assert.equal(all.body.totals.beds.total, 1000);
  assert.ok(ms < 2000, `All PGs took ${ms} ms`);
});

// ── Paused accounts (founder panel) ──────────────────────────────────────────
test('paused account: can sign in and read, can’t change anything; trial days shown', async () => {
  const o = await ownerWithPgs(1);
  const me = (await o.a.get('/auth/me')).body;
  assert.equal(me.account.plan, 'trial');
  assert.ok(me.account.trial_days_left >= 29 && me.account.trial_days_left <= 30);
  await s.pool.query(
    "UPDATE accounts SET plan = 'paused' WHERE id = (SELECT account_id FROM users WHERE id = $1)",
    [o.profile.user.id],
  );
  assert.equal((await o.a.get(`/properties/${o.propertyId}/tenants`)).status, 200);
  const w = await o.a.post(`/properties/${o.propertyId}/notices`, { text: 'xyz' });
  assert.equal(w.status, 403);
  assert.equal(w.body.code, 'ACCOUNT_PAUSED');
  assert.equal((await o.a.post('/staff', { name: 'x' })).body.code, 'ACCOUNT_PAUSED');
  assert.equal((await o.a.post('/auth/logout')).status, 200, 'signing out still works');
});

test('the app’s switch lists are exactly the server’s (no switch shown that the server ignores)', async () => {
  const web = await import('../../web/src/team.js');
  const server = await import('../src/auth/permissions.js');
  assert.deepEqual(web.SWITCH_GROUPS, server.SWITCH_GROUPS);
  assert.deepEqual(web.NEEDS, server.NEEDS);
  assert.deepEqual(web.PRESETS, server.PRESETS);
  for (const k of server.SWITCHES) assert.deepEqual(web.withNeeds([k]), server.withNeeds([k]));
});
