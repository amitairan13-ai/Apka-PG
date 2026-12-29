// Bed map: every bed as a tile, floor by floor, coloured by who is in it.
// Until tenants arrive (milestone 3) every bed is vacant; the colours and the dues marker are ready.
import { useState } from 'preact/hooks';
import { Link } from '../router.jsx';
import { formatRupees } from '../money.js';
import { AmenityPicker } from '../forms.jsx';
import { AMENITIES, amenityText, ELEC, roomsPath, roomType, sharingName } from '../rooms.js';
import { can, currentProperty, useSession } from '../session.js';
import { useLoad } from '../useLoad.js';
import { LoadError, Loading } from './settings.jsx';

const STATUS = {
  vacant: ['Vacant', ''],
  occupied: ['Occupied', 'occ'],
  notice: ['On notice', 'notice'],
  booked: ['Booked', 'res'],
};

const NO_FILTER = { ac: 'all', balcony: 'all', bath: 'all', sharing: 'all', vacant: false, has: [] };

export function occupancy(t) {
  return t.beds ? Math.round((t.occupied / t.beds) * 100) : 0;
}

function matches(room, f) {
  if (f.ac !== 'all' && room.ac !== (f.ac === 'yes')) return false;
  if (f.balcony !== 'all' && room.balcony !== (f.balcony === 'yes')) return false;
  if (f.bath !== 'all' && room.attached_bath !== (f.bath === 'attached')) return false;
  if (f.sharing !== 'all' && room.sharing !== Number(f.sharing)) return false;
  if (f.vacant && !room.beds.some((b) => b.status === 'vacant')) return false;
  if (f.has.some((k) => !(room.amenities || []).includes(k))) return false;
  return true;
}

export function BedMap() {
  const s = useSession();
  const pg = currentProperty(s);
  if (!pg) return null;
  return <BedMapInner key={pg.id} pg={pg} owner={can(s, 'rooms.manage')} canAdd={can(s, 'tenant.manage')} />;
}

function BedMapInner({ pg, owner, canAdd }) {
  const d = useLoad(roomsPath(pg.id));
  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        Bed map
      </h1>
      <p class="lead" translate="no">
        {pg.name}
      </p>
      {d.loading && !d.data ? (
        <Loading />
      ) : d.error ? (
        <LoadError error={d.error} onRetry={d.reload} />
      ) : d.data.totals.beds === 0 ? (
        <div class="empty-big">
          <p>
            No rooms yet.{' '}
            {owner
              ? 'Add your floors and rooms — beds are made for you.'
              : 'The owner hasn’t added rooms to this PG yet.'}
          </p>
          {owner && (
            <Link href="/settings/rooms" class="btn">
              Set up rooms
            </Link>
          )}
        </div>
      ) : (
        <MapBody data={d.data} owner={owner} canAdd={canAdd} />
      )}
    </>
  );
}

export function Kpis({ totals }) {
  return (
    <dl class="kpis">
      <div class="kpi">
        <dt>Beds</dt>
        <dd>{totals.beds}</dd>
      </div>
      <div class="kpi">
        <dt>Vacant{totals.booked ? ` · ${totals.booked} booked` : ''}</dt>
        <dd>{totals.vacant}</dd>
      </div>
      <div class="kpi">
        <dt>Occupied</dt>
        <dd>{totals.occupied}</dd>
      </div>
      <div class="kpi">
        <dt>Occupancy</dt>
        <dd>{occupancy(totals)}%</dd>
      </div>
    </dl>
  );
}

