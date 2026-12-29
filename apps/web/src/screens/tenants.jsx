// Tenants: list, add (4 short steps, draft kept on this phone), profile, edit, bed shift, cancel.
// The PG is the one picked in the header.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { TenantAppCard } from './tenantApp.jsx';
import { api } from '../api.js';
import {
  FormError,
  PhoneField,
  RupeeField,
  Segmented,
  SelectField,
  Submit,
  TextField,
  useForm,
} from '../forms.jsx';
import { Icon } from '../icons.jsx';
import { formatRupees, parseRupees, rupeesInput } from '../money.js';
import { preparePhoto, uploadPhoto } from '../photo.js';
import { Link, navigate } from '../router.jsx';
import { roomsPath, roomType } from '../rooms.js';
import { can, currentProperty, useSession } from '../session.js';
import {
  agreementEnd,
  digits10,
  formatDate,
  ID_TYPES,
  KYC,
  POLICE,
  STATE,
  tenantsPath,
  todayIndia,
} from '../tenants.js';
import { toast } from '../toast.jsx';
import { useLoad } from '../useLoad.js';
import { formatMobile } from './account.jsx';
import { phoneDigits } from '../phone.js';
import { ChangeRent, monthName } from './billing.jsx';
import { DepositOnCancel, TenantAccount } from './money.jsx';
import { NoticeActions } from './moveout.jsx';
import {
  monthLabel,
  monthOptions,
  MoveInServices,
  moveInBody,
  servicesPath,
  TenantServices,
} from './services.jsx';
import { BackLink, LoadError, Loading, NotFoundInline } from './settings.jsx';

function useTenantPg() {
  const s = useSession();
  return {
    s,
    pg: currentProperty(s),
    canRent: can(s, 'tenant.rent'),
    canImport: can(s, 'tenant.import'),
  };
}

function StateTag({ state }) {
  const [label, cls] = STATE[state] || [state, ''];
  return <span class={`tag ${cls}`}>{label}</span>;
}

// ── List ─────────────────────────────────────────────────────────────────
const TABS = [
  ['staying', 'Staying'],
  ['booked', 'Booked'],
  ['left', 'Left'],
  ['all', 'All'],
];

