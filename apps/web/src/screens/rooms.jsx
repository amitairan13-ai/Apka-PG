// Rooms & beds setup (owner only): floors, rooms, sharing, rent, electricity.
// The PG is the one picked in the header.
import { useState } from 'preact/hooks';
import { api } from '../api.js';
import { ConfirmButton, Field, FormError, Submit, TextField, useForm } from '../forms.jsx';
import { Icon } from '../icons.jsx';
import { formatRupees, parseRupees, rupeesInput } from '../money.js';
import { Link, navigate } from '../router.jsx';
import { ELEC, roomsPath, roomType, sharingOption } from '../rooms.js';
import { can, currentProperty, useSession } from '../session.js';
import { toast } from '../toast.jsx';
import { useLoad } from '../useLoad.js';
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

// ── Pieces of the room form ──────────────────────────────────────────────
function Segmented({ legend, name, value, options, onChange, error }) {
  return (
    <fieldset class={`field seg${error ? ' has-error' : ''}`}>
      <legend>{legend}</legend>
      <div class="seg-row">
        {options.map(([v, label]) => (
          <label key={String(v)} class="seg-opt">
            <input type="radio" name={name} checked={value === v} onChange={() => onChange(v)} />
            <span>{label}</span>
          </label>
        ))}
      </div>
      {error && <p class="err">{error}</p>}
    </fieldset>
  );
}

function SelectField({ label, value, onChange, error, children, hint }) {
  return (
    <Field label={label} error={error} hint={hint}>
      {(a) => (
        <select class="input" value={value} onChange={(e) => onChange(e.currentTarget.value)} {...a}>
          {children}
        </select>
      )}
    </Field>
  );
}

function RupeeField({ label, value, onInput, error, hint }) {
  return (
    <Field label={label} error={error} hint={hint}>
      {(a) => (
        <div class="prefixed">
          <span class="prefix" aria-hidden="true">
            ₹
          </span>
          <input class="input" inputMode="decimal" value={value} onInput={onInput} maxLength={14} {...a} />
        </div>
      )}
    </Field>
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
function readRoomFields(v) {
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
  return {
    errors,
    body: {
      floor_id: v.floor_id,
      sharing: Number(v.sharing),
      ac: v.ac,
      balcony: v.balcony,
      attached_bath: v.attached_bath,
      rent_per_bed: rent,
      elec_mode: v.elec_mode,
      elec_fixed_per_bed: v.elec_mode === 'fixed' ? fixed : null,
    },
  };
}

const invalid = (fields) => ({ ok: false, status: 400, error: null, fields, data: null });

function RoomFields({ f, floors }) {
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
      <RupeeField
        label="Rent per bed, per month"
        value={v.rent}
        onInput={f.set('rent', 'rent_per_bed')}
        error={f.errors.rent_per_bed}
        hint="The starting rent for new tenants. Changing it later never changes a current tenant’s rent."
      />
      <fieldset class="field choice">
        <legend>Electricity</legend>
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
  const d = useLoad(roomsPath(pg.id));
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
    elec_mode: 'meter',
    elec_fixed: '',
  });
  const v = f.values;
  const range = v.many && v.from && v.to ? roomRange(v.from, v.to) : null;
  const send = async (vals) => {
    const { errors, body } = readRoomFields(vals);
    let room_nos;
    if (vals.many) {
      const rr = roomRange(vals.from, vals.to);
      if (!vals.from.trim() || !vals.to.trim()) errors.room_nos = 'Enter the first and last room number';
      else if (rr.error) errors.room_nos = rr.error;
      else room_nos = rr.nos;
    } else if (!vals.room_no.trim()) errors.room_nos = 'Enter the room number';
    else room_nos = [vals.room_no];
    if (Object.keys(errors).length) return invalid(errors);
    return api('POST', roomsPath(pg.id), { ...body, room_nos });
  };
  return (
    <>
      <BackLink href="/settings/rooms" />
      <h1 class="page-title" tabIndex={-1}>
        Add rooms
      </h1>
      <p class="lead">Rooms of the same type can be added in one go — say 101 to 110.</p>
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
                — {range.nos.length * Number(v.sharing)} beds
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
        <RoomFields f={f} floors={floors} />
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
  const d = useLoad(roomsPath(pg.id));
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
  const f = useForm({
    room_no: room.room_no,
    floor_id: room.floor_id,
    sharing: String(room.sharing),
    ac: room.ac,
    balcony: room.balcony,
    attached_bath: room.attached_bath,
    rent: rupeesInput(room.rent_per_bed),
    elec_mode: room.elec_mode,
    elec_fixed: rupeesInput(room.elec_fixed_per_bed),
  });
  const path = `${roomsPath(pg.id)}/${room.id}`;
  const send = async (vals) => {
    const { errors, body } = readRoomFields(vals);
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
      <p class="lead">{roomType(room)}</p>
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
        <RoomFields f={f} floors={floors} />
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