function MapBody({ data, owner, canAdd }) {
  const [f, setF] = useState(NO_FILTER);
  const [picked, setPicked] = useState(null);
  const set = (k) => (e) => {
    const v = e.currentTarget.type === 'checkbox' ? e.currentTarget.checked : e.currentTarget.value;
    setF((o) => ({ ...o, [k]: v }));
  };
  const shares = [...new Set(data.rooms.map((r) => r.sharing))].sort((a, b) => a - b);
  // Only amenities some room has are worth filtering by.
  const present = Object.fromEntries(
    Object.entries(AMENITIES).filter(([k]) => data.rooms.some((r) => (r.amenities || []).includes(k))),
  );
  const shown = data.rooms.filter((r) => matches(r, f));
  const filtered = JSON.stringify(f) !== JSON.stringify(NO_FILTER);

  return (
    <>
      <Kpis totals={data.totals} />

      <form class="filters" aria-label="Filter rooms" onSubmit={(e) => e.preventDefault()}>
        <div class="flt">
          <label for="flt-ac">AC</label>
          <select id="flt-ac" class="input" value={f.ac} onChange={set('ac')}>
            <option value="all">All</option>
            <option value="yes">AC</option>
            <option value="no">Non-AC</option>
          </select>
        </div>
        <div class="flt">
          <label for="flt-sharing">Sharing</label>
          <select id="flt-sharing" class="input" value={f.sharing} onChange={set('sharing')}>
            <option value="all">All</option>
            {shares.map((n) => (
              <option key={n} value={String(n)}>
                {sharingName(n)}
              </option>
            ))}
          </select>
        </div>
        <div class="flt">
          <label for="flt-bath">Bathroom</label>
          <select id="flt-bath" class="input" value={f.bath} onChange={set('bath')}>
            <option value="all">All</option>
            <option value="attached">Attached</option>
            <option value="common">Common</option>
          </select>
        </div>
        <div class="flt">
          <label for="flt-balcony">Balcony</label>
          <select id="flt-balcony" class="input" value={f.balcony} onChange={set('balcony')}>
            <option value="all">All</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </div>
        <label class="check">
          <input type="checkbox" checked={f.vacant} onChange={set('vacant')} />
          <span>Vacant beds only</span>
        </label>
        {Object.keys(present).length > 0 && (
          <div class="flt-wide">
            <AmenityPicker
              legend="Must have"
              names={present}
              value={f.has}
              onChange={(has) => setF((o) => ({ ...o, has }))}
            />
          </div>
        )}
      </form>
      <p class="mut small" role="status">
        {filtered ? `Showing ${shown.length} of ${data.rooms.length} rooms. ` : ''}
        {filtered && (
          <button type="button" class="link-btn" onClick={() => setF(NO_FILTER)}>
            Clear filters
          </button>
        )}
      </p>

      <ul class="legend" aria-label="Colours">
        {Object.entries(STATUS).map(([k, [label, cls]]) => (
          <li key={k}>
            <i class={`sw ${cls}`} aria-hidden="true" />
            {label}
          </li>
        ))}
        <li>
          <i class="sw due" aria-hidden="true" />
          Overdue
        </li>
      </ul>

      {data.floors.map((fl) => {
        const rooms = shown.filter((r) => r.floor_id === fl.id);
        const all = data.rooms.filter((r) => r.floor_id === fl.id).flatMap((r) => r.beds);
        if (!rooms.length && filtered) return null;
        return (
          <section class="floor" key={fl.id} aria-labelledby={`fl-${fl.id}`}>
            <h2 id={`fl-${fl.id}`}>
              {fl.name}{' '}
              <small>
                {all.length} beds · {all.filter((b) => b.status === 'vacant').length} vacant
              </small>
            </h2>
            {rooms.length === 0 ? (
              <p class="mut">No rooms on this floor yet.</p>
            ) : (
              <div class="rooms">
                {rooms.map((r) => (
                  <RoomCard
                    key={r.id}
                    room={r}
                    vacantOnly={f.vacant}
                    picked={picked}
                    onPick={setPicked}
                    owner={owner}
                    canAdd={canAdd}
                  />
                ))}
              </div>
            )}
          </section>
        );
      })}
      {filtered && shown.length === 0 && <p class="empty">No rooms match these filters.</p>}

      <VacantByType rooms={data.rooms} />
    </>
  );
}