export function TenantsList() {
  const { pg, canImport, canRent } = useTenantPg();
  const [tab, setTab] = useState('staying');
  const [q, setQ] = useState('');
  const d = useLoad(pg ? `${tenantsPath(pg.id)}?tab=${tab}` : null);
  // "Charged — tenant chooses" services: pick many tenants, turn it on or off from a month (5.2a).
  const svc = useLoad(pg && canRent ? servicesPath(pg.id) : null);
  const optin = (svc.data?.services || []).filter((x) => x.mode === 'optin');
  const [selecting, setSelecting] = useState(
    () => new URLSearchParams(window.location.search).get('select') === '1',
  );
  const [picked, setPicked] = useState(() => new Set());
  if (!pg) return null;
  const canSelect = canRent && optin.length > 0 && tab !== 'left';
  const selectMode = selecting && canSelect;
  const toggle = (id) =>
    setPicked((old) => {
      const n = new Set(old);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const needle = q.trim().toLowerCase().replace(/\s+/g, '');
  const list = (d.data || []).filter(
    (t) =>
      !needle ||
      t.name.toLowerCase().replace(/\s+/g, '').includes(needle) ||
      t.mobile.includes(needle) ||
      (t.bed_label || '').toLowerCase().includes(needle),
  );
  return (
    <>
      <div class="title-row">
        <h1 class="page-title" tabIndex={-1}>
          Tenants
        </h1>
        <div class="row">
          {canSelect && (
            <button
              type="button"
              class="btn btn-outline btn-small"
              aria-pressed={selectMode ? 'true' : 'false'}
              onClick={() => {
                setSelecting(!selectMode);
                setPicked(new Set());
              }}
            >
              {selectMode ? 'Done' : 'Select'}
            </button>
          )}
          <Link href="/tenants/new" class="btn btn-small">
            Add tenant
          </Link>
        </div>
      </div>
      <p class="lead" translate="no">
        {pg.name}
      </p>
      <div class="tabs" role="group" aria-label="Show">
        {TABS.map(([k, label]) => (
          <button
            key={k}
            type="button"
            class="tab"
            aria-pressed={tab === k ? 'true' : 'false'}
            onClick={() => setTab(k)}
          >
            {label}
          </button>
        ))}
      </div>
      <div class="search">
        <TextField
          label="Search"
          type="search"
          value={q}
          onInput={(e) => setQ(e.currentTarget.value)}
          placeholder="Name, mobile or room"
          autoComplete="off"
        />
      </div>
      {d.loading && !d.data ? (
        <Loading />
      ) : d.error ? (
        <LoadError error={d.error} onRetry={d.reload} />
      ) : list.length === 0 ? (
        <p class="empty">
          {q
            ? 'Nobody matches this search.'
            : tab === 'booked'
              ? 'No bookings. Add a tenant with a future move-in date to book a bed.'
              : tab === 'left'
                ? 'Nobody has left yet.'
                : 'No tenants yet. Add your first tenant, or import them from Excel.'}
        </p>
      ) : (
        <>
          <p class="mut small" role="status">
            {list.length === 1 ? '1 tenant' : `${list.length} tenants`}
            {selectMode && ` · ${picked.size} selected`}
          </p>
          {selectMode && (
            <BulkServices
              pg={pg}
              services={optin}
              firstMonth={svc.data.first_open_month}
              picked={picked}
              onAll={() => setPicked(new Set(list.map((t) => t.id)))}
              onNone={() => setPicked(new Set())}
              onDone={() => {
                setPicked(new Set());
                svc.reload();
              }}
            />
          )}
          <ul class="menu-list">
            {list.map((t) =>
              selectMode ? (
                <li key={t.id} class="plain-row">
                  <label class="check pick-row">
                    <input type="checkbox" checked={picked.has(t.id)} onChange={() => toggle(t.id)} />
                    <span class="room-no">{t.bed_label || '—'}</span>
                    <span>{t.name}</span>
                  </label>
                </li>
              ) : (
                <li key={t.id}>
                  <Link href={`/tenants/${t.id}`}>
                    <span class="room-no">{t.bed_label || '—'}</span>
                    <span class="two-line">
                      <b>
                        {t.name} {t.state !== 'staying' && <StateTag state={t.state} />}
                      </b>
                      <small class="mut">
                        {formatRupees(t.rent)} · {t.state === 'booked' ? 'moves in' : 'moved in'}{' '}
                        {formatDate(t.move_in)}
                        {t.dues > 0 && (
                          <span class={t.overdue > 0 ? 'due-text' : ''}>
                            {' '}
                            · owes {formatRupees(t.dues)}
                            {t.overdue > 0 ? ' (overdue)' : ''}
                          </span>
                        )}
                      </small>
                    </span>
                    <Icon name="chevron" size={18} class="chev" />
                  </Link>
                </li>
              ),
            )}
          </ul>
        </>
      )}
      {canImport && (
        <p class="mut">
          Moving from a register or Excel? <Link href="/tenants/import">Import your tenants</Link>
        </p>
      )}
    </>
  );
}

/** Turn a "tenant chooses" service on or off for the selected tenants, from a month (5.2a). */
function BulkServices({ pg, services, firstMonth, picked, onAll, onNone, onDone }) {
  const [serviceId, setServiceId] = useState(services[0].id);
  const [from, setFrom] = useState(firstMonth);
  const [busy, setBusy] = useState(false);
  const service = services.find((x) => x.id === serviceId) || services[0];
  const run = async (take) => {
    if (!picked.size) return toast('Tick the tenants first', { tone: 'bad' });
    setBusy(true);
    try {
      const r = await api('POST', `${servicesPath(pg.id)}/${service.id}/choices`, {
        tenant_ids: [...picked],
        take,
        from_month: from,
      });
      if (!r.ok) return toast(r.error, { tone: 'bad', ms: 8000 });
      toast(r.data.message);
      onDone();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="card bulk" role="group" aria-label="Change several tenants">
      <SelectField label="Service" value={service.id} onChange={setServiceId}>
        {services.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
          </option>
        ))}
      </SelectField>
      <SelectField label="From" value={from} onChange={setFrom} hint="Bills already made stay as they are.">
        {monthOptions(firstMonth).map(([m, label]) => (
          <option key={m} value={m}>
            {label}
          </option>
        ))}
      </SelectField>
      <div class="row">
        <button type="button" class="btn btn-small" disabled={busy} onClick={() => run(true)}>
          Turn {service.name} on
        </button>
        <button type="button" class="btn btn-outline btn-small" disabled={busy} onClick={() => run(false)}>
          Turn {service.name} off
        </button>
      </div>
      <div class="row">
        <button type="button" class="link-btn" onClick={onAll}>
          Select all shown
        </button>
        <button type="button" class="link-btn" onClick={onNone}>
          Clear
        </button>
      </div>
      <p class="hint">
        For {picked.size === 1 ? '1 tenant' : `${picked.size} tenants`} from {monthLabel(from)}.
      </p>
    </div>
  );
}

// ── The tenant form (used by "add" in steps and by "edit" on one page) ───
const STEPS = ['Person', 'Bed & dates', 'Rent & agreement', 'ID'];
const STEP_OF = {
  name: 0,
  mobile: 0,
  occupation: 0,
  org: 0,
  permanent_address: 0,
  guardian_name: 0,
  guardian_mobile: 0,
  emergency_name: 0,
  emergency_mobile: 0,
  bed_id: 1,
  move_in: 1,
  rent: 2,
  monthly_discount: 2,
  deposit_agreed: 2,
  agreement_type: 2,
  agreement_start: 2,
  agreement_end: 2,
  lock_in_months: 2,
  notice_days: 2,
  agreement_signed: 2,
  id_type: 3,
  id_number: 3,
  kyc_status: 3,
  police_status: 3,
};
const MONEY = ['rent', 'monthly_discount', 'deposit_agreed'];
const TEXTS = [
  'name',
  'mobile',
  'occupation',
  'org',
  'permanent_address',
  'guardian_name',
  'guardian_mobile',
  'emergency_name',
  'emergency_mobile',
];

function emptyValues(pg) {
  return {
    ...Object.fromEntries(TEXTS.map((k) => [k, ''])),
    bed_id: '',
    move_in: todayIndia(),
    rent: '',
    monthly_discount: '',
    deposit_agreed: '',
    agreement_type: 'monthly',
    agreement_start: '',
    agreement_end: '',
    lock_in_months: String(pg.default_lock_in_months ?? 0),
    notice_days: String(pg.default_notice_days ?? 30),
    agreement_signed: false,
    id_type: '',
    id_number: '',
    kyc_status: 'pending',
    police_status: 'not_started',
  };
}

function valuesFrom(t) {
  return {
    ...Object.fromEntries(TEXTS.map((k) => [k, k.endsWith('mobile') ? digits10(t[k]) : t[k] || ''])),
    move_in: t.move_in,
    rent: rupeesInput(t.rent),
    ...Object.fromEntries(MONEY.slice(1).map((k) => [k, t[k] ? rupeesInput(t[k]) : ''])),
    agreement_type: t.agreement_type,
    agreement_start: t.agreement_start || '',
    agreement_end: t.agreement_end || '',
    lock_in_months: String(t.lock_in_months),
    notice_days: String(t.notice_days),
    agreement_signed: t.agreement_signed,
    id_type: t.id_type || '',
    id_number: t.id_number_display || '',
    kyc_status: t.kyc_status,
    police_status: t.police_status,
  };
}

/** Form text → what the server wants, or field errors to show first. */
function readForm(v, { canRent, mode, before }) {
  const errors = {};
  const body = {};
  for (const k of TEXTS) body[k] = v[k];
  body.move_in = v.move_in;
  if (mode === 'add') body.bed_id = v.bed_id;
  for (const k of MONEY) {
    if (!canRent && (k === 'rent' || k === 'monthly_discount')) continue;
    const p = parseRupees(v[k]);
    if (Number.isNaN(p)) errors[k] = 'Enter an amount like 8000 or 8000.50';
    else if (p === null && k === 'rent') errors[k] = 'Enter the rent';
    else body[k] = p ?? 0;
  }
  for (const k of ['lock_in_months', 'notice_days']) {
    if (!/^\d{1,3}$/.test(String(v[k]).trim())) errors[k] = 'Enter a whole number';
    else body[k] = Number(v[k]);
  }
  body.agreement_type = v.agreement_type;
  body.agreement_signed = v.agreement_signed;
  if (v.agreement_type === 'yearly') {
    body.agreement_start = v.agreement_start || null;
    body.agreement_end = v.agreement_end || null;
  }
  body.id_type = v.id_type;
  // An unchanged masked Aadhaar ("XXXX XXXX 1234") is sent back as it is; the server keeps it.
  if (v.id_type) body.id_number = v.id_number;
  else if (v.id_number.trim()) errors.id_type = 'Choose which ID this number is';
  if (mode === 'edit' && v.id_type === before?.id_type && v.id_number === before?.id_number_display)
    delete body.id_number;
  body.kyc_status = v.kyc_status;
  body.police_status = v.police_status;
  return { errors, body };
}

const invalid = (fields) => ({ ok: false, status: 400, error: null, fields, data: null });

function PersonFields({ f }) {
  const v = f.values;
  return (
    <>
      <TextField
        label="Full name"
        value={v.name}
        onInput={f.set('name')}
        error={f.errors.name}
        maxLength={80}
        autoComplete="off"
      />
      <PhoneField value={v.mobile} onInput={f.set('mobile')} error={f.errors.mobile} />
      <TextField
        label="Occupation"
        optional
        value={v.occupation}
        onInput={f.set('occupation')}
        error={f.errors.occupation}
        maxLength={60}
        placeholder="Student, IT job…"
      />
      <TextField
        label="College or company"
        optional
        value={v.org}
        onInput={f.set('org')}
        error={f.errors.org}
        maxLength={120}
      />
      <TextField
        label="Permanent address"
        optional
        value={v.permanent_address}
        onInput={f.set('permanent_address')}
        error={f.errors.permanent_address}
        maxLength={300}
      />
      <TextField
        label="Guardian’s name"
        optional
        value={v.guardian_name}
        onInput={f.set('guardian_name')}
        error={f.errors.guardian_name}
        maxLength={80}
      />
      <PhoneField
        label="Guardian’s mobile"
        optional
        value={v.guardian_mobile}
        onInput={f.set('guardian_mobile')}
        error={f.errors.guardian_mobile}
        autoComplete="off"
      />
      <TextField
        label="Emergency contact name"
        optional
        value={v.emergency_name}
        onInput={f.set('emergency_name')}
        error={f.errors.emergency_name}
        maxLength={80}
      />
      <PhoneField
        label="Emergency contact mobile"
        optional
        value={v.emergency_mobile}
        onInput={f.set('emergency_mobile')}
        error={f.errors.emergency_mobile}
        autoComplete="off"
      />
    </>
  );
}

/** Vacant beds, floor by floor, for a <select>. */
function BedOptions({ setup, keep }) {
  return setup.floors.map((fl) => {
    const beds = setup.rooms
      .filter((r) => r.floor_id === fl.id)
      .flatMap((r) => r.beds.filter((b) => b.status === 'vacant' || b.id === keep).map((b) => ({ b, r })));
    if (!beds.length) return null;
    return (
      <optgroup key={fl.id} label={fl.name}>
        {beds.map(({ b, r }) => (
          <option key={b.id} value={b.id}>
            {b.label} · {roomType(r)} · {formatRupees(r.rent_per_bed)}
          </option>
        ))}
      </optgroup>
    );
  });
}

function BedFields({ f, setup, onBed }) {
  const v = f.values;
  const booking = v.move_in > todayIndia();
  return (
    <>
      <SelectField
        label="Bed"
        value={v.bed_id}
        onChange={onBed}
        error={f.errors.bed_id}
        hint="Only vacant beds are listed"
      >
        <option value="">Choose a bed</option>
        <BedOptions setup={setup} />
      </SelectField>
      <TextField
        label="Move-in date"
        type="date"
        value={v.move_in}
        onInput={f.set('move_in')}
        error={f.errors.move_in}
        hint={
          booking
            ? 'A future date: this is a booking. The bed shows as Booked until then.'
            : 'Today or earlier: they already live here.'
        }
      />
    </>
  );
}

function MoneyFields({ f, canRent, pg, add = false }) {
  const v = f.values;
  const set = (k, val) => f.setValues((o) => ({ ...o, [k]: val }));
  const endHint =
    v.agreement_type === 'yearly' && !v.agreement_end
      ? `Leave empty for ${pg.default_agreement_months} months: ${formatDate(
          agreementEnd(v.agreement_start || v.move_in, pg.default_agreement_months),
        )}`
      : null;
  return (
    <>
      <RupeeField
        label="Rent per month"
        value={v.rent}
        onInput={f.set('rent')}
        error={f.errors.rent}
        disabled={!canRent}
        hint={
          canRent
            ? 'Filled in from the room. Change it if this tenant pays differently.'
            : 'The room’s rent. Only the owner or manager can change it.'
        }
      />
      {canRent && (
        <RupeeField
          label="Monthly discount"
          optional
          value={v.monthly_discount}
          onInput={f.set('monthly_discount')}
          error={f.errors.monthly_discount}
        />
      )}
      <RupeeField
        label="Deposit agreed"
        optional
        value={v.deposit_agreed}
        onInput={f.set('deposit_agreed')}
        error={f.errors.deposit_agreed}
        hint="Collecting the deposit comes with Payments."
      />
      {!add && (
        <p class="hint">
          Food, laundry, parking and other services follow the PG (Settings → Services). For a tenant who
          differs, make an exception on their page.
        </p>
      )}
      <Segmented
        legend="Agreement"
        name="agreement_type"
        value={v.agreement_type}
        onChange={(t) => set('agreement_type', t)}
        error={f.errors.agreement_type}
        options={[
          ['monthly', 'Monthly'],
          ['yearly', 'Yearly'],
        ]}
      />
      {v.agreement_type === 'yearly' && (
        <>
          <div class="grid2">
            <TextField
              label="Agreement start"
              type="date"
              optional
              value={v.agreement_start}
              onInput={f.set('agreement_start')}
              error={f.errors.agreement_start}
              hint="Empty = move-in date"
            />
            <TextField
              label="Agreement end"
              type="date"
              optional
              value={v.agreement_end}
              onInput={f.set('agreement_end')}
              error={f.errors.agreement_end}
              hint={endHint}
            />
          </div>
          <Segmented
            legend="Agreement signed?"
            name="agreement_signed"
            value={v.agreement_signed}
            onChange={(x) => set('agreement_signed', x)}
            options={[
              [true, 'Signed'],
              [false, 'Not yet'],
            ]}
          />
        </>
      )}
      <div class="grid2">
        <TextField
          label="Lock-in (months)"
          inputMode="numeric"
          value={v.lock_in_months}
          onInput={f.set('lock_in_months')}
          error={f.errors.lock_in_months}
          maxLength={3}
        />
        <TextField
          label="Notice period (days)"
          inputMode="numeric"
          value={v.notice_days}
          onInput={f.set('notice_days')}
          error={f.errors.notice_days}
          maxLength={3}
        />
      </div>
    </>
  );
}

function IdFields({ f }) {
  const v = f.values;
  const pick = (k) => (val) => f.setValues((o) => ({ ...o, [k]: val }));
  return (
    <>
      <SelectField
        label="ID type"
        optional
        value={v.id_type}
        onChange={pick('id_type')}
        error={f.errors.id_type}
      >
        <option value="">None yet</option>
        {Object.entries(ID_TYPES).map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </SelectField>
      {v.id_type && (
        <TextField
          label="ID number"
          value={v.id_number}
          onInput={f.set('id_number')}
          error={f.errors.id_number}
          maxLength={40}
          autoComplete="off"
          hint={v.id_type === 'aadhaar' ? 'Only the last 4 digits are saved, as the rules require.' : null}
        />
      )}
      <SelectField label="KYC" value={v.kyc_status} onChange={pick('kyc_status')} error={f.errors.kyc_status}>
        {Object.entries(KYC).map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </SelectField>
      <SelectField
        label="Police verification"
        value={v.police_status}
        onChange={pick('police_status')}
        error={f.errors.police_status}
      >
        {Object.entries(POLICE).map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </SelectField>
    </>
  );
}

function PhotoPicker({ label, value, onChange }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const url = useMemo(() => (value ? URL.createObjectURL(value) : null), [value]);
  useEffect(() => () => url && URL.revokeObjectURL(url), [url]);
  return (
    <div class="photo-pick">
      <label class="btn btn-outline btn-small file-btn">
        {busy ? 'Preparing…' : value ? `Change ${label.toLowerCase()}` : `Add ${label.toLowerCase()}`}
        <input
          type="file"
          accept="image/*"
          class="sr-only"
          onChange={async (e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (!file) return;
            setBusy(true);
            setError(null);
            try {
              onChange(await preparePhoto(file));
            } catch (err) {
              setError(err.message);
            }
            setBusy(false);
          }}
        />
      </label>
      {url && <img src={url} alt={`${label} preview`} class="id-thumb" />}
      {error && <p class="err">{error}</p>}
    </div>
  );
}

// ── Add a tenant ─────────────────────────────────────────────────────────
export function TenantAdd() {
  const { s, pg, canRent } = useTenantPg();
  const setup = useLoad(pg ? roomsPath(pg.id) : null, { fresh: true });
  if (!pg) return null;
  if (setup.loading && !setup.data) return <Loading />;
  if (setup.error) return <LoadError error={setup.error} onRetry={setup.reload} />;
  if (!setup.data.totals.vacant) {
    return (
      <>
        <BackLink href="/tenants" />
        <h1 class="page-title" tabIndex={-1}>
          Add tenant
        </h1>
        <p class="lead">
          {setup.data.totals.beds
            ? 'Every bed is taken.'
            : 'Add rooms first — then tenants can be given a bed.'}
        </p>
        {can(s, 'rooms.manage') && (
          <Link href="/settings/rooms" class="btn">
            Rooms &amp; beds
          </Link>
        )}
      </>
    );
  }
  return <TenantAddForm key={pg.id} s={s} pg={pg} canRent={canRent} setup={setup.data} />;
}

function TenantAddForm({ s, pg, canRent, setup }) {
  const draftKey = `apka-pg:tenant-draft:${s.profile.user.id}:${pg.id}`;
  const preBed = new URLSearchParams(window.location.search).get('bed');
  const hadDraft = useRef(false);
  const initial = useMemo(() => {
    const base = emptyValues(pg);
    let saved;
    try {
      saved = JSON.parse(localStorage.getItem(draftKey) || 'null');
    } catch {
      saved = null;
    }
    hadDraft.current = Boolean(saved && typeof saved === 'object');
    const v = hadDraft.current ? { ...base, ...saved } : base;
    if (preBed) v.bed_id = preBed;
    return v;
  }, []);
  const f = useForm(initial);
  const services = useLoad(servicesPath(pg.id), { fresh: true });
  const [choices, setChoices] = useState({});
  const [restored, setRestored] = useState(hadDraft.current);
  const [step, setStep] = useState(0);
  const [photos, setPhotos] = useState({ id_front: null, id_back: null });
  const rentTouched = useRef(false);
  const stepRef = useRef(null);
  const v = f.values;
  const beds = setup.rooms.flatMap((r) => r.beds.map((b) => ({ b, r })));
  const roomOf = (bedId) => beds.find((x) => x.b.id === bedId)?.r;

  useEffect(() => {
    if (initial.bed_id && !initial.rent) {
      const r = roomOf(initial.bed_id);
      if (r) f.setValues((o) => ({ ...o, rent: rupeesInput(r.rent_per_bed) }));
    }
  }, []);
  // Keep a draft on this phone while typing (photos aren't kept). Nothing typed = no draft.
  const pristine = useRef(JSON.stringify(initial));
  // Once the tenant is saved, no draft is written again — not even a save still waiting from the
  // last keystroke (pressing "Add tenant" within 0.4 s of typing used to bring the draft back).
  const finished = useRef(false);
  useEffect(() => {
    if (finished.current || JSON.stringify(v) === pristine.current) return undefined;
    const t = setTimeout(() => {
      if (finished.current) return;
      try {
        localStorage.setItem(draftKey, JSON.stringify(v));
      } catch {
        /* storage full or blocked: the form still works */
      }
    }, 400);
    return () => clearTimeout(t);
  }, [v]);
  useEffect(() => {
    stepRef.current?.focus({ preventScroll: false });
  }, [step]);

  const onBed = (bedId) => {
    const r = roomOf(bedId);
    f.clearErrors('bed_id', ...(r && (!rentTouched.current || !canRent) ? ['rent'] : []));
    f.setValues((o) => ({
      ...o,
      bed_id: bedId,
      rent: r && (!rentTouched.current || !canRent) ? rupeesInput(r.rent_per_bed) : o.rent,
    }));
  };
  const fWrapped = {
    ...f,
    set: (k) => (e) => {
      if (k === 'rent') rentTouched.current = true;
      return f.set(k)(e);
    },
  };
  const startOver = () => {
    try {
      localStorage.removeItem(draftKey);
    } catch {
      /* ignore */
    }
    rentTouched.current = false;
    const blank = emptyValues(pg);
    pristine.current = JSON.stringify(blank);
    f.setValues(blank);
    setPhotos({ id_front: null, id_back: null });
    setRestored(false);
    setStep(0);
  };

  const send = async (vals) => {
    const { errors, body } = readForm(vals, { canRent, mode: 'add' });
    if (!vals.name.trim()) errors.name = 'Name is required';
    if (!vals.mobile.trim()) errors.mobile = 'Enter their mobile number';
    if (!vals.bed_id) errors.bed_id = 'Choose a bed';
    const picked = moveInBody(services.data?.services, choices);
    if (picked.length) body.services = picked;
    const r = Object.keys(errors).length ? invalid(errors) : await api('POST', tenantsPath(pg.id), body);
    if (!r.ok) {
      const first = Object.keys(r.fields || {})
        .map((k) => STEP_OF[k])
        .filter((x) => x !== undefined);
      if (first.length) setStep(Math.min(...first));
    }
    return r;
  };
  const done = async (t) => {
    finished.current = true;
    try {
      localStorage.removeItem(draftKey);
    } catch {
      /* ignore */
    }
    let photoProblem = null;
    for (const kind of ['id_front', 'id_back']) {
      if (!photos[kind]) continue;
      const up = await uploadPhoto(`${tenantsPath(pg.id)}/${t.id}/files/${kind}`, photos[kind]);
      if (!up.ok) photoProblem = up.error;
    }
    toast(
      photoProblem
        ? `${t.name} added, but a photo didn’t upload. Add it from their page.`
        : `${t.name} ${t.state === 'booked' ? 'booked into' : 'added to'} bed ${t.bed.label}`,
      photoProblem ? { tone: 'bad' } : undefined,
    );
    navigate(`/tenants/${t.id}`);
  };

  const last = step === STEPS.length - 1;
  return (
    <>
      <BackLink href="/tenants" />
      <h1 class="page-title" tabIndex={-1}>
        Add tenant
      </h1>
      {restored && (
        <div class="notice-info" role="status">
          <p>Your unfinished form was kept on this phone.</p>
          <button type="button" class="link-btn" onClick={startOver}>
            Start over
          </button>
        </div>
      )}
      <ol class="progress" aria-label="Steps">
        {STEPS.map((label, i) => (
          <li
            key={label}
            class={i === step ? 'now' : i < step ? 'done' : ''}
            aria-current={i === step ? 'step' : undefined}
          >
            <button type="button" onClick={() => setStep(i)}>
              <span class="sr-only">Step {i + 1}: </span>
              {label}
            </button>
          </li>
        ))}
      </ol>
      <form
        ref={f.formRef}
        class="form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!last) setStep(step + 1);
          else f.submit(send, done)(e);
        }}
      >
        <h2 tabIndex={-1} ref={stepRef} class="step-title">
          {step + 1}. {STEPS[step]}
        </h2>
        <FormError error={f.formError} />
        {step === 0 && <PersonFields f={fWrapped} />}
        {step === 1 && <BedFields f={fWrapped} setup={setup} onBed={onBed} />}
        {step === 2 && (
          <>
            <MoneyFields f={fWrapped} canRent={canRent} pg={pg} add />
            <MoveInServices services={services.data?.services} choices={choices} setChoices={setChoices} />
          </>
        )}
        {step === 3 && (
          <>
            <IdFields f={fWrapped} />
            <fieldset class="field">
              <legend>ID photos</legend>
              <p class="hint">Only signed-in staff of this PG can see them. Location data is removed.</p>
              <PhotoPicker
                label="Front"
                value={photos.id_front}
                onChange={(b) => setPhotos((o) => ({ ...o, id_front: b }))}
              />
              <PhotoPicker
                label="Back"
                value={photos.id_back}
                onChange={(b) => setPhotos((o) => ({ ...o, id_back: b }))}
              />
            </fieldset>
          </>
        )}
        <div class="step-nav">
          {step > 0 && (
            <button type="button" class="btn btn-ghost" onClick={() => setStep(step - 1)}>
              Back
            </button>
          )}
          {last ? (
            <Submit busy={f.busy} busyText="Saving…">
              {v.move_in > todayIndia() ? 'Book bed' : 'Add tenant'}
            </Submit>
          ) : (
            <button type="submit" class="btn">
              Next
            </button>
          )}
        </div>
      </form>
    </>
  );
}

// ── Tenant page ──────────────────────────────────────────────────────────
export function TenantPage({ id }) {
  const { pg } = useTenantPg();
  const d = useLoad(pg ? `${tenantsPath(pg.id)}/${id}` : null);
  if (!pg) return null;
  if (d.loading && !d.data) return <Loading />;
  if (d.status === 404) return <NotFoundInline what="Tenant" back="/tenants" />;
  if (d.error) return <LoadError error={d.error} onRetry={d.reload} />;
  return <TenantView key={d.data.id} pg={pg} t={d.data} reload={d.reload} />;
}

function Facts({ items }) {
  return (
    <dl class="facts">
      {items.filter(Boolean).map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function TenantView({ pg, t, reload }) {
  const { canRent } = useTenantPg();
  const active = t.status === 'active';
  return (
    <>
      <BackLink href="/tenants" />
      <h1 class="page-title" tabIndex={-1}>
        {t.name}
      </h1>
      <p class="lead">
        <StateTag state={t.state} /> {t.bed ? `Bed ${t.bed.label}` : ''}
      </p>
      {t.state === 'cancelled' && <p class="notice-bad">Cancelled: {t.cancel_reason}</p>}
      <div class="row">
        <a class="btn btn-outline btn-small" href={`tel:${t.mobile}`}>
          Call {formatMobile(t.mobile)}
        </a>
        <a
          class="btn btn-outline btn-small"
          href={`https://wa.me/${phoneDigits(t.mobile)}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          WhatsApp
        </a>
      </div>
      <Facts
        items={[
          ['Rent', `${formatRupees(t.rent)} a month`],
          t.next_rent && [
            'New rent',
            `${formatRupees(t.next_rent.rent)} a month from ${monthName(t.next_rent.from_month)}`,
          ],
          t.monthly_discount > 0 && ['Discount', `${formatRupees(t.monthly_discount)} a month`],
          [t.state === 'booked' ? 'Moves in' : 'Moved in', formatDate(t.move_in)],
          ['Deposit agreed', formatRupees(t.deposit_agreed)],
          [
            'Agreement',
            t.agreement_type === 'yearly'
              ? `Yearly, ${formatDate(t.agreement_start)} – ${formatDate(t.agreement_end)}${t.agreement_signed ? ', signed' : ', not signed'}`
              : 'Monthly',
          ],
          [
            'Notice period',
            `${t.notice_days} days${t.lock_in_months ? ` · lock-in ${t.lock_in_months} months` : ''}`,
          ],
        ]}
      />
      {active && (
        <div class="row actions">
          <Link href={`/tenants/${t.id}/edit`} class="btn btn-small">
            Edit details
          </Link>
          <Link href={`/tenants/${t.id}/shift`} class="btn btn-small btn-outline">
            Shift bed
          </Link>
          {canRent && <ChangeRent pg={pg} t={t} onDone={reload} />}
        </div>
      )}

      <TenantAppCard pg={pg} t={t} />

      <TenantServices pg={pg} t={t} canEdit={canRent} onChange={reload} />

      <NoticeActions pg={pg} t={t} reload={reload} />

      <TenantAccount key={t.version} pg={pg} t={t} />

      <h2>Person</h2>
      <Facts
        items={[
          ['Mobile', formatMobile(t.mobile)],
          t.occupation && ['Occupation', t.occupation],
          t.org && ['College or company', t.org],
          t.permanent_address && ['Permanent address', t.permanent_address],
          (t.guardian_name || t.guardian_mobile) && [
            'Guardian',
            [t.guardian_name, t.guardian_mobile && formatMobile(t.guardian_mobile)]
              .filter(Boolean)
              .join(' · '),
          ],
          (t.emergency_name || t.emergency_mobile) && [
            'Emergency contact',
            [t.emergency_name, t.emergency_mobile && formatMobile(t.emergency_mobile)]
              .filter(Boolean)
              .join(' · '),
          ],
        ]}
      />

      <h2>ID &amp; verification</h2>
      <Facts
        items={[
          ['ID', t.id_type ? `${ID_TYPES[t.id_type]} ${t.id_number_display}` : 'Not added'],
          ['KYC', KYC[t.kyc_status]],
          ['Police verification', POLICE[t.police_status]],
        ]}
      />
      <IdPhotos pg={pg} t={t} reload={reload} editable={active} />

      <h2>Bed history</h2>
      <ul class="history">
        {t.stays.map((st) => (
          <li key={st.id}>
            <b>{st.bed_label}</b> {formatDate(st.from_date)} – {st.to_date ? formatDate(st.to_date) : 'now'}
          </li>
        ))}
      </ul>

      {active && <CancelTenant pg={pg} t={t} reload={reload} />}
    </>
  );
}

function IdPhotos({ pg, t, reload, editable }) {
  const [busy, setBusy] = useState(null);
  const base = `${tenantsPath(pg.id)}/${t.id}/files`;
  const add = async (kind, file) => {
    setBusy(kind);
    try {
      const up = await uploadPhoto(`${base}/${kind}`, await preparePhoto(file));
      if (up.ok) {
        toast('Photo saved');
        reload();
      } else toast(up.error, { tone: 'bad' });
    } catch (err) {
      toast(err.message, { tone: 'bad' });
    }
    setBusy(null);
  };
  return (
    <div class="id-photos">
      {[
        ['id_front', 'Front'],
        ['id_back', 'Back'],
      ].map(([kind, label]) => {
        const file = t.files.find((x) => x.kind === kind);
        return (
          <div key={kind} class="id-photo">
            {file ? (
              <a href={`/api${base}/${file.id}`} target="_blank" rel="noopener">
                <img
                  src={`/api${base}/${file.id}`}
                  alt={`ID ${label.toLowerCase()} of ${t.name}`}
                  class="id-thumb"
                  loading="lazy"
                />
              </a>
            ) : (
              <p class="mut small">No {label.toLowerCase()} photo</p>
            )}
            {editable && (
              <label class="btn btn-outline btn-small file-btn">
                {busy === kind ? 'Uploading…' : `${file ? 'Replace' : 'Add'} ${label.toLowerCase()}`}
                <input
                  type="file"
                  accept="image/*"
                  class="sr-only"
                  disabled={!!busy}
                  onChange={(e) => {
                    const f = e.currentTarget.files?.[0];
                    e.currentTarget.value = '';
                    if (f) add(kind, f);
                  }}
                />
              </label>
            )}
          </div>
        );
      })}
    </div>
  );
}

function CancelTenant({ pg, t, reload }) {
  const [open, setOpen] = useState(false);
  const acc = useLoad(open ? `${tenantsPath(pg.id)}/${t.id}/account` : null, { fresh: true });
  const held = acc.data?.deposit_held || 0;
  const f = useForm({ reason: '', deposit_refund: '', refund_mode: 'cash', refund_reference: '' });
  const send = (v) => {
    const body = { reason: v.reason, version: t.version };
    if (held > 0) {
      const refund = parseRupees(v.deposit_refund);
      if (refund === null || Number.isNaN(refund))
        return Promise.resolve({
          ok: false,
          status: 400,
          error: null,
          data: null,
          fields: { deposit_refund: 'Enter how much to refund (0 keeps it all)' },
        });
      Object.assign(body, {
        deposit_refund: refund,
        refund_mode: v.refund_mode,
        refund_reference: v.refund_reference,
      });
    }
    return api('POST', `${tenantsPath(pg.id)}/${t.id}/cancel`, body);
  };
  if (!open) {
    return (
      <>
        <h2>Cancel</h2>
        <p class="mut">
          {t.state === 'booked'
            ? 'Cancel this booking — the bed becomes free.'
            : 'Only for an entry made by mistake. Someone moving out uses Move out & settle above.'}
        </p>
        <button type="button" class="btn btn-danger-outline" onClick={() => setOpen(true)}>
          {t.state === 'booked' ? 'Cancel booking' : 'Cancel this entry'}
        </button>
      </>
    );
  }
  return (
    <>
      <h2>Cancel</h2>
      <form
        ref={f.formRef}
        class="form confirm"
        noValidate
        onSubmit={f.submit(send, () => {
          toast(`${t.name} cancelled. The bed is free.`);
          reload();
        })}
      >
        <FormError error={f.formError} />
        <TextField
          label="Reason"
          value={f.values.reason}
          onInput={f.set('reason')}
          error={f.errors.reason}
          maxLength={300}
          placeholder="Changed plans"
        />
        {acc.loading && !acc.data ? <Loading /> : held > 0 && <DepositOnCancel held={held} f={f} />}
        {acc.data && acc.data.dues !== 0 && (
          <p class="notice-bad">
            {acc.data.dues > 0
              ? `${t.name} owes ${formatRupees(acc.data.dues)}. Collect it or give a credit first.`
              : `${t.name} paid ${formatRupees(-acc.data.dues)} in advance. Refund it first (Account → More).`}
          </p>
        )}
        <p class="mut small">The entry is kept in your records with this reason.</p>
        <div class="row">
          <Submit busy={f.busy}>Yes, cancel</Submit>
          <button type="button" class="btn btn-ghost" onClick={() => setOpen(false)}>
            Keep
          </button>
        </div>
      </form>
    </>
  );
}

// ── Edit ─────────────────────────────────────────────────────────────────
export function TenantEdit({ id }) {
  const { pg, canRent } = useTenantPg();
  const d = useLoad(pg ? `${tenantsPath(pg.id)}/${id}` : null, { fresh: true });
  if (!pg) return null;
  if (d.loading && !d.data) return <Loading />;
  if (d.status === 404) return <NotFoundInline what="Tenant" back="/tenants" />;
  if (d.error) return <LoadError error={d.error} onRetry={d.reload} />;
  return (
    <TenantEditForm
      key={`${d.data.id}:${d.data.version}`}
      pg={pg}
      t={d.data}
      canRent={canRent}
      reload={d.reload}
    />
  );
}

function TenantEditForm({ pg, t, canRent, reload }) {
  const f = useForm(valuesFrom(t));
  const [stale, setStale] = useState(false);
  const send = async (vals) => {
    const { errors, body } = readForm(vals, { canRent, mode: 'edit', before: t });
    if (Object.keys(errors).length) return invalid(errors);
    const r = await api('PATCH', `${tenantsPath(pg.id)}/${t.id}`, { ...body, version: t.version });
    setStale(r.data?.code === 'STALE');
    return r;
  };
  return (
    <>
      <BackLink href={`/tenants/${t.id}`} />
      <h1 class="page-title" tabIndex={-1}>
        Edit {t.name}
      </h1>
      <form
        ref={f.formRef}
        class="form"
        noValidate
        onSubmit={f.submit(send, () => {
          toast('Saved');
          navigate(`/tenants/${t.id}`);
        })}
      >
        <FormError error={f.formError} />
        {stale && (
          <button type="button" class="btn btn-outline" onClick={reload}>
            Reload the latest
          </button>
        )}
        <h2>Person</h2>
        <PersonFields f={f} />
        <h2>Dates</h2>
        <TextField
          label="Move-in date"
          type="date"
          value={f.values.move_in}
          onInput={f.set('move_in')}
          error={f.errors.move_in}
          hint={t.stays.length > 1 ? 'Can’t change after a bed shift.' : null}
          disabled={t.stays.length > 1}
        />
        <h2>Rent &amp; agreement</h2>
        <MoneyFields f={f} canRent={canRent} pg={pg} />
        <h2>ID</h2>
        <IdFields f={f} />
        <Submit busy={f.busy}>Save changes</Submit>
      </form>
    </>
  );
}

// ── Bed shift ────────────────────────────────────────────────────────────
export function ShiftBed({ id }) {
  const { pg } = useTenantPg();
  const d = useLoad(pg ? `${tenantsPath(pg.id)}/${id}` : null, { fresh: true });
  const setup = useLoad(pg ? roomsPath(pg.id) : null, { fresh: true });
  if (!pg) return null;
  if ((d.loading && !d.data) || (setup.loading && !setup.data)) return <Loading />;
  if (d.status === 404) return <NotFoundInline what="Tenant" back="/tenants" />;
  if (d.error || setup.error)
    return <LoadError error={d.error || setup.error} onRetry={() => (d.reload(), setup.reload())} />;
  return <ShiftForm key={`${d.data.id}:${d.data.version}`} pg={pg} t={d.data} setup={setup.data} />;
}

function ShiftForm({ pg, t, setup }) {
  const current = t.stays.find((x) => !x.to_date);
  const today = todayIndia();
  const f = useForm({
    bed_id: '',
    date: current && current.from_date > today ? current.from_date : today,
  });
  const pick = (k) => (val) => f.setValues((o) => ({ ...o, [k]: val }));
  const send = (v) => {
    if (!v.bed_id) return Promise.resolve(invalid({ bed_id: 'Choose the new bed' }));
    return api('POST', `${tenantsPath(pg.id)}/${t.id}/shift`, { ...v, version: t.version });
  };
  return (
    <>
      <BackLink href={`/tenants/${t.id}`} />
      <h1 class="page-title" tabIndex={-1}>
        Shift {t.name}
      </h1>
      <p class="lead">Now in bed {t.bed?.label}. Their rent stays the same.</p>
      <form
        ref={f.formRef}
        class="form"
        noValidate
        onSubmit={f.submit(send, (r) => {
          toast(`${t.name} moves to bed ${r.bed.label}`);
          navigate(`/tenants/${t.id}`);
        })}
      >
        <FormError error={f.formError} />
        <SelectField
          label="New bed"
          value={f.values.bed_id}
          onChange={pick('bed_id')}
          error={f.errors.bed_id}
        >
          <option value="">Choose a bed</option>
          <BedOptions setup={setup} />
        </SelectField>
        <TextField
          label="Shift date"
          type="date"
          value={f.values.date}
          onInput={f.set('date')}
          error={f.errors.date}
          hint={`The old bed is free from this day. Not before ${formatDate(current?.from_date)}.`}
        />
        <Submit busy={f.busy}>Shift bed</Submit>
      </form>
    </>
  );
}
