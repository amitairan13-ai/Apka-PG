// Floors, rooms and beds of one PG (brief §1, §3), and the bed map.
// Everyone who may open the PG sees them; only the owner changes them.
// Nothing with history is deleted: a bed, room or floor that later records point at is retired.
import express from 'express';
import { z } from 'zod';
import { roomElectricity, sameAsPg } from '../services.js';
import { pickList, ROOM_AMENITIES, sameList } from '../amenities.js';
import { audit } from '../audit.js';
import { bedStatuses, occupiedBedIds } from '../beds.js';
import { inOrder, withTransaction } from '../db/tx.js';
import { AppError, badRequest, conflict, notFound } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { loadProperty, parseId, requirePermission } from '../auth/middleware.js';
import { optionalText, paise, roomNo, text, uuid, yesNo } from '../schemas.js';

export const MAX_FLOORS = 50;
export const MAX_ROOMS = 500;
export const MAX_ROOMS_PER_ADD = 50;
const MAX_RENT = 50_000_000; // ₹5,00,000
const MAX_ELEC = 5_000_000; // ₹50,000

const ELEC_MODES = ['meter', 'fixed', 'none'];
const roomFields = {
  floor_id: z.string({ error: 'Choose a floor' }).refine((v) => uuid.safeParse(v).success, 'Choose a floor'),
  sharing: z
    .number({ error: 'Choose how many beds (1 to 15)' })
    .int('Choose how many beds (1 to 15)')
    .min(1, 'A room has 1 to 15 beds')
    .max(15, 'A room has 1 to 15 beds'),
  ac: yesNo('AC'),
  balcony: yesNo('balcony'),
  attached_bath: yesNo('bathroom'),
  rent_per_bed: paise('Rent per bed', MAX_RENT),
  elec_mode: z.enum(ELEC_MODES, { error: 'Choose how electricity is charged' }),
  elec_fixed_per_bed: paise('Electricity per bed', MAX_ELEC).nullable().optional(),
  amenities: pickList(ROOM_AMENITIES, 'amenities').optional(),
  notes: optionalText('Notes', 200),
};

/** What can differ room by room when adding several at once (floor and electricity are shared). */
const PER_ROOM = ['sharing', 'ac', 'balcony', 'attached_bath', 'rent_per_bed', 'amenities', 'notes'];
const roomItem = z.object({
  room_no: roomNo,
  ...Object.fromEntries(PER_ROOM.map((k) => [k, roomFields[k].optional()])),
});

const createBody = z
  .object({
    ...roomFields,
    // Left out: the PG's electricity (Settings → Services).
    elec_mode: roomFields.elec_mode.optional(),
    // Either room numbers that all get the details above…
    room_nos: z
      .array(roomNo, { error: 'Enter at least one room number' })
      .min(1, 'Enter at least one room number')
      .max(MAX_ROOMS_PER_ADD, `Add up to ${MAX_ROOMS_PER_ADD} rooms at a time`)
      .optional(),
    // …or a list of rooms, each taking the details above unless it says otherwise.
    rooms: z
      .array(roomItem, { error: 'Enter at least one room number' })
      .min(1, 'Enter at least one room number')
      .max(MAX_ROOMS_PER_ADD, `Add up to ${MAX_ROOMS_PER_ADD} rooms at a time`)
      .optional(),
  })
  .superRefine((b, ctx) => {
    if (!b.room_nos === !b.rooms) {
      ctx.addIssue({ code: 'custom', path: ['room_nos'], message: 'Enter at least one room number' });
      return;
    }
    const nos = b.room_nos || b.rooms.map((x) => x.room_no);
    const seen = new Set();
    for (const no of nos) {
      if (seen.has(no)) {
        ctx.addIssue({ code: 'custom', path: ['room_nos'], message: `Room ${no} is listed twice` });
        return;
      }
      seen.add(no);
    }
  });

const editBody = z.object({
  version: z.number({ error: 'Reload and try again' }).int().min(1),
  room_no: roomNo.optional(),
  ...Object.fromEntries(Object.entries(roomFields).map(([k, v]) => [k, v.optional()])),
});