function RoomCard({ room, vacantOnly, picked, onPick, owner, canAdd }) {
  const bed = room.beds.find((b) => b.id === picked);
  return (
    <div class="room">
      <div class="rh">
        <b>{room.room_no}</b>
        <span class="rent">{formatRupees(room.rent_per_bed)}/bed</span>
      </div>
      <p class="room-tags">{roomType(room)}</p>
      {room.amenities?.length > 0 && <p class="room-tags mut">{amenityText(room.amenities)}</p>}
      <div class="beds">
        {room.beds.map((b) => {
          const [label, cls] = STATUS[b.status] || STATUS.vacant;
          const off = vacantOnly && b.status !== 'vacant';
          return (
            <button
              key={b.id}
              type="button"
              class={`bed ${cls}${b.dues ? ' due' : ''}${off ? ' off' : ''}`}
              aria-pressed={picked === b.id ? 'true' : 'false'}
              aria-label={`Bed ${b.label}, ${label}${b.tenant ? `, ${b.tenant.name}` : ''}${b.dues ? ', overdue dues' : ''}`}
              onClick={() => onPick(picked === b.id ? null : b.id)}
            >
              <b>Bed {b.bed_no}</b>
              <em>{b.tenant ? b.tenant.name.split(' ')[0] : label}</em>
            </button>
          );
        })}
      </div>
      {bed && (
        <div class="bed-info" role="status">
          <p>
            <b>Bed {bed.label}</b> — {STATUS[bed.status]?.[0] || 'Vacant'}
          </p>
          <p class="mut small">
            {roomType(room)}. Rent {formatRupees(room.rent_per_bed)} a month. Electricity:{' '}
            {ELEC[room.elec_mode][0].toLowerCase()}
            {room.elec_mode === 'fixed' ? ` (${formatRupees(room.elec_fixed_per_bed)} a bed)` : ''}.
            {room.amenities?.length ? ` Has: ${amenityText(room.amenities)}.` : ''}
            {room.notes ? ` ${room.notes}` : ''}
          </p>
          {bed.tenant ? (
            <p>
              <Link href={`/tenants/${bed.tenant.id}`} class="link-btn">
                {bed.tenant.name}
              </Link>
            </p>
          ) : (
            canAdd && (
              <p>
                <Link href={`/tenants/new?bed=${bed.id}`} class="btn btn-small">
                  Add tenant to {bed.label}
                </Link>
              </p>
            )
          )}
          {owner && (
            <Link href={`/settings/rooms/${room.id}`} class="link-btn">
              Edit room {room.room_no}
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

function VacantByType({ rooms }) {
  const groups = new Map();
  for (const r of rooms) {
    const vacant = r.beds.filter((b) => b.status === 'vacant').length;
    if (!vacant) continue;
    const key = `${r.sharing}|${r.ac}|${r.attached_bath}|${r.balcony}`;
    const g = groups.get(key) || { type: roomType(r), sharing: r.sharing, rooms: [], vacant: 0, rents: [] };
    g.rooms.push(r.room_no);
    g.vacant += vacant;
    g.rents.push(r.rent_per_bed);
    groups.set(key, g);
  }
  const list = [...groups.values()].sort((a, b) => a.sharing - b.sharing || a.type.localeCompare(b.type));
  if (!list.length) return null;
  const rent = (g) => {
    const lo = Math.min(...g.rents);
    const hi = Math.max(...g.rents);
    return lo === hi ? formatRupees(lo) : `${formatRupees(lo)}–${formatRupees(hi)}`;
  };
  return (
    <section aria-labelledby="vac">
      <h2 id="vac">Vacant beds by room type</h2>
      <div class="table-wrap">
        <table class="tbl">
          <thead>
            <tr>
              <th scope="col">Room type</th>
              <th scope="col">Rooms</th>
              <th scope="col" class="num">
                Rent per bed
              </th>
              <th scope="col" class="num">
                Vacant
              </th>
            </tr>
          </thead>
          <tbody>
            {list.map((g) => (
              <tr key={g.type}>
                <td>{g.type}</td>
                <td>{g.rooms.join(', ')}</td>
                <td class="num">{rent(g)}</td>
                <td class="num">{g.vacant}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
