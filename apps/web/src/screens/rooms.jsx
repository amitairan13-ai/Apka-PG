// Rooms & beds setup (owner only): floors, rooms, sharing, rent, electricity.
// The PG is the one picked in the header.
import { useState } from 'preact/hooks';
import { api } from '../api.js';
import {
  AmenityPicker,
  ConfirmButton,
  FormError,
  RupeeField,
  Segmented,
  SelectField,
  Submit,
  TextField,
  useForm,
} from '../forms.jsx';
import { Icon } from '../icons.jsx';
import { formatRupees, parseRupees, rupeesInput } from '../money.js';
import { Link, navigate } from '../router.jsx';
import { amenityText, ELEC, roomsPath, roomType, sharingOption } from '../rooms.js';
import { can, currentProperty, useSession } from '../session.js';
import { toast } from '../toast.jsx';
import { useLoad } from '../useLoad.js';
import { describe } from './services.jsx';
import { BackLink, LoadError, Loading, NotFoundInline, OwnerOnly } from './settings.jsx';

const MAX_PER_ADD = 50;
const FLOOR_SUGGESTIONS = ['Ground floor', '1st floor', '2nd floor', '3rd floor'];

function useOwnerPg() {
  const s = useSession();
  return { s, pg: currentProperty(s), allowed: can(s, 'rooms.manage') };
}

// ── Rooms & beds overview ────────────────────────────────────────────────
export function RoomsSetup() {
  const { pg, allowed } = useOwnerPg();
  if (!allowed) return <OwnerOnly title="Rooms & beds" />;
  if (!pg) return <NotFoundInline what="PG" back="/settings" />;
  return <RoomsSetupInner key={pg.id} pg={pg} />;
}

function RoomsSetupInner({ pg }) {
  const d = useLoad(roomsPath(pg.id));
  return (
    <>
      <BackLink href="/settings" />
      <h1 class="page-title" tabIndex={-1}>
        Rooms &amp; beds
      </h1>
      <p class="lead">{pg.name}. Add floors first, then the rooms on each floor. Beds are made for you.</p>
      {d.loading && !d.data ? (
        <Loading />
      ) : d.error ? (
        <LoadError error={d.error} onRetry={d.reload} />
      ) : (
        <SetupLists pg={pg} data={d.data} reload={d.reload} />
      )}
    </>
  );
}