const floorBody = z.object({ name: text('Floor name', 40) });
const orderBody = z.object({
  floor_ids: z.array(uuid, { error: 'Send every floor once' }).min(1).max(MAX_FLOORS),
});

/** Fixed electricity needs an amount; any other mode never keeps one. Returns the stored value. */
/** The PG's electricity service (rooms follow it unless they have their own setting). */
async function pgElectricity(c, propertyId) {
  const { rows } = await c.query(
    "SELECT mode, amount FROM property_services WHERE property_id = $1 AND key = 'electricity'",
    [propertyId],
  );
  return rows[0] ? { mode: rows[0].mode, amount: Number(rows[0].amount) } : { mode: 'meter', amount: 0 };
}

function fixedAmount(mode, amount) {
  if (mode !== 'fixed') return null;
  if (amount === null || amount === undefined) {
    const message = 'Enter the fixed electricity amount per bed';
    throw badRequest('Please check the highlighted fields', {
      fields: [{ field: 'body.elec_fixed_per_bed', message }],
    });
  }
  return amount;
}

const fieldError = (status, field, message) =>
  new AppError(status, status === 409 ? 'CONFLICT' : 'VALIDATION', message, {
    fields: [{ field: `body.${field}`, message }],
  });

const naturalCompare = (a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

const publicFloor = (f) => ({ id: f.id, name: f.name, sort_order: f.sort_order });

function publicRoom(r, beds, statuses = new Map()) {
  return {
    id: r.id,
    floor_id: r.floor_id,
    room_no: r.room_no,
    sharing: r.sharing,
    ac: r.ac,
    balcony: r.balcony,
    attached_bath: r.attached_bath,
    rent_per_bed: r.rent_per_bed,
    elec_mode: r.elec_mode,
    elec_fixed_per_bed: r.elec_fixed_per_bed,
    elec_own: r.elec_own,
    amenities: r.amenities,
    notes: r.notes,
    version: r.version,
    beds: beds
      .filter((b) => b.room_id === r.id && !b.archived)
      .sort((a, b) => a.bed_no - b.bed_no)
      .map((b) => {
        const st = statuses.get(b.id);
        return {
          id: b.id,
          bed_no: b.bed_no,
          label: `${r.room_no}-${b.bed_no}`,
          status: st?.status || 'vacant',
          tenant: st?.tenant || null,
          dues: Boolean(st?.dues),
        };
      }),
  };
}

/** Delete a row if nothing points at it; otherwise retire it. Returns 'deleted' or 'retired'. */
async function deleteOrRetire(c, table, id) {
  await c.query('SAVEPOINT remove_row');
  try {
    await c.query(`DELETE FROM ${table} WHERE id = $1`, [id]);
    await c.query('RELEASE SAVEPOINT remove_row');
    return 'deleted';
  } catch (err) {
    if (err.code !== '23503') throw err; // only "something still points at it" means retire
    await c.query('ROLLBACK TO SAVEPOINT remove_row');
    await c.query(`UPDATE ${table} SET archived = true WHERE id = $1`, [id]);
    return 'retired';
  }
}

/**
 * Makes the room have exactly `sharing` beds in use. Growing brings back the room's retired beds
 * first (lowest numbers first), then adds new numbers. Shrinking removes the highest-numbered empty
 * beds; an occupied bed is never touched.
 */
async function syncBeds(c, room, sharing) {
  const { rows: beds } = await c.query(
    'SELECT id, bed_no, archived FROM beds WHERE room_id = $1 ORDER BY bed_no',
    [room.id],
  );
  const inUse = beds.filter((b) => !b.archived);
  const added = [];
  const removed = [];
  if (inUse.length < sharing) {
    let need = sharing - inUse.length;
    for (let n = 1; need > 0; n++) {
      const b = beds.find((x) => x.bed_no === n);
      if (b && !b.archived) continue;
      if (b) await c.query('UPDATE beds SET archived = false WHERE id = $1', [b.id]);
      else
        await c.query('INSERT INTO beds (property_id, room_id, bed_no) VALUES ($1, $2, $3)', [
          room.property_id,
          room.id,
          n,
        ]);
      added.push(n);
      need--;
    }
  } else if (inUse.length > sharing) {
    const occupied = await occupiedBedIds(
      c,
      inUse.map((b) => b.id),
    );
    const empty = inUse.filter((b) => !occupied.has(b.id)).sort((a, b) => b.bed_no - a.bed_no);
    const remove = inUse.length - sharing;
    if (empty.length < remove) {
      throw fieldError(
        409,
        'sharing',
        `Only ${empty.length} of the beds are empty. Move tenants out before making the room smaller.`,
      );
    }
    for (const b of empty.slice(0, remove)) {
      await deleteOrRetire(c, 'beds', b.id);
      removed.push(b.bed_no);
    }
  }
  return { added, removed };
}

async function loadFloor(c, propertyId, floorId, { lock = false } = {}) {
  const id = parseId(floorId, 'Floor');
  const { rows } = await c.query(
    `SELECT * FROM floors WHERE id = $1 AND property_id = $2 AND NOT archived${lock ? ' FOR UPDATE' : ''}`,
    [id, propertyId],
  );
  if (!rows[0]) throw notFound('Floor');
  return rows[0];
}

async function loadRoom(c, propertyId, roomId, { lock = false } = {}) {
  const id = parseId(roomId, 'Room');
  const { rows } = await c.query(
    `SELECT * FROM rooms WHERE id = $1 AND property_id = $2 AND NOT archived${lock ? ' FOR UPDATE' : ''}`,
    [id, propertyId],
  );
  if (!rows[0]) throw notFound('Room');
  return rows[0];
}

/** A floor id from the body must be a floor of this PG — a wrong one is a field error, not a 404. */
async function checkFloor(c, propertyId, floorId) {
  const { rows } = await c.query(
    'SELECT id FROM floors WHERE id = $1 AND property_id = $2 AND NOT archived',
    [floorId, propertyId],
  );
  if (!rows[0]) throw fieldError(400, 'floor_id', 'Choose a floor of this PG');
}

async function takenRoomNos(c, propertyId, nos, exceptId = null) {
  const { rows } = await c.query(
    `SELECT room_no FROM rooms
      WHERE property_id = $1 AND NOT archived AND room_no = ANY($2::text[]) AND id IS DISTINCT FROM $3`,
    [propertyId, nos, exceptId],
  );
  return rows.map((r) => r.room_no).sort(naturalCompare);
}

const roomsTaken = (nos) =>
  fieldError(
    409,
    'room_nos',
    nos.length === 1
      ? `Room ${nos[0]} already exists in this PG`
      : `These rooms already exist in this PG: ${nos.join(', ')}`,
  );

/** Everything the bed map and the rooms screen need, in one answer. */
async function propertySetup(db, propertyId) {
  const [floors, rooms, beds, statuses] = await inOrder([
    () =>
      db.query(
        'SELECT * FROM floors WHERE property_id = $1 AND NOT archived ORDER BY sort_order, created_at',
        [propertyId],
      ),
    () => db.query('SELECT * FROM rooms WHERE property_id = $1 AND NOT archived', [propertyId]),
    () =>
      db.query('SELECT id, room_id, bed_no, archived FROM beds WHERE property_id = $1 AND NOT archived', [
        propertyId,
      ]),
    () => bedStatuses(db, propertyId),
  ]);
  const list = rooms.rows
    .sort((a, b) => naturalCompare(a.room_no, b.room_no))
    .map((r) => publicRoom(r, beds.rows, statuses));
  const all = list.flatMap((r) => r.beds);
  const count = (st) => all.filter((b) => b.status === st).length;
  return {
    floors: floors.rows.map(publicFloor),
    rooms: list,
    totals: {
      rooms: list.length,
      beds: all.length,
      vacant: count('vacant'),
      occupied: count('occupied') + count('notice'),
      notice: count('notice'),
      booked: count('booked'),
    },
  };
}

export function roomRoutes({ pool }) {
  const r = express.Router({ mergeParams: true });
  // Every route: the PG must be one this user may open (else 404, like a PG that doesn't exist).
  const pg = (db, req) => loadProperty(db, req.user, req.params.propertyId);

  r.get('/rooms', requirePermission('rooms.view'), async (req, res) => {
    const p = await pg(pool, req);
    res.json(await propertySetup(pool, p.id));
  });

  r.get('/rooms/:roomId', requirePermission('rooms.view'), async (req, res) => {
    const p = await pg(pool, req);
    const room = await loadRoom(pool, p.id, req.params.roomId);
    const { rows: beds } = await pool.query('SELECT * FROM beds WHERE room_id = $1', [room.id]);
    res.json(publicRoom(room, beds, await bedStatuses(pool, p.id)));
  });

  // ── Floors ─────────────────────────────────────────────────────────────
  const floorNameTaken = () => fieldError(409, 'name', 'This PG already has a floor with this name');

  r.post('/floors', requirePermission('rooms.manage'), validate({ body: floorBody }), async (req, res) => {
    try {
      const floor = await withTransaction(pool, async (c) => {
        const p = await pg(c, req);
        await c.query('SELECT id FROM properties WHERE id = $1 FOR UPDATE', [p.id]);
        const { rows: n } = await c.query(
          'SELECT count(*)::int AS n, coalesce(max(sort_order), -1) AS top FROM floors WHERE property_id = $1 AND NOT archived',
          [p.id],
        );
        if (n[0].n >= MAX_FLOORS) throw badRequest(`A PG can have up to ${MAX_FLOORS} floors`);
        const { rows } = await c.query(
          `INSERT INTO floors (account_id, property_id, name, sort_order) VALUES ($1, $2, $3, $4) RETURNING *`,
          [p.account_id, p.id, req.valid.body.name, Math.min(n[0].top + 1, 100000)],
        );
        await audit(c, req, 'floor.create', { propertyId: p.id, detail: { name: rows[0].name } });
        return rows[0];
      });
      res.status(201).json(publicFloor(floor));
    } catch (err) {
      if (err.code === '23505') throw floorNameTaken();
      throw err;
    }
  });

  r.put(
    '/floors/order',
    requirePermission('rooms.manage'),
    validate({ body: orderBody }),
    async (req, res) => {
      const ids = req.valid.body.floor_ids;
      const floors = await withTransaction(pool, async (c) => {
        const p = await pg(c, req);
        const { rows } = await c.query(
          'SELECT id FROM floors WHERE property_id = $1 AND NOT archived FOR UPDATE',
          [p.id],
        );
        const current = new Set(rows.map((f) => f.id));
        if (
          new Set(ids).size !== ids.length ||
          ids.length !== current.size ||
          !ids.every((id) => current.has(id))
        )
          throw conflict('The floors changed meanwhile. Reload and try again.');
        for (const [i, id] of ids.entries())
          await c.query('UPDATE floors SET sort_order = $2, updated_at = now() WHERE id = $1', [id, i]);
        await audit(c, req, 'floor.reorder', { propertyId: p.id, detail: { floor_ids: ids } });
        const out = await c.query(
          'SELECT * FROM floors WHERE property_id = $1 AND NOT archived ORDER BY sort_order',
          [p.id],
        );
        return out.rows;
      });
      res.json(floors.map(publicFloor));
    },
  );

  r.patch(
    '/floors/:floorId',
    requirePermission('rooms.manage'),
    validate({ body: floorBody }),
    async (req, res) => {
      try {
        const floor = await withTransaction(pool, async (c) => {
          const p = await pg(c, req);
          const before = await loadFloor(c, p.id, req.params.floorId, { lock: true });
          const { rows } = await c.query(
            'UPDATE floors SET name = $2, updated_at = now() WHERE id = $1 RETURNING *',
            [before.id, req.valid.body.name],
          );
          if (before.name !== rows[0].name)
            await audit(c, req, 'floor.edit', {
              propertyId: p.id,
              detail: { floor_id: before.id, name: { from: before.name, to: rows[0].name } },
            });
          return rows[0];
        });
        res.json(publicFloor(floor));
      } catch (err) {
        if (err.code === '23505') throw floorNameTaken();
        throw err;
      }
    },
  );

  r.delete('/floors/:floorId', requirePermission('rooms.manage'), async (req, res) => {
    const result = await withTransaction(pool, async (c) => {
      const p = await pg(c, req);
      const floor = await loadFloor(c, p.id, req.params.floorId, { lock: true });
      const { rows } = await c.query(
        'SELECT count(*)::int AS n FROM rooms WHERE floor_id = $1 AND NOT archived',
        [floor.id],
      );
      if (rows[0].n > 0)
        throw conflict(
          `This floor still has ${rows[0].n === 1 ? '1 room' : `${rows[0].n} rooms`}. Move or remove them first.`,
        );
      const how = await deleteOrRetire(c, 'floors', floor.id);
      await audit(c, req, 'floor.remove', {
        propertyId: p.id,
        detail: { floor_id: floor.id, name: floor.name, result: how },
      });
      return how;
    });
    res.json({ result });
  });

  // ── Rooms ──────────────────────────────────────────────────────────────
  r.post('/rooms', requirePermission('rooms.manage'), validate({ body: createBody }), async (req, res) => {
    const b = req.valid.body;
    const common = {
      sharing: b.sharing,
      ac: b.ac,
      balcony: b.balcony,
      attached_bath: b.attached_bath,
      rent_per_bed: b.rent_per_bed,
      amenities: b.amenities ?? [],
      notes: b.notes ?? '',
    };
    // Each room: the shared details, then whatever that room says differently.
    const specs = (b.rooms || b.room_nos.map((room_no) => ({ room_no }))).map((x) => {
      const own = Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined));
      return { ...common, ...own, notes: own.notes ?? common.notes };
    });
    const nos = specs.map((x) => x.room_no);
    try {
      const created = await withTransaction(pool, async (c) => {
        const p = await pg(c, req);
        await c.query('SELECT id FROM properties WHERE id = $1 FOR UPDATE', [p.id]);
        const pgElec = await pgElectricity(c, p.id);
        const elecMode = b.elec_mode ?? roomElectricity(pgElec).elec_mode;
        const elecFixed =
          b.elec_mode === undefined
            ? roomElectricity(pgElec).elec_fixed_per_bed
            : fixedAmount(b.elec_mode, b.elec_fixed_per_bed);
        const elecOwn = !sameAsPg({ elec_mode: elecMode, elec_fixed_per_bed: elecFixed }, pgElec);
        await checkFloor(c, p.id, b.floor_id);
        const taken = await takenRoomNos(c, p.id, nos);
        if (taken.length) throw roomsTaken(taken);
        const { rows: n } = await c.query(
          'SELECT count(*)::int AS n FROM rooms WHERE property_id = $1 AND NOT archived',
          [p.id],
        );
        if (n[0].n + nos.length > MAX_ROOMS)
          throw badRequest(
            `A PG can have up to ${MAX_ROOMS} rooms (this PG has ${n[0].n}). Add fewer rooms.`,
          );
        const ids = [];
        for (const spec of specs) {
          const { rows } = await c.query(
            `INSERT INTO rooms (account_id, property_id, floor_id, room_no, sharing, ac, balcony,
                                attached_bath, rent_per_bed, elec_mode, elec_fixed_per_bed, amenities, notes, elec_own)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *`,
            [
              p.account_id,
              p.id,
              b.floor_id,
              spec.room_no,
              spec.sharing,
              spec.ac,
              spec.balcony,
              spec.attached_bath,
              spec.rent_per_bed,
              elecMode,
              elecFixed,
              spec.amenities,
              spec.notes,
              elecOwn,
            ],
          );
          await syncBeds(c, rows[0], spec.sharing);
          ids.push(rows[0].id);
        }
        await audit(c, req, 'room.create', {
          propertyId: p.id,
          detail: {
            room_nos: nos,
            floor_id: b.floor_id,
            sharing: b.sharing,
            ac: b.ac,
            balcony: b.balcony,
            attached_bath: b.attached_bath,
            rent_per_bed: b.rent_per_bed,
            amenities: common.amenities,
            elec_mode: elecMode,
            elec_fixed_per_bed: elecFixed,
            elec_own: elecOwn,
            // Rooms that differ from the details above, and how.
            ...(b.rooms && b.rooms.some((x) => Object.keys(x).length > 1)
              ? { rooms: b.rooms.filter((x) => Object.keys(x).length > 1) }
              : {}),
          },
        });
        const setup = await propertySetup(c, p.id);
        return setup.rooms.filter((x) => ids.includes(x.id));
      });
      res.status(201).json({ rooms: created });
    } catch (err) {
      // Someone added the same room number at the same moment.
      if (err.code === '23505')
        throw fieldError(
          409,
          'room_nos',
          'Someone just added one of these rooms. Reload and check the list.',
        );
      throw err;
    }
  });

  r.patch(
    '/rooms/:roomId',
    requirePermission('rooms.manage'),
    validate({ body: editBody }),
    async (req, res) => {
      const { version, ...b } = req.valid.body;
      const changes = Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined));
      if (!Object.keys(changes).length) throw badRequest('Nothing to change');
      try {
        const room = await withTransaction(pool, async (c) => {
          const p = await pg(c, req);
          const before = await loadRoom(c, p.id, req.params.roomId, { lock: true });
          if (before.version !== version)
            throw new AppError(
              409,
              'STALE',
              'This room was changed by someone else meanwhile. Reload to see the latest, then try again.',
            );
          const after = { ...before, ...changes };
          after.elec_fixed_per_bed = fixedAmount(
            after.elec_mode,
            changes.elec_fixed_per_bed !== undefined ? changes.elec_fixed_per_bed : before.elec_fixed_per_bed,
          );
          if (changes.floor_id && changes.floor_id !== before.floor_id)
            await checkFloor(c, p.id, after.floor_id);
          if (changes.room_no && changes.room_no !== before.room_no) {
            const taken = await takenRoomNos(c, p.id, [after.room_no], before.id);
            if (taken.length)
              throw fieldError(409, 'room_no', `Room ${after.room_no} already exists in this PG`);
          }
          after.elec_own = !sameAsPg(after, await pgElectricity(c, p.id));
          const beds = await syncBeds(c, before, after.sharing);
          const cols = [
            'floor_id',
            'room_no',
            'sharing',
            'ac',
            'balcony',
            'attached_bath',
            'rent_per_bed',
            'elec_mode',
            'elec_fixed_per_bed',
            'amenities',
            'notes',
            'elec_own',
          ];
          if (after.notes === undefined || after.notes === null) after.notes = '';
          const { rows } = await c.query(
            `UPDATE rooms SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')},
                    version = version + 1, updated_at = now()
              WHERE id = $1 RETURNING *`,
            [before.id, ...cols.map((k) => after[k])],
          );
          const diff = {};
          for (const k of cols)
            if (Array.isArray(before[k]) ? !sameList(before[k], rows[0][k]) : before[k] !== rows[0][k])
              diff[k] = { from: before[k], to: rows[0][k] };
          if (beds.added.length) diff.beds_added = beds.added;
          if (beds.removed.length) diff.beds_removed = beds.removed;
          await audit(c, req, 'room.edit', {
            propertyId: p.id,
            detail: { room_id: before.id, room_no: rows[0].room_no, ...diff },
          });
          const { rows: bedRows } = await c.query('SELECT * FROM beds WHERE room_id = $1', [before.id]);
          return publicRoom(rows[0], bedRows, await bedStatuses(c, p.id));
        });
        res.json(room);
      } catch (err) {
        if (err.code === '23505')
          throw fieldError(409, 'room_no', 'This room number already exists in this PG');
        throw err;
      }
    },
  );

  r.delete('/rooms/:roomId', requirePermission('rooms.manage'), async (req, res) => {
    const result = await withTransaction(pool, async (c) => {
      const p = await pg(c, req);
      const room = await loadRoom(c, p.id, req.params.roomId, { lock: true });
      const { rows: beds } = await c.query('SELECT id, bed_no FROM beds WHERE room_id = $1', [room.id]);
      const occupied = await occupiedBedIds(
        c,
        beds.map((b) => b.id),
      );
      if (occupied.size)
        throw conflict('Someone is staying in (or booked into) this room. Move them out before removing it.');
      for (const b of beds) await deleteOrRetire(c, 'beds', b.id);
      const how = await deleteOrRetire(c, 'rooms', room.id);
      await audit(c, req, 'room.remove', {
        propertyId: p.id,
        detail: { room_id: room.id, room_no: room.room_no, result: how },
      });
      return how;
    });
    res.json({ result });
  });

  return r;
}
