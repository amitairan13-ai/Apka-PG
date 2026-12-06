// Milestone 2: floors, rooms, beds and the bed map.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { agent, newMobile, PASSWORD, signUpOwner, startTestApp } from './helpers.js';

let s;
before(async () => {
  s = await startTestApp();
});
after(async () => s.stop());

const fieldsOf = (r) => (r.body?.details?.fields || []).map((f) => f.field).sort();

const ROOM = {
  sharing: 3,
  ac: true,
  balcony: false,
  attached_bath: true,
  rent_per_bed: 800000, // ₹8,000
  elec_mode: 'meter',
};

/** An owner with one PG and a "1st floor". */
async function setup() {
  const o = await signUpOwner(s.base);
  const base = `/properties/${o.propertyId}`;
  const f = await o.a.post(`${base}/floors`, { name: '1st floor' });
  assert.equal(f.status, 201, JSON.stringify(f.body));
  return { ...o, base, floorId: f.body.id };
}

async function addRooms(a, base, floorId, room_nos, extra = {}) {
  const r = await a.post(`${base}/rooms`, { ...ROOM, floor_id: floorId, room_nos, ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.rooms;
}

const bedNos = (room) => room.beds.map((b) => b.bed_no);

test('add one room: beds 101-1..101-3 are made, all vacant, tidy room number', async () => {
  const { a, base, floorId } = await setup();
  const [room] = await addRooms(a, base, floorId, [' 101 ']);
  assert.equal(room.room_no, '101');
  assert.deepEqual(
    room.beds.map((b) => [b.label, b.status]),
    [
      ['101-1', 'vacant'],
      ['101-2', 'vacant'],
      ['101-3', 'vacant'],
    ],
  );
  assert.equal(room.rent_per_bed, 800000);
  assert.equal(room.elec_fixed_per_bed, null);
  assert.equal(room.version, 1);

  const map = (await a.get(`${base}/rooms`)).body;
  assert.deepEqual(map.totals, { rooms: 1, beds: 3, vacant: 3, occupied: 0, notice: 0, booked: 0 });
  assert.deepEqual(
    map.floors.map((f) => f.name),
    ['1st floor'],
  );
  const one = await a.get(`${base}/rooms/${room.id}`);
  assert.equal(one.status, 200);
  assert.equal(one.body.beds.length, 3);
});

test('add 10 rooms in a row; rooms come back in natural order (2 before 10)', async () => {
  const { a, base, floorId } = await setup();
  const nos = Array.from({ length: 10 }, (_, i) => String(110 - i)); // 110 … 101, shuffled order
  await addRooms(a, base, floorId, nos, { sharing: 2 });
  await addRooms(a, base, floorId, ['G-2', 'G-10']);
  const map = (await a.get(`${base}/rooms`)).body;
  assert.deepEqual(
    map.rooms.map((r) => r.room_no),
    ['101', '102', '103', '104', '105', '106', '107', '108', '109', '110', 'G-2', 'G-10'],
  );
  assert.equal(map.totals.beds, 10 * 2 + 2 * 3);
  const { rows } = await s.pool.query(
    "SELECT detail FROM audit_log WHERE action = 'room.create' AND property_id = (SELECT property_id FROM floors WHERE id = $1)",
    [floorId],
  );
  assert.equal(rows.length, 2, 'one log entry per add');
  assert.equal(rows[0].detail.room_nos.length, 10);
});

test('room checks: sharing 1–15, money in whole paise, fixed electricity needs an amount', async () => {
  const { a, base, floorId } = await setup();
  const bad = async (extra, expected) => {
    const r = await a.post(`${base}/rooms`, { ...ROOM, floor_id: floorId, room_nos: ['201'], ...extra });
    assert.equal(r.status, 400, JSON.stringify(extra));
    assert.deepEqual(fieldsOf(r), expected, JSON.stringify(r.body));
  };
  await bad({ sharing: 0 }, ['body.sharing']);
  await bad({ sharing: 16 }, ['body.sharing']);
  await bad({ sharing: 2.5 }, ['body.sharing']);
  await bad({ sharing: '3' }, ['body.sharing']);
  await bad({ rent_per_bed: -1 }, ['body.rent_per_bed']);
  await bad({ rent_per_bed: 8000.5 }, ['body.rent_per_bed']);
  await bad({ rent_per_bed: 50_000_001 }, ['body.rent_per_bed']);
  await bad({ elec_mode: 'solar' }, ['body.elec_mode']);
  await bad({ elec_mode: 'fixed' }, ['body.elec_fixed_per_bed']);
  await bad({ elec_mode: 'fixed', elec_fixed_per_bed: -5 }, ['body.elec_fixed_per_bed']);
  await bad({ ac: 'yes' }, ['body.ac']);
  await bad({ floor_id: 'x' }, ['body.floor_id']);
  await bad({ floor_id: '00000000-0000-4000-8000-000000000000' }, ['body.floor_id']);
  await bad({ room_nos: [] }, ['body.room_nos']);
  await bad({ room_nos: ['101', '101'] }, ['body.room_nos']);
  await bad({ room_nos: ['ROOM NUMBER 1'] }, ['body.room_nos.0']);
  await bad({ room_nos: Array.from({ length: 51 }, (_, i) => String(i + 1)) }, ['body.room_nos']);

  const [r] = await addRooms(a, base, floorId, ['202'], { elec_mode: 'fixed', elec_fixed_per_bed: 40000 });
  assert.equal(r.elec_fixed_per_bed, 40000);
  const [z] = await addRooms(a, base, floorId, ['203'], { rent_per_bed: 0, elec_fixed_per_bed: 999 });
  assert.equal(z.elec_fixed_per_bed, null, 'an amount is only kept for "fixed"');
  assert.equal((await a.get(`${base}/rooms`)).body.totals.rooms, 2, 'refused adds created nothing');
});

test('adding rooms is all-or-nothing: one clash → nothing created, clashes listed', async () => {
  const { a, base, floorId } = await setup();
  await addRooms(a, base, floorId, ['103', '107']);
  const r = await a.post(`${base}/rooms`, {
    ...ROOM,
    floor_id: floorId,
    room_nos: ['101', '102', '103', '104', '105', '106', '107', '108'],
  });
  assert.equal(r.status, 409);
  assert.deepEqual(fieldsOf(r), ['body.room_nos']);
  assert.match(r.body.details.fields[0].message, /103, 107/);
  assert.equal((await a.get(`${base}/rooms`)).body.totals.rooms, 2);
});

test('8 "add room 101" taps at once → exactly one room 101 with 3 beds', async () => {
  const { a, base, floorId } = await setup();
  const rs = await Promise.all(
    Array.from({ length: 8 }, () =>
      a.post(`${base}/rooms`, { ...ROOM, floor_id: floorId, room_nos: ['101'] }),
    ),
  );
  const codes = rs.map((r) => r.status).sort();
  assert.equal(codes.filter((c) => c === 201).length, 1, codes.join(','));
  assert.ok(
    codes.every((c) => c === 201 || c === 409),
    codes.join(','),
  );
  const map = (await a.get(`${base}/rooms`)).body;
  assert.equal(map.totals.rooms, 1);
  assert.equal(map.totals.beds, 3);
});

test('sharing changes: grow, shrink, grow again brings the same beds back', async () => {
  const { a, base, floorId } = await setup();
  const [room] = await addRooms(a, base, floorId, ['301']);
  const firstIds = room.beds.map((b) => b.id);

  let r = await a.patch(`${base}/rooms/${room.id}`, { version: 1, sharing: 6 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(bedNos(r.body), [1, 2, 3, 4, 5, 6]);
  assert.equal(r.body.version, 2);

  r = await a.patch(`${base}/rooms/${room.id}`, { version: 2, sharing: 2 });
  assert.deepEqual(bedNos(r.body), [1, 2], 'highest-numbered beds go first');
  assert.deepEqual(
    r.body.beds.map((b) => b.id),
    firstIds.slice(0, 2),
    'the remaining beds are the same beds',
  );

  // Pretend bed 301-2 has history (milestone 3 adds tenants): something points at it.
  const bed2 = firstIds[1];
  await s.pool.query('CREATE TABLE IF NOT EXISTS test_bed_history (bed_id UUID REFERENCES beds (id))');
  await s.pool.query('INSERT INTO test_bed_history VALUES ($1)', [bed2]);
  r = await a.patch(`${base}/rooms/${room.id}`, { version: 3, sharing: 1 });
  assert.deepEqual(bedNos(r.body), [1]);
  const { rows } = await s.pool.query('SELECT archived FROM beds WHERE id = $1', [bed2]);
  assert.equal(rows[0].archived, true, 'a bed with history is retired, never deleted');

  r = await a.patch(`${base}/rooms/${room.id}`, { version: 4, sharing: 3 });
  assert.deepEqual(bedNos(r.body), [1, 2, 3]);
  assert.equal(r.body.beds[1].id, bed2, 'the retired 301-2 comes back as the same bed');
  const labels = await s.pool.query('SELECT bed_no FROM beds WHERE room_id = $1 ORDER BY bed_no', [room.id]);
  assert.deepEqual(
    labels.rows.map((b) => b.bed_no),
    [1, 2, 3],
    'no duplicate bed numbers, ever',
  );
  await s.pool.query('DROP TABLE test_bed_history');
});

test('edit: rename, move floor, rent; stale edits refused; renaming changes bed labels', async () => {
  const { a, base, floorId } = await setup();
  const f2 = (await a.post(`${base}/floors`, { name: '2nd floor' })).body.id;
  const [room, other] = await addRooms(a, base, floorId, ['101', '102']);

  const edit = await a.patch(`${base}/rooms/${room.id}`, {
    version: 1,
    room_no: '201',
    floor_id: f2,
    rent_per_bed: 750050,
    ac: false,
    elec_mode: 'fixed',
    elec_fixed_per_bed: 50000,
  });
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  assert.equal(edit.body.floor_id, f2);
  assert.equal(edit.body.rent_per_bed, 750050);
  assert.deepEqual(
    edit.body.beds.map((b) => b.label),
    ['201-1', '201-2', '201-3'],
  );

  const stale = await a.patch(`${base}/rooms/${room.id}`, { version: 1, rent_per_bed: 1 });
  assert.equal(stale.status, 409, 'someone else saved in between');
  assert.equal(stale.body.code, 'STALE');

  const clash = await a.patch(`${base}/rooms/${other.id}`, { version: 1, room_no: '201' });
  assert.equal(clash.status, 409);
  assert.deepEqual(fieldsOf(clash), ['body.room_no']);

  const back = await a.patch(`${base}/rooms/${room.id}`, { version: 2, elec_mode: 'none' });
  assert.equal(back.body.elec_fixed_per_bed, null, 'switching away from fixed clears the amount');
  const needAmount = await a.patch(`${base}/rooms/${room.id}`, { version: 3, elec_mode: 'fixed' });
  assert.deepEqual(fieldsOf(needAmount), ['body.elec_fixed_per_bed']);

  assert.equal((await a.patch(`${base}/rooms/${room.id}`, { version: 3 })).status, 400, 'nothing to change');
  assert.equal(
    (await a.patch(`${base}/rooms/${room.id}`, { rent_per_bed: 1 })).status,
    400,
    'version required',
  );
  const badFloor = await a.patch(`${base}/rooms/${room.id}`, {
    version: 3,
    floor_id: '00000000-0000-4000-8000-000000000000',
  });
  assert.deepEqual(fieldsOf(badFloor), ['body.floor_id']);

  const { rows } = await s.pool.query(
    "SELECT detail FROM audit_log WHERE action = 'room.edit' AND detail->>'room_id' = $1 ORDER BY id",
    [room.id],
  );
  assert.deepEqual(rows[0].detail.rent_per_bed, { from: 800000, to: 750050 });
  assert.deepEqual(rows[0].detail.room_no, { from: '101', to: '201' });
});

test('two edits of the same room at the same moment: one wins, the other is told to reload', async () => {
  const { a, base, floorId } = await setup();
  const [room] = await addRooms(a, base, floorId, ['401']);
  const rs = await Promise.all([
    a.patch(`${base}/rooms/${room.id}`, { version: 1, sharing: 5 }),
    a.patch(`${base}/rooms/${room.id}`, { version: 1, sharing: 1 }),
    a.patch(`${base}/rooms/${room.id}`, { version: 1, rent_per_bed: 1 }),
  ]);
  const codes = rs.map((r) => r.status).sort();
  assert.deepEqual(codes, [200, 409, 409]);
  const now = (await a.get(`${base}/rooms/${room.id}`)).body;
  assert.equal(now.version, 2);
  assert.equal(now.beds.length, now.sharing, 'bed count always matches sharing');
});

test('remove: unused room is deleted; room with history is retired and its number reusable', async () => {
  const { a, base, floorId } = await setup();
  const [r1, r2] = await addRooms(a, base, floorId, ['501', '502']);
  let d = await a.del(`${base}/rooms/${r1.id}`);
  assert.equal(d.status, 200);
  assert.equal(d.body.result, 'deleted');
  assert.equal((await a.get(`${base}/rooms/${r1.id}`)).status, 404);

  await s.pool.query('CREATE TABLE IF NOT EXISTS test_bed_history2 (bed_id UUID REFERENCES beds (id))');
  await s.pool.query('INSERT INTO test_bed_history2 VALUES ($1)', [r2.beds[0].id]);
  d = await a.del(`${base}/rooms/${r2.id}`);
  assert.equal(d.body.result, 'retired');
  const kept = await s.pool.query('SELECT archived FROM rooms WHERE id = $1', [r2.id]);
  assert.equal(kept.rows[0].archived, true, 'kept for history');
  assert.equal((await a.get(`${base}/rooms`)).body.totals.rooms, 0, 'hidden from the map');
  const again = await addRooms(a, base, floorId, ['502']);
  assert.notEqual(again[0].id, r2.id, 'number reused by a new room');

  // Floors: one with rooms can't be removed; an empty one is deleted; one with retired rooms is retired.
  let f = await a.del(`${base}/floors/${floorId}`);
  assert.equal(f.status, 409);
  await a.del(`${base}/rooms/${again[0].id}`);
  f = await a.del(`${base}/floors/${floorId}`);
  assert.equal(f.body.result, 'retired', 'room 502 (retired) still sits on it');
  const empty = (await a.post(`${base}/floors`, { name: 'Terrace' })).body.id;
  assert.equal((await a.del(`${base}/floors/${empty}`)).body.result, 'deleted');
  assert.deepEqual((await a.get(`${base}/rooms`)).body.floors, []);
  await s.pool.query('DROP TABLE test_bed_history2');
});

test('floors: names unique per PG, rename, reorder (exact list only), limits on input', async () => {
  const { a, base, floorId } = await setup();
  const dup = await a.post(`${base}/floors`, { name: ' 1ST FLOOR ' });
  assert.equal(dup.status, 409);
  assert.deepEqual(fieldsOf(dup), ['body.name']);
  assert.deepEqual(fieldsOf(await a.post(`${base}/floors`, { name: '' })), ['body.name']);
  assert.deepEqual(fieldsOf(await a.post(`${base}/floors`, { name: 'x'.repeat(41) })), ['body.name']);

  const g = (await a.post(`${base}/floors`, { name: 'Ground' })).body.id;
  const t = (await a.post(`${base}/floors`, { name: 'Terrace' })).body.id;
  const ren = await a.patch(`${base}/floors/${t}`, { name: '2nd floor' });
  assert.equal(ren.body.name, '2nd floor');

  const ord = await a.put(`${base}/floors/order`, { floor_ids: [g, floorId, t] });
  assert.equal(ord.status, 200);
  assert.deepEqual(
    ord.body.map((f) => f.name),
    ['Ground', '1st floor', '2nd floor'],
  );
  assert.equal((await a.put(`${base}/floors/order`, { floor_ids: [g, floorId] })).status, 409, 'missing one');
  assert.equal((await a.put(`${base}/floors/order`, { floor_ids: [g, g, t] })).status, 409, 'one twice');
  const map = (await a.get(`${base}/rooms`)).body;
  assert.deepEqual(
    map.floors.map((f) => f.name),
    ['Ground', '1st floor', '2nd floor'],
  );
});

test('who may do what: everyone sees the bed map, only the owner changes setup', async () => {
  const { a: owner, base, floorId, propertyId } = await setup();
  const [room] = await addRooms(owner, base, floorId, ['601']);
  const staff = {};
  for (const role of ['manager', 'caretaker']) {
    const mobile = newMobile();
    const r = await owner.post('/staff', {
      name: role,
      mobile,
      role,
      password: PASSWORD,
      property_ids: [propertyId],
    });
    assert.equal(r.status, 201);
    staff[role] = agent(s.base);
    await staff[role].post('/auth/login', { mobile, password: PASSWORD });
  }
  const changes = [
    ['POST', `${base}/floors`, { name: 'Staff floor' }],
    ['PATCH', `${base}/floors/${floorId}`, { name: 'Renamed' }],
    ['PUT', `${base}/floors/order`, { floor_ids: [floorId] }],
    ['DELETE', `${base}/floors/${floorId}`],
    ['POST', `${base}/rooms`, { ...ROOM, floor_id: floorId, room_nos: ['999'] }],
    ['PATCH', `${base}/rooms/${room.id}`, { version: 1, rent_per_bed: 1 }],
    ['DELETE', `${base}/rooms/${room.id}`],
  ];
  for (const who of Object.values(staff)) {
    assert.equal((await who.get(`${base}/rooms`)).status, 200);
    assert.equal((await who.get(`${base}/rooms/${room.id}`)).status, 200);
    for (const [method, path, body] of changes) {
      assert.equal((await who.call(method, path, body)).status, 403, `${method} ${path}`);
    }
  }
  for (const [method, path, body] of [...changes, ['GET', `${base}/rooms`]]) {
    assert.equal((await agent(s.base).call(method, path, body)).status, 401, `${method} ${path} signed out`);
  }
  const after = (await owner.get(`${base}/rooms/${room.id}`)).body;
  assert.equal(after.version, 1, 'nothing changed');
});

test('another owner gets 404 everywhere and can’t use their own PG to reach these rooms', async () => {
  const A = await setup();
  const B = await setup();
  const [room] = await addRooms(A.a, A.base, A.floorId, ['701']);
  const probes = [
    ['GET', `${A.base}/rooms`],
    ['GET', `${A.base}/rooms/${room.id}`],
    ['POST', `${A.base}/floors`, { name: 'Mine' }],
    ['PATCH', `${A.base}/floors/${A.floorId}`, { name: 'Mine' }],
    ['DELETE', `${A.base}/floors/${A.floorId}`],
    ['POST', `${A.base}/rooms`, { ...ROOM, floor_id: A.floorId, room_nos: ['1'] }],
    ['PATCH', `${A.base}/rooms/${room.id}`, { version: 1, rent_per_bed: 1 }],
    ['DELETE', `${A.base}/rooms/${room.id}`],
    // through B's own PG, with A's ids
    ['GET', `${B.base}/rooms/${room.id}`],
    ['PATCH', `${B.base}/rooms/${room.id}`, { version: 1, rent_per_bed: 1 }],
    ['DELETE', `${B.base}/rooms/${room.id}`],
    ['PATCH', `${B.base}/floors/${A.floorId}`, { name: 'Mine' }],
    ['DELETE', `${B.base}/floors/${A.floorId}`],
  ];
  for (const [method, path, body] of probes) {
    assert.equal((await B.a.call(method, path, body)).status, 404, `${method} ${path}`);
  }
  const steal = await B.a.post(`${B.base}/rooms`, { ...ROOM, floor_id: A.floorId, room_nos: ['1'] });
  assert.equal(steal.status, 400, 'can’t put a room on another owner’s floor');
  const order = await B.a.put(`${B.base}/floors/order`, { floor_ids: [A.floorId] });
  assert.equal(order.status, 409);
  assert.equal((await A.a.get(`${A.base}/rooms/${room.id}`)).body.version, 1, 'A’s room untouched');

  // Even a direct database write can't put B's room on A's floor.
  await assert.rejects(
    s.pool.query(
      `INSERT INTO rooms (account_id, property_id, floor_id, room_no, sharing, ac, balcony, attached_bath,
                          rent_per_bed, elec_mode)
       SELECT account_id, id, $2, 'X1', 1, false, false, false, 0, 'none' FROM properties WHERE id = $1`,
      [B.propertyId, A.floorId],
    ),
    /foreign key/,
  );
  assert.ok(!s.logs.some((l) => /"level":"error"/.test(l)), 'no server errors:\n' + s.logs.join('\n'));
});

test('several rooms in one go, each its own way: sharing, rent, AC, bathroom and amenities per room', async () => {
  const { a, base, floorId } = await setup();
  const r = await a.post(`${base}/rooms`, {
    ...ROOM, // shared: triple, AC, attached bath, ₹8,000
    floor_id: floorId,
    amenities: ['wardrobe'],
    rooms: [
      { room_no: '101', sharing: 2 },
      { room_no: '102', sharing: 2 },
      { room_no: '103' },
      { room_no: '104' },
      {
        room_no: '105',
        sharing: 1,
        rent_per_bed: 1200000,
        balcony: true,
        amenities: ['tv', 'geyser', 'tv', 'fridge'],
        notes: '  Corner room,   big window ',
      },
    ],
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const got = Object.fromEntries(
    r.body.rooms.map((x) => [
      x.room_no,
      [x.sharing, x.beds.length, x.rent_per_bed, x.ac, x.balcony, x.amenities, x.notes],
    ]),
  );
  assert.deepEqual(got, {
    101: [2, 2, 800000, true, false, ['wardrobe'], ''],
    102: [2, 2, 800000, true, false, ['wardrobe'], ''],
    103: [3, 3, 800000, true, false, ['wardrobe'], ''],
    104: [3, 3, 800000, true, false, ['wardrobe'], ''],
    // Only room 105 gets the balcony and its own amenities (repeats dropped, kept in list order).
    105: [1, 1, 1200000, true, true, ['geyser', 'tv', 'fridge'], 'Corner room, big window'],
  });
  assert.equal((await a.get(`${base}/rooms`)).body.totals.beds, 11);

  // The activity log says which rooms differed from the shared details.
  const { rows } = await s.pool.query(
    `SELECT detail FROM audit_log WHERE action = 'room.create' AND property_id = $1`,
    [base.split('/')[2]],
  );
  assert.deepEqual(
    rows[0].detail.rooms.map((x) => x.room_no),
    ['101', '102', '105'],
  );
});

test('per-room list: wrong values point at the right room, nothing half-added', async () => {
  const { a, base, floorId } = await setup();
  const bad = await a.post(`${base}/rooms`, {
    ...ROOM,
    floor_id: floorId,
    rooms: [{ room_no: '201' }, { room_no: '202', sharing: 0, amenities: ['laundry'] }],
  });
  assert.equal(bad.status, 400);
  assert.deepEqual(fieldsOf(bad), ['body.rooms.1.amenities.0', 'body.rooms.1.sharing']);

  const twice = await a.post(`${base}/rooms`, {
    ...ROOM,
    floor_id: floorId,
    rooms: [{ room_no: '201' }, { room_no: '201' }],
  });
  assert.deepEqual(fieldsOf(twice), ['body.room_nos']);
  const both = await a.post(`${base}/rooms`, {
    ...ROOM,
    floor_id: floorId,
    room_nos: ['201'],
    rooms: [{ room_no: '202' }],
  });
  assert.deepEqual(fieldsOf(both), ['body.room_nos']);
  const none = await a.post(`${base}/rooms`, { ...ROOM, floor_id: floorId });
  assert.deepEqual(fieldsOf(none), ['body.room_nos']);

  // 202 already exists → the whole batch is refused, 201 is not added either.
  await addRooms(a, base, floorId, ['202']);
  const clash = await a.post(`${base}/rooms`, {
    ...ROOM,
    floor_id: floorId,
    rooms: [{ room_no: '201', sharing: 1 }, { room_no: '202' }],
  });
  assert.equal(clash.status, 409);
  assert.deepEqual(
    (await a.get(`${base}/rooms`)).body.rooms.map((x) => x.room_no),
    ['202'],
  );
});

test('edit one room’s amenities and notes; others untouched; the database refuses unknown amenities', async () => {
  const { a, base, floorId } = await setup();
  const [r1, r2] = await addRooms(a, base, floorId, ['301', '302'], { amenities: ['geyser'] });
  const e = await a.patch(`${base}/rooms/${r1.id}`, {
    version: r1.version,
    amenities: ['cooler', 'geyser', 'window'],
    notes: 'Near the stairs',
  });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.deepEqual([e.body.amenities, e.body.notes], [['geyser', 'cooler', 'window'], 'Near the stairs']);
  const other = (await a.get(`${base}/rooms/${r2.id}`)).body;
  assert.deepEqual([other.amenities, other.notes], [['geyser'], '']);

  // Same list again → saved, but the log records no amenity change.
  const again = await a.patch(`${base}/rooms/${r1.id}`, {
    version: e.body.version,
    amenities: ['window', 'geyser', 'cooler'],
  });
  assert.equal(again.status, 200);
  const { rows } = await s.pool.query(
    `SELECT detail FROM audit_log WHERE action = 'room.edit' ORDER BY id DESC LIMIT 1`,
  );
  assert.equal(rows[0].detail.amenities, undefined);

  const clear = await a.patch(`${base}/rooms/${r1.id}`, {
    version: again.body.version,
    amenities: [],
    notes: '',
  });
  assert.deepEqual([clear.body.amenities, clear.body.notes], [[], '']);
  const tooLong = await a.patch(`${base}/rooms/${r1.id}`, {
    version: clear.body.version,
    notes: 'x'.repeat(201),
  });
  assert.deepEqual(fieldsOf(tooLong), ['body.notes']);

  await assert.rejects(
    s.pool.query(`UPDATE rooms SET amenities = '{jacuzzi}' WHERE id = $1`, [r1.id]),
    /check constraint/,
  );
});

test('PG facilities: laundry, Wi-Fi, meals… set, cleared, checked, and shown to staff', async () => {
  const o = await signUpOwner(s.base);
  const path = `/properties/${o.propertyId}`;
  const r = await o.a.patch(path, {
    facilities: ['meals', 'laundry', 'wifi', 'laundry'],
    facilities_note: ' Veg food only ',
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(
    [r.body.facilities, r.body.facilities_note],
    [['wifi', 'laundry', 'meals'], 'Veg food only'],
  );
  assert.deepEqual((await o.a.get('/auth/me')).body.properties[0].facilities, ['wifi', 'laundry', 'meals']);

  const bad = await o.a.patch(path, { facilities: ['swimming_pool'] });
  assert.equal(bad.status, 400);
  assert.deepEqual(fieldsOf(bad), ['body.facilities.0']);

  const clear = await o.a.patch(path, { facilities: [], facilities_note: '' });
  assert.deepEqual([clear.body.facilities, clear.body.facilities_note], [[], '']);
  await assert.rejects(
    s.pool.query(`UPDATE properties SET facilities = '{pool}' WHERE id = $1`, [o.propertyId]),
    /check constraint/,
  );
});

test('the app and the database use the same amenity and facility lists', async () => {
  const fs = await import('node:fs/promises');
  const { ROOM_AMENITIES, PG_FACILITIES } = await import('../src/amenities.js');
  const web = await import('../../web/src/rooms.js');
  assert.deepEqual(Object.keys(web.AMENITIES), ROOM_AMENITIES);
  assert.deepEqual(Object.keys(web.FACILITIES), PG_FACILITIES);
  const sql = await fs.readFile(
    new URL('../../../db/migrations/0009_amenities.sql', import.meta.url),
    'utf8',
  );
  const list = (col) =>
    [
      ...sql
        .split(`${col} <@ ARRAY[`)[1]
        .split(']')[0]
        .matchAll(/'([a-z_]+)'/g),
    ].map((m) => m[1]);
  assert.deepEqual(list('amenities'), ROOM_AMENITIES);
  assert.deepEqual(list('facilities'), PG_FACILITIES);
});