function SetupLists({ pg, data, reload }) {
  const { floors, rooms, totals } = data;
  return (
    <>
      {totals.rooms > 0 && (
        <dl class="facts">
          <div>
            <dt>Floors</dt>
            <dd>{floors.length}</dd>
          </div>
          <div>
            <dt>Rooms</dt>
            <dd>{totals.rooms}</dd>
          </div>
          <div>
            <dt>Beds</dt>
            <dd>{totals.beds}</dd>
          </div>
        </dl>
      )}

      <section aria-labelledby="floors">
        <h2 id="floors">Floors</h2>
        {floors.length === 0 && <p class="empty">No floors yet. Add the floors of this PG, lowest first.</p>}
        <ul class="floor-list">
          {floors.map((f, i) => (
            <FloorRow
              key={f.id}
              pg={pg}
              floor={f}
              floors={floors}
              index={i}
              roomCount={rooms.filter((r) => r.floor_id === f.id).length}
              reload={reload}
            />
          ))}
        </ul>
        <AddFloor pg={pg} floors={floors} reload={reload} />
      </section>

      <section aria-labelledby="rooms">
        <div class="section-head">
          <h2 id="rooms">Rooms</h2>
          {floors.length > 0 && (
            <Link href="/settings/rooms/new" class="btn btn-small">
              Add rooms
            </Link>
          )}
        </div>
        {floors.length === 0 ? (
          <p class="empty">Add a floor first, then its rooms.</p>
        ) : rooms.length === 0 ? (
          <p class="empty">
            No rooms yet. Add the rooms of each floor — several in a row at once if you like.
          </p>
        ) : (
          floors.map((f) => {
            const list = rooms.filter((r) => r.floor_id === f.id);
            if (!list.length) return null;
            return (
              <div key={f.id} class="room-group">
                <h3>{f.name}</h3>
                <ul class="menu-list">
                  {list.map((r) => (
                    <li key={r.id}>
                      <Link href={`/settings/rooms/${r.id}`} aria-label={`Room ${r.room_no}: ${roomType(r)}`}>
                        <span class="room-no">{r.room_no}</span>
                        <span class="two-line">
                          <b>{roomType(r)}</b>
                          <small class="mut">
                            {formatRupees(r.rent_per_bed)} a bed · {ELEC[r.elec_mode][0]}
                            {r.amenities?.length ? ` · ${amenityText(r.amenities)}` : ''}
                          </small>
                        </span>
                        <Icon name="chevron" size={18} class="chev" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })
        )}
      </section>
    </>
  );
}

function FloorRow({ pg, floor, floors, index, roomCount, reload }) {
  const [renaming, setRenaming] = useState(false);
  const f = useForm({ name: floor.name });
  const base = `/properties/${pg.id}/floors`;
  const move = async (delta) => {
    const ids = floors.map((x) => x.id);
    [ids[index], ids[index + delta]] = [ids[index + delta], ids[index]];
    const r = await api('PUT', `${base}/order`, { floor_ids: ids });
    if (!r.ok) toast(r.error, { tone: 'bad' });
    reload();
  };
  const remove = async () => {
    const r = await api('DELETE', `${base}/${floor.id}`);
    if (r.ok) toast(`${floor.name} removed`);
    else toast(r.error, { tone: 'bad' });
    reload();
  };
  if (renaming) {
    return (
      <li class="floor-row">
        <form
          ref={f.formRef}
          class="inline-form"
          noValidate
          onSubmit={f.submit(
            (v) => api('PATCH', `${base}/${floor.id}`, v),
            () => {
              setRenaming(false);
              toast('Floor renamed');
              reload();
            },
          )}
        >
          <FormError error={f.formError} />
          <TextField
            label={`New name for ${floor.name}`}
            value={f.values.name}
            onInput={f.set('name')}
            error={f.errors.name}
            maxLength={40}
          />
          <div class="row">
            <Submit busy={f.busy}>Save</Submit>
            <button type="button" class="btn btn-ghost" onClick={() => setRenaming(false)}>
              Cancel
            </button>
          </div>
        </form>
      </li>
    );
  }
  return (
    <li class="floor-row">
      <span class="two-line">
        <b>{floor.name}</b>
        <small class="mut">{roomCount === 1 ? '1 room' : `${roomCount} rooms`}</small>
      </span>
      <span class="floor-actions">
        <button
          type="button"
          class="icon-btn"
          aria-label={`Move ${floor.name} up`}
          disabled={index === 0}
          onClick={() => move(-1)}
        >
          <Icon name="chevron" class="up" />
        </button>
        <button
          type="button"
          class="icon-btn"
          aria-label={`Move ${floor.name} down`}
          disabled={index === floors.length - 1}
          onClick={() => move(1)}
        >
          <Icon name="chevron" class="down" />
        </button>
        <button type="button" class="btn btn-small btn-ghost" onClick={() => setRenaming(true)}>
          Rename<span class="sr-only"> {floor.name}</span>
        </button>
      </span>
      {roomCount === 0 && (
        <div class="floor-remove">
          <ConfirmButton
            confirmText={`Remove ${floor.name}? It has no rooms.`}
            yes="Yes, remove"
            onConfirm={remove}
          >
            Remove<span class="sr-only"> {floor.name}</span>
          </ConfirmButton>
        </div>
      )}
    </li>
  );
}

function AddFloor({ pg, floors, reload }) {
  const f = useForm({ name: '' });
  const [busy, setBusy] = useState(false);
  const taken = new Set(floors.map((x) => x.name.toLowerCase()));
  const quick = FLOOR_SUGGESTIONS.filter((n) => !taken.has(n.toLowerCase()));
  const add = (v) => api('POST', `/properties/${pg.id}/floors`, v);
  const quickAdd = async (name) => {
    if (busy) return;
    setBusy(true);
    const r = await add({ name });
    setBusy(false);
    if (r.ok) toast(`${name} added`);
    else toast(r.error, { tone: 'bad' });
    reload();
  };
  return (
    <>
      {quick.length > 0 && floors.length < 4 && (
        <div class="quick" role="group" aria-label="Quick add a floor">
          {quick.map((n) => (
            <button key={n} type="button" class="chip" disabled={busy} onClick={() => quickAdd(n)}>
              + {n}
            </button>
          ))}
        </div>
      )}
      <form
        ref={f.formRef}
        class="inline-form"
        noValidate
        onSubmit={f.submit(add, (fl) => {
          f.setValues({ name: '' });
          toast(`${fl.name} added`);
          reload();
        })}
      >
        <FormError error={f.formError} />
        <TextField
          label="Add a floor"
          value={f.values.name}
          onInput={f.set('name')}
          error={f.errors.name}
          maxLength={40}
          placeholder="Terrace"
        />
        <Submit busy={f.busy} busyText="Adding…">
          Add floor
        </Submit>
      </form>
    </>
  );
}

/** "101" to "110" → ["101", …, "110"]; keeps leading zeros ("01" → "01", "02"…). */
export function roomRange(from, to) {
  const a = String(from).trim();
  const b = String(to).trim();
  if (!/^\d{1,6}$/.test(a) || !/^\d{1,6}$/.test(b)) return { error: 'Use numbers only, like 101 and 110' };
  const x = Number(a);
  const y = Number(b);
  if (y < x) return { error: 'The last room number must be the same or higher than the first' };
  if (y - x + 1 > MAX_PER_ADD) return { error: `Add up to ${MAX_PER_ADD} rooms at a time` };
  const width = a.startsWith('0') ? a.length : 0;
  return { nos: Array.from({ length: y - x + 1 }, (_, i) => String(x + i).padStart(width, '0')) };
}

/** Turns the form's text into what the server wants, or field errors to show. */
function readRoomFields(v, pgElec = null) {
  const errors = {};
  const rent = parseRupees(v.rent);
  if (rent === null) errors.rent_per_bed = 'Enter the rent for one bed, like 8000';
  else if (Number.isNaN(rent)) errors.rent_per_bed = 'Enter the rent like 8000 or 8000.50';
  let fixed = null;
  if (v.elec_mode === 'fixed') {
    fixed = parseRupees(v.elec_fixed);
    if (fixed === null) errors.elec_fixed_per_bed = 'Enter the fixed electricity amount per bed';
    else if (Number.isNaN(fixed)) errors.elec_fixed_per_bed = 'Enter the amount like 400 or 400.50';
  }
  // "Same as the PG": the PG's setting (the server keeps the room following the PG).
  const elec =
    v.elec_mode !== 'pg'
      ? { elec_mode: v.elec_mode, elec_fixed_per_bed: v.elec_mode === 'fixed' ? fixed : null }
      : pgElec
        ? pgElec.mode === 'meter'
          ? { elec_mode: 'meter', elec_fixed_per_bed: null }
          : pgElec.mode === 'charged'
            ? { elec_mode: 'fixed', elec_fixed_per_bed: pgElec.amount }
            : { elec_mode: 'none', elec_fixed_per_bed: null }
        : {};
  return {
    errors,
    body: {
      floor_id: v.floor_id,
      sharing: Number(v.sharing),
      ac: v.ac,
      balcony: v.balcony,
      attached_bath: v.attached_bath,
      rent_per_bed: rent,
      ...elec,
      amenities: v.amenities,
      notes: v.notes,
    },
  };
}

const invalid = (fields) => ({ ok: false, status: 400, error: null, fields, data: null });

/** The PG's electricity (Settings → Services), for "Same as the PG". */
function usePgElectricity(pg) {
  const d = useLoad(`/properties/${pg.id}/services`);
  return d.data?.services.find((x) => x.key === 'electricity') ?? null;
}

function RoomFields({ f, floors, many = false, pgElec = null }) {
  const v = f.values;
  const pick = (k) => (val) => f.setValues((o) => ({ ...o, [k]: val }));
  return (
    <>
      <SelectField label="Floor" value={v.floor_id} onChange={pick('floor_id')} error={f.errors.floor_id}>
        {floors.map((fl) => (
          <option key={fl.id} value={fl.id}>
            {fl.name}
          </option>
        ))}
      </SelectField>
      <SelectField
        label="Sharing"
        value={String(v.sharing)}
        onChange={pick('sharing')}
        error={f.errors.sharing}
        hint="How many beds in the room"
      >
        {Array.from({ length: 15 }, (_, i) => i + 1).map((n) => (
          <option key={n} value={String(n)}>
            {sharingOption(n)}
          </option>
        ))}
      </SelectField>
      <Segmented
        legend="Air conditioning"
        name="ac"
        value={v.ac}
        onChange={pick('ac')}
        error={f.errors.ac}
        options={[
          [true, 'AC'],
          [false, 'Non-AC'],
        ]}
      />
      <Segmented
        legend="Bathroom"
        name="bath"
        value={v.attached_bath}
        onChange={pick('attached_bath')}
        error={f.errors.attached_bath}
        options={[
          [true, 'Attached'],
          [false, 'Common'],
        ]}
      />
      <Segmented
        legend="Balcony"
        name="balcony"
        value={v.balcony}
        onChange={pick('balcony')}
        error={f.errors.balcony}
        options={[
          [true, 'Yes'],
          [false, 'No'],
        ]}
      />
      <AmenityPicker
        value={v.amenities}
        onChange={pick('amenities')}
        error={f.errors.amenities}
        hint={many ? 'Ticked here = in every room. Give one room more or less below.' : undefined}
      />
      <TextField
        label={many ? 'Notes for every room' : 'Notes'}
        value={v.notes}
        onInput={f.set('notes')}
        error={f.errors.notes}
        maxLength={200}
        optional
        placeholder="Anything else: corner room, big window…"
      />
      <RupeeField
        label="Rent per bed, per month"
        value={v.rent}
        onInput={f.set('rent', 'rent_per_bed')}
        error={f.errors.rent_per_bed}
        hint="The starting rent for new tenants. Changing it later never changes a current tenant’s rent."
      />
      <fieldset class="field choice">
        <legend>Electricity</legend>
        {pgElec && (
          <label class="choice-opt">
            <input
              type="radio"
              name="elec_mode"
              checked={v.elec_mode === 'pg'}
              onChange={() => pick('elec_mode')('pg')}
            />
            <span>
              <b>Same as the PG</b>
              <small class="mut">{describe(pgElec)}. Follows Settings → Services when it changes.</small>
            </span>
          </label>
        )}
        {Object.entries(ELEC).map(([mode, [label, info]]) => (
          <label class="choice-opt" key={mode}>
            <input
              type="radio"
              name="elec_mode"
              checked={v.elec_mode === mode}
              onChange={() => pick('elec_mode')(mode)}
            />
            <span>
              <b>{label}</b>
              <small class="mut">{info}</small>
            </span>
          </label>
        ))}
        {f.errors.elec_mode && <p class="err">{f.errors.elec_mode}</p>}
      </fieldset>
      {v.elec_mode === 'fixed' && (
        <RupeeField
          label="Electricity per bed, per month"
          value={v.elec_fixed}
          onInput={f.set('elec_fixed', 'elec_fixed_per_bed')}
          error={f.errors.elec_fixed_per_bed}
        />
      )}
    </>
  );
}

// ── Add rooms ────────────────────────────────────────────────────────────
export function RoomAdd() {
  const { pg, allowed } = useOwnerPg();
  if (!allowed) return <OwnerOnly title="Add rooms" />;
  if (!pg) return <NotFoundInline what="PG" back="/settings" />;
  return <RoomAddLoad key={pg.id} pg={pg} />;
}

function RoomAddLoad({ pg }) {
  const d = useLoad(roomsPath(pg.id), { fresh: true });
  if (d.loading && !d.data) return <Loading />;
  if (d.error) return <LoadError error={d.error} onRetry={d.reload} />;
  if (!d.data.floors.length) {
    return (
      <>
        <BackLink href="/settings/rooms" />
        <h1 class="page-title" tabIndex={-1}>
          Add rooms
        </h1>
        <p class="lead">Add a floor first.</p>
        <Link href="/settings/rooms" class="btn">
          Add floors
        </Link>
      </>
    );
  }
  return <RoomAddForm pg={pg} floors={d.data.floors} />;
}

function RoomAddForm({ pg, floors }) {
  const pgElec = usePgElectricity(pg);
  const f = useForm({
    many: false,
    room_no: '',
    from: '',
    to: '',
    floor_id: floors[0].id,
    sharing: '2',
    ac: false,
    balcony: false,
    attached_bath: true,
    rent: '',
    elec_mode: 'pg',
    elec_fixed: '',
    amenities: [],
    notes: '',
  });
  // Rooms in the row that differ from the shared details: { '105': { sharing: '1', … } }.
  const [own, setOwn] = useState({});
  const v = f.values;
  const range = v.many && v.from && v.to ? roomRange(v.from, v.to) : null;
  const send = async (vals) => {
    const { errors, body } = readRoomFields(vals, pgElec);
    let room_nos;
    if (vals.many) {
      const rr = roomRange(vals.from, vals.to);
      if (!vals.from.trim() || !vals.to.trim()) errors.room_nos = 'Enter the first and last room number';
      else if (rr.error) errors.room_nos = rr.error;
      else room_nos = rr.nos;
    } else if (!vals.room_no.trim()) errors.room_nos = 'Enter the room number';
    else room_nos = [vals.room_no];
    if (vals.many && room_nos) {
      const rooms = room_nos.map((room_no, i) => {
        const o = own[room_no];
        if (!o) return { room_no };
        const item = { room_no };
        if (o.sharing !== undefined) item.sharing = Number(o.sharing);
        for (const k of ['ac', 'balcony', 'attached_bath', 'amenities', 'notes'])
          if (o[k] !== undefined) item[k] = o[k];
        if (o.rent !== undefined) {
          const rent = parseRupees(o.rent);
          if (rent === null || Number.isNaN(rent))
            errors[`rooms.${i}.rent_per_bed`] = 'Enter the rent for one bed, like 8000';
          else item.rent_per_bed = rent;
        }
        return item;
      });
      if (Object.keys(errors).length) return invalid(errors);
      if (rooms.some((x) => Object.keys(x).length > 1))
        return api('POST', roomsPath(pg.id), { ...body, rooms });
    }
    if (Object.keys(errors).length) return invalid(errors);
    return api('POST', roomsPath(pg.id), { ...body, room_nos });
  };
  const beds = range?.nos ? range.nos.reduce((t, no) => t + Number(own[no]?.sharing ?? v.sharing), 0) : 0;
  return (
    <>
      <BackLink href="/settings/rooms" />
      <h1 class="page-title" tabIndex={-1}>
        Add rooms
      </h1>
      <p class="lead">
        Add several rooms in one go — say 101 to 110. Set what they share, then change any room that is
        different.
      </p>
      <form
        ref={f.formRef}
        class="form"
        noValidate
        onSubmit={f.submit(send, (d) => {
          const n = d.rooms.length;
          const beds = d.rooms.reduce((t, r) => t + r.beds.length, 0);
          toast(
            `${n === 1 ? `Room ${d.rooms[0].room_no}` : `${n} rooms`} added with ${beds === 1 ? '1 bed' : `${beds} beds`}`,
          );
          navigate('/settings/rooms');
        })}
      >
        <FormError error={f.formError} />
        <Segmented
          legend="How many rooms?"
          name="many"
          value={v.many}
          onChange={(many) => f.setValues((o) => ({ ...o, many }))}
          options={[
            [false, 'One room'],
            [true, 'Several in a row'],
          ]}
        />
        {v.many ? (
          <fieldset class="field">
            <legend>Room numbers</legend>
            <div class="range">
              <TextField
                label="From"
                value={v.from}
                onInput={f.set('from', 'room_nos')}
                inputMode="numeric"
                maxLength={6}
                placeholder="101"
                error={f.errors.room_nos}
              />
              <TextField
                label="To"
                value={v.to}
                onInput={f.set('to', 'room_nos')}
                inputMode="numeric"
                maxLength={6}
                placeholder="110"
              />
            </div>
            {f.errors.room_nos ? null : range?.nos ? (
              <p class="hint preview" aria-live="polite">
                {range.nos.length} rooms:{' '}
                {range.nos.length > 6
                  ? `${range.nos.slice(0, 3).join(', ')} … ${range.nos.slice(-2).join(', ')}`
                  : range.nos.join(', ')}{' '}
                — {beds} beds
              </p>
            ) : range?.error ? (
              <p class="hint">{range.error}</p>
            ) : null}
          </fieldset>
        ) : (
          <TextField
            label="Room number"
            value={v.room_no}
            onInput={f.set('room_no', 'room_nos')}
            error={f.errors.room_nos}
            maxLength={10}
            placeholder="101"
            autoCapitalize="characters"
            hint="Letters and numbers, like 101 or G-2"
          />
        )}
        {range?.nos && <h2 class="sub">Same for all rooms</h2>}
        <RoomFields f={f} floors={floors} many={Boolean(range?.nos)} pgElec={pgElec} />
        {range?.nos && <RoomByRoom nos={range.nos} common={v} own={own} setOwn={setOwn} errors={f.errors} />}
        <Submit busy={f.busy} busyText="Adding…">
          {range?.nos ? `Add ${range.nos.length} rooms` : 'Add room'}
        </Submit>
      </form>
    </>
  );
}

// ── Edit a room ──────────────────────────────────────────────────────────
export function RoomEdit({ id }) {
  const { pg, allowed } = useOwnerPg();
  if (!allowed) return <OwnerOnly title="Room" />;
  if (!pg) return <NotFoundInline what="PG" back="/settings" />;
  return <RoomEditLoad key={`${pg.id}:${id}`} pg={pg} id={id} />;
}

function RoomEditLoad({ pg, id }) {
  const d = useLoad(roomsPath(pg.id), { fresh: true });
  if (d.loading && !d.data) return <Loading />;
  if (d.error) return <LoadError error={d.error} onRetry={d.reload} />;
  const room = d.data.rooms.find((r) => r.id === id);
  if (!room) return <NotFoundInline what="Room" back="/settings/rooms" />;
  return (
    <RoomEditForm
      key={`${room.id}:${room.version}`}
      pg={pg}
      room={room}
      floors={d.data.floors}
      reload={d.reload}
    />
  );
}

function RoomEditForm({ pg, room, floors, reload }) {
  const [stale, setStale] = useState(false);
  const pgElec = usePgElectricity(pg);
  const f = useForm({
    room_no: room.room_no,
    floor_id: room.floor_id,
    sharing: String(room.sharing),
    ac: room.ac,
    balcony: room.balcony,
    attached_bath: room.attached_bath,
    rent: rupeesInput(room.rent_per_bed),
    elec_mode: room.elec_own ? room.elec_mode : 'pg',
    elec_fixed: rupeesInput(room.elec_fixed_per_bed),
    amenities: room.amenities || [],
    notes: room.notes || '',
  });
  const path = `${roomsPath(pg.id)}/${room.id}`;
  const send = async (vals) => {
    const { errors, body } = readRoomFields(vals, pgElec);
    if (!vals.room_no.trim()) errors.room_no = 'Enter the room number';
    if (Object.keys(errors).length) return invalid(errors);
    const r = await api('PATCH', path, { ...body, room_no: vals.room_no, version: room.version });
    setStale(r.data?.code === 'STALE');
    return r;
  };
  const remove = async () => {
    const r = await api('DELETE', path);
    if (r.ok) {
      toast(`Room ${room.room_no} removed`);
      navigate('/settings/rooms');
    } else toast(r.error, { tone: 'bad' });
  };
  const newSharing = Number(f.values.sharing);
  return (
    <>
      <BackLink href="/settings/rooms" />
      <h1 class="page-title" tabIndex={-1}>
        Room {room.room_no}
      </h1>
      <p class="lead">
        {roomType(room)}
        {room.amenities?.length ? ` · ${amenityText(room.amenities)}` : ''}
      </p>
      {room.notes && <p class="mut">{room.notes}</p>}
      <h2>Beds</h2>
      <ul class="bed-chips" aria-label={`Beds in room ${room.room_no}`}>
        {room.beds.map((b) => (
          <li key={b.id} class="tag">
            {b.label}
          </li>
        ))}
      </ul>

      <h2>Details</h2>
      <form
        ref={f.formRef}
        class="form"
        noValidate
        onSubmit={f.submit(send, (r) => {
          toast(`Room ${r.room_no} saved`);
          navigate('/settings/rooms');
        })}
      >
        <FormError error={f.formError} />
        {stale && (
          <button type="button" class="btn btn-outline" onClick={reload}>
            Reload the latest
          </button>
        )}
        <TextField
          label="Room number"
          value={f.values.room_no}
          onInput={f.set('room_no')}
          error={f.errors.room_no}
          maxLength={10}
          autoCapitalize="characters"
        />
        <RoomFields f={f} floors={floors} pgElec={pgElec} />
        {newSharing !== room.sharing && (
          <p class="hint" aria-live="polite">
            {newSharing > room.sharing
              ? `Adds ${newSharing - room.sharing === 1 ? 'a bed' : `${newSharing - room.sharing} beds`}.`
              : `Removes the highest-numbered empty bed${room.sharing - newSharing > 1 ? 's' : ''}.`}
          </p>
        )}
        <Submit busy={f.busy}>Save changes</Submit>
      </form>

      <h2>Remove room</h2>
      <p class="mut">
        A room nobody has stayed in is removed. A room with history is kept in your records and hidden.
      </p>
      <ConfirmButton
        confirmText={`Remove room ${room.room_no} and its ${room.beds.length} beds?`}
        yes="Yes, remove"
        onConfirm={remove}
      >
        Remove room {room.room_no}
      </ConfirmButton>
    </>
  );
}

// ── Room by room (when adding several in a row) ──────────────────────────
const ROW_KEYS = ['sharing', 'ac', 'attached_bath', 'balcony', 'rent', 'amenities', 'notes'];

/** The room's own value where it has one, else the shared one. */
const effective = (common, o = {}) =>
  Object.fromEntries(ROW_KEYS.map((k) => [k, o[k] !== undefined ? o[k] : common[k]]));

function RoomByRoom({ nos, common, own, setOwn, errors }) {
  const [open, setOpen] = useState(null);
  const differ = nos.filter((no) => own[no]).length;
  return (
    <section class="room-by-room" aria-labelledby="rbr">
      <h2 class="sub" id="rbr">
        Room by room
      </h2>
      <p class="hint">
        {differ
          ? `${differ === 1 ? '1 room is' : `${differ} rooms are`} different from the rest.`
          : 'All rooms are the same. Tap Change on a room to give it its own sharing, rent or amenities.'}
      </p>
      <ul class="rbr-list">
        {nos.map((no, i) => {
          const e = effective(common, own[no]);
          const rowErrors = Object.entries(errors).filter(([k]) => k.startsWith(`rooms.${i}.`));
          const isOpen = open === no || rowErrors.length > 0;
          const rent = parseRupees(e.rent);
          return (
            <li key={no} class={`rbr${own[no] ? ' own' : ''}${rowErrors.length ? ' has-error' : ''}`}>
              <div class="rbr-head">
                <span class="room-no">{no}</span>
                <span class="two-line">
                  <b>
                    {roomType({
                      sharing: Number(e.sharing),
                      ac: e.ac,
                      attached_bath: e.attached_bath,
                      balcony: e.balcony,
                    })}
                  </b>
                  <small class="mut">
                    {rent !== null && !Number.isNaN(rent) ? `${formatRupees(rent)} a bed` : 'Rent not set'}
                    {e.amenities.length ? ` · ${amenityText(e.amenities)}` : ''}
                    {own[no] ? ' · own settings' : ''}
                  </small>
                </span>
                <button
                  type="button"
                  class="btn btn-small btn-ghost"
                  aria-expanded={isOpen ? 'true' : 'false'}
                  onClick={() => setOpen(isOpen ? null : no)}
                >
                  {isOpen ? 'Done' : 'Change'}
                  <span class="sr-only"> room {no}</span>
                </button>
              </div>
              {rowErrors.map(([k, m]) => (
                <p key={k} class="err">
                  Room {no}: {m}
                </p>
              ))}
              {isOpen && (
                <RoomOwnFields
                  no={no}
                  e={e}
                  change={(k, val) => setOwn((o) => ({ ...o, [no]: { ...o[no], [k]: val } }))}
                  reset={
                    own[no]
                      ? () =>
                          setOwn((o) => {
                            const next = { ...o };
                            delete next[no];
                            return next;
                          })
                      : null
                  }
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function RoomOwnFields({ no, e, change, reset }) {
  return (
    <div class="rbr-body">
      <SelectField
        label={`Sharing in room ${no}`}
        value={String(e.sharing)}
        onChange={(x) => change('sharing', x)}
      >
        {Array.from({ length: 15 }, (_, i) => i + 1).map((n) => (
          <option key={n} value={String(n)}>
            {sharingOption(n)}
          </option>
        ))}
      </SelectField>
      <Segmented
        legend="Air conditioning"
        name={`ac-${no}`}
        value={e.ac}
        onChange={(x) => change('ac', x)}
        options={[
          [true, 'AC'],
          [false, 'Non-AC'],
        ]}
      />
      <Segmented
        legend="Bathroom"
        name={`bath-${no}`}
        value={e.attached_bath}
        onChange={(x) => change('attached_bath', x)}
        options={[
          [true, 'Attached'],
          [false, 'Common'],
        ]}
      />
      <Segmented
        legend="Balcony"
        name={`balcony-${no}`}
        value={e.balcony}
        onChange={(x) => change('balcony', x)}
        options={[
          [true, 'Yes'],
          [false, 'No'],
        ]}
      />
      <AmenityPicker legend={`In room ${no}`} value={e.amenities} onChange={(x) => change('amenities', x)} />
      <TextField
        label={`Notes for room ${no}`}
        value={e.notes}
        onInput={(ev) => change('notes', ev.currentTarget.value)}
        maxLength={200}
        optional
      />
      <RupeeField
        label={`Rent per bed in room ${no}`}
        value={e.rent}
        onInput={(ev) => change('rent', ev.currentTarget.value)}
      />
      {reset && (
        <button type="button" class="link-btn" onClick={reset}>
          Make room {no} the same as the others
        </button>
      )}
    </div>
  );
}
