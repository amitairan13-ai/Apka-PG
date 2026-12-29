// Settings: your PGs (add, copy settings, archive), rooms, and Team & access.
import { api } from '../api.js';
import {
  AmenityPicker,
  ConfirmButton,
  FormError,
  MobileField,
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
import { can, currentProperty, refresh, useSession } from '../session.js';
import { toast } from '../toast.jsx';
import { FACILITIES } from '../rooms.js';

export function OwnerOnly({ title = 'Settings' }) {
  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        {title}
      </h1>
      <p class="lead">You don’t have access to settings. Ask the owner if something needs changing.</p>
    </>
  );
}

export function Loading() {
  return (
    <p class="mut" role="status">
      Loading…
    </p>
  );
}

export function LoadError({ error, onRetry }) {
  return (
    <div class="notice-bad" role="alert">
      <p>{error}</p>
      <button type="button" class="btn btn-outline" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

export const lastActive = (iso) => {
  if (!iso) return 'Never signed in';
  const d = new Date(iso);
  return `Last active ${d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`;
};

export function SettingsHome() {
  const s = useSession();
  const pgs = s.profile.properties;
  const editable = pgs.filter((p) => p.permissions.includes('property.edit'));
  const owner = can(s, 'property.create');
  if (!owner && !editable.length && !can(s, 'team.manage') && !can(s, 'rooms.manage')) return <OwnerOnly />;
  const active = pgs.filter((p) => !p.archived);
  const archived = pgs.filter((p) => p.archived);
  const row = (p) => (
    <li key={p.id}>
      <Link href={`/settings/pgs/${p.id}`}>
        <Icon name="home" />
        <span class="two-line">
          <b>
            <span translate="no">{p.name}</span> {p.archived && <span class="tag">Archived</span>}
          </b>
          <small class="mut">
            {[p.city, p.upi_id && `UPI ${p.upi_id}`].filter(Boolean).join(' · ') || 'Add address and UPI ID'}
          </small>
        </span>
        <Icon name="chevron" size={18} class="chev" />
      </Link>
    </li>
  );
  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        PG, team &amp; settings
      </h1>
      {(owner || editable.length > 0) && (
        <section aria-labelledby="pgs">
          <div class="section-head">
            <h2 id="pgs">Your PGs</h2>
            {owner && (
              <Link href="/settings/pgs/new" class="btn btn-small">
                Add PG
              </Link>
            )}
          </div>
          <ul class="menu-list">{active.filter((p) => owner || editable.includes(p)).map(row)}</ul>
          {archived.length > 0 && owner && (
            <details class="archived-list">
              <summary>Archived PGs ({archived.length})</summary>
              <ul class="menu-list">{archived.map(row)}</ul>
            </details>
          )}
        </section>
      )}

      {can(s, 'rooms.manage') && (
        <section aria-labelledby="rooms-h">
          <div class="section-head">
            <h2 id="rooms-h">Rooms &amp; beds</h2>
          </div>
          <ul class="menu-list">
            <li>
              <Link href="/settings/rooms">
                <Icon name="bed" />
                <span class="two-line">
                  <b>Floors, rooms and beds</b>
                  <small class="mut">
                    {currentProperty(s)?.name}. Switch PG at the top to set up another.
                  </small>
                </span>
                <Icon name="chevron" size={18} class="chev" />
              </Link>
            </li>
          </ul>
        </section>
      )}

      {can(s, 'property.edit') && (
        <section aria-labelledby="svc-h">
          <div class="section-head">
            <h2 id="svc-h">Services</h2>
          </div>
          <ul class="menu-list">
            <li>
              <Link href="/settings/services">
                <Icon name="bill" />
                <span class="two-line">
                  <b>Food, laundry, electricity, parking, Wi-Fi…</b>
                  <small class="mut">
                    {currentProperty(s)?.name}: set once, every tenant follows. Switch PG at the top for
                    another.
                  </small>
                </span>
                <Icon name="chevron" size={18} class="chev" />
              </Link>
            </li>
          </ul>
        </section>
      )}

      {can(s, 'team.manage') && (
        <section aria-labelledby="team-h">
          <div class="section-head">
            <h2 id="team-h">Team &amp; access</h2>
          </div>
          <ul class="menu-list">
            <li>
              <Link href="/settings/team">
                <Icon name="users" />
                <span class="two-line">
                  <b>Team &amp; access</b>
                  <small class="mut">
                    Add your manager, caretaker or partner. Choose what each one can do.
                  </small>
                </span>
                <Icon name="chevron" size={18} class="chev" />
              </Link>
            </li>
          </ul>
        </section>
      )}
    </>
  );
}

// ── Add / edit a PG ──────────────────────────────────────────────────────
const shortPhone = (p) => (p ? p.slice(3) : '');

export function PgForm({ id }) {
  const s = useSession();
  const pg = id ? s.profile.properties.find((p) => p.id === id) : null;
  if (id && !pg) return <NotFoundInline what="PG" back="/settings" />;
  if (pg ? !pg.permissions.includes('property.edit') : !can(s, 'property.create')) return <OwnerOnly />;
  return <PgFormInner key={id || 'new'} pg={pg} s={s} />;
}

function PgFormInner({ pg, s }) {
  const f = useForm({
    name: pg?.name || '',
    address: pg?.address || '',
    city: pg?.city || '',
    phone: shortPhone(pg?.phone),
    gstin: pg?.gstin || '',
    upi_id: pg?.upi_id || '',
    default_notice_days: String(pg?.default_notice_days ?? 30),
    default_agreement_months: String(pg?.default_agreement_months ?? 11),
    default_lock_in_months: String(pg?.default_lock_in_months ?? 0),
    receipt_code: pg?.receipt_code || '',
    billing_cycle: pg?.billing_cycle || 'calendar',
    due_day: String(pg?.due_day ?? 5),
    grace_days: String(pg?.grace_days ?? 3),
    late_fee: rupeesInput(pg?.late_fee ?? 20000),
    unit_rate: rupeesInput(pg?.unit_rate ?? 1000),
    gst_pct: String(pg?.gst_pct ?? 0),
    first_bill_month: pg?.first_bill_month || '',
    facilities: pg?.facilities || [],
    facilities_note: pg?.facilities_note || '',
    copy_from: '',
  });
  const others = s.profile.properties;
  const BILLING = [
    'billing_cycle',
    'due_day',
    'grace_days',
    'late_fee',
    'unit_rate',
    'gst_pct',
    'first_bill_month',
  ];
  const DEFAULTS = ['default_notice_days', 'default_agreement_months', 'default_lock_in_months'];
  const save = (v) => {
    const body = { ...v };
    const errors = {};
    if (!pg) delete body.receipt_code;
    for (const k of DEFAULTS) {
      if (!pg) delete body[k];
      else if (!/^\d{1,3}$/.test(String(v[k]).trim())) errors[k] = 'Enter a whole number';
      else body[k] = Number(v[k]);
    }
    if (pg || !body.copy_from) delete body.copy_from;
    if (!pg) for (const k of [...BILLING, 'facilities', 'facilities_note']) delete body[k];
    else {
      for (const k of ['due_day', 'grace_days']) {
        if (!/^\d{1,2}$/.test(String(v[k]).trim())) errors[k] = 'Enter a whole number';
        else body[k] = Number(v[k]);
      }
      body.gst_pct = Number(v.gst_pct);
      for (const k of ['late_fee', 'unit_rate']) {
        const x = parseRupees(v[k]);
        if (x === null || Number.isNaN(x)) errors[k] = 'Enter an amount like 200';
        else body[k] = x;
      }
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(v.first_bill_month)) errors.first_bill_month = 'Choose a month';
    }
    if (Object.keys(errors).length)
      return Promise.resolve({ ok: false, status: 400, error: null, fields: errors, data: null });
    return pg ? api('PATCH', `/properties/${pg.id}`, body) : api('POST', '/properties', body);
  };
  return (
    <>
      <BackLink href="/settings" />
      <h1 class="page-title" tabIndex={-1} translate={pg ? 'no' : undefined}>
        {pg ? pg.name : 'Add a PG'}
      </h1>
      <form
        ref={f.formRef}
        class="form"
        noValidate
        onSubmit={f.submit(save, async () => {
          await refresh();
          toast(pg ? 'PG saved' : 'PG added');
          navigate('/settings');
        })}
      >
        <FormError error={f.formError} />
        <TextField
          label="PG name"
          value={f.values.name}
          onInput={f.set('name')}
          error={f.errors.name}
          maxLength={120}
        />
        {!pg && others.length > 0 && (
          <SelectField
            label="Copy settings from"
            optional
            value={f.values.copy_from}
            onChange={(x) => f.setValues((o) => ({ ...o, copy_from: x }))}
            error={f.errors.copy_from}
            hint="Copies billing rules, notice period and facilities. Never rooms, tenants or money."
          >
            <option value="">Don’t copy, start fresh</option>
            {others.map((p) => (
              <option key={p.id} value={p.id} translate="no">
                {p.name}
              </option>
            ))}
          </SelectField>
        )}
        <TextField
          label="Address"
          optional
          value={f.values.address}
          onInput={f.set('address')}
          error={f.errors.address}
          autoComplete="street-address"
          maxLength={300}
        />
        <TextField
          label="City"
          optional
          value={f.values.city}
          onInput={f.set('city')}
          error={f.errors.city}
          autoComplete="address-level2"
          maxLength={60}
        />
        <MobileField
          label="PG phone"
          optional
          value={f.values.phone}
          onInput={f.set('phone')}
          error={f.errors.phone}
          hint="Shown on receipts. Landline: include the STD code."
        />
        <TextField
          label="UPI ID"
          optional
          value={f.values.upi_id}
          onInput={f.set('upi_id')}
          error={f.errors.upi_id}
          hint="Tenants see this in rent reminders, e.g. shantipg@okhdfc"
          autoCapitalize="none"
          spellcheck={false}
          maxLength={320}
        />
        <TextField
          label="GSTIN"
          optional
          value={f.values.gstin}
          onInput={f.set('gstin')}
          error={f.errors.gstin}
          hint="Only if your PG is GST-registered"
          autoCapitalize="characters"
          spellcheck={false}
          maxLength={20}
        />
        {pg && (
          <TextField
            label="Receipt code"
            value={f.values.receipt_code}
            onInput={f.set('receipt_code')}
            error={f.errors.receipt_code}
            hint={`2 to 5 letters at the start of receipt numbers, like ${f.values.receipt_code.trim().toUpperCase() || 'OSP'}/26-27/0001. Receipts already made keep their numbers.`}
            autoCapitalize="characters"
            spellcheck={false}
            maxLength={5}
          />
        )}
        {pg && (
          <>
            <AmenityPicker
              legend="Facilities for everyone"
              hint="What the whole PG offers. Things inside a room (geyser, TV…) are set room by room."
              names={FACILITIES}
              value={f.values.facilities}
              onChange={(v) => f.setValues((o) => ({ ...o, facilities: v }))}
              error={f.errors.facilities}
            />
            <TextField
              label="Other facilities"
              optional
              value={f.values.facilities_note}
              onInput={f.set('facilities_note')}
              error={f.errors.facilities_note}
              maxLength={300}
              placeholder="Veg meals 3 times a day, terrace, …"
            />
          </>
        )}
        {pg && (
          <fieldset class="field">
            <legend>Defaults for new tenants</legend>
            <div class="grid3">
              <TextField
                label="Notice (days)"
                inputMode="numeric"
                value={f.values.default_notice_days}
                onInput={f.set('default_notice_days')}
                error={f.errors.default_notice_days}
                maxLength={3}
              />
              <TextField
                label="Yearly agreement (months)"
                inputMode="numeric"
                value={f.values.default_agreement_months}
                onInput={f.set('default_agreement_months')}
                error={f.errors.default_agreement_months}
                maxLength={2}
              />
              <TextField
                label="Lock-in (months)"
                inputMode="numeric"
                value={f.values.default_lock_in_months}
                onInput={f.set('default_lock_in_months')}
                error={f.errors.default_lock_in_months}
                maxLength={2}
              />
            </div>
          </fieldset>
        )}
        {pg && (
          <fieldset class="field">
            <legend>Monthly bills</legend>
            <Segmented
              legend="Bill period"
              name="billing_cycle"
              value={f.values.billing_cycle}
              options={[
                ['calendar', 'Calendar month'],
                ['anniversary', 'From move-in date'],
              ]}
              onChange={(x) => f.setValues((o) => ({ ...o, billing_cycle: x }))}
              error={f.errors.billing_cycle}
            />
            <p class="mut small">Can’t change once the first bills are made.</p>
            <TextField
              label="Bills start from"
              type="month"
              value={f.values.first_bill_month}
              onInput={f.set('first_bill_month')}
              error={f.errors.first_bill_month}
              hint="Dues from before this go in as opening dues on each tenant’s page."
            />
            <div class="grid3">
              <TextField
                label="Due day of the month"
                inputMode="numeric"
                value={f.values.due_day}
                onInput={f.set('due_day')}
                error={f.errors.due_day}
                hint={
                  f.values.billing_cycle === 'calendar'
                    ? '1 to 28'
                    : 'From move-in date: due on the first day'
                }
                maxLength={2}
              />
              <TextField
                label="Grace days"
                inputMode="numeric"
                value={f.values.grace_days}
                onInput={f.set('grace_days')}
                error={f.errors.grace_days}
                hint="Days after the due date before it counts as late"
                maxLength={2}
              />
              <RupeeField
                label="Late fee (once per bill)"
                value={f.values.late_fee}
                onInput={f.set('late_fee')}
                error={f.errors.late_fee}
                hint="0 for no late fee"
              />
            </div>
            <div class="grid3">
              <RupeeField
                label="Electricity per unit"
                value={f.values.unit_rate}
                onInput={f.set('unit_rate')}
                error={f.errors.unit_rate}
                hint={`For meter rooms, e.g. 100 units = ${formatRupees((parseRupees(f.values.unit_rate) || 0) * 100)}`}
              />
              <SelectField
                label="GST on bills"
                value={f.values.gst_pct}
                onChange={(x) => f.setValues((o) => ({ ...o, gst_pct: x }))}
                error={f.errors.gst_pct}
              >
                {['0', '5', '12', '18', '28'].map((x) => (
                  <option key={x} value={x}>
                    {x === '0' ? 'No GST' : `${x}%`}
                  </option>
                ))}
              </SelectField>
            </div>
          </fieldset>
        )}
        <Submit busy={f.busy}>{pg ? 'Save changes' : 'Add PG'}</Submit>
      </form>
      {pg && can(s, 'property.archive') && <ArchivePg pg={pg} />}
    </>
  );
}

/** Archive (read-only, out of the totals, history kept) or restore a PG. Owner only. */
function ArchivePg({ pg }) {
  const act = async (what) => {
    const r = await api('POST', `/properties/${pg.id}/${what}`);
    if (!r.ok) return toast(r.error, { tone: 'bad', ms: 6000 });
    await refresh();
    toast(what === 'archive' ? `${pg.name} archived` : `${pg.name} is back`);
  };
  return (
    <section class="danger-zone" aria-labelledby="archive-h">
      <h2 id="archive-h">{pg.archived ? 'This PG is archived' : 'Archive this PG'}</h2>
      {pg.archived ? (
        <>
          <p class="mut">
            Nothing can be changed in it, and it isn’t counted in All PGs. Its tenants, receipts and bills are
            all kept.
          </p>
          <button type="button" class="btn btn-outline" onClick={() => act('restore')}>
            Restore {pg.name}
          </button>
        </>
      ) : (
        <>
          <p class="mut">
            For a PG you’ve closed. Nothing is deleted: its history stays and you can restore it any time.
            Only possible when nobody stays there and no money is still open.
          </p>
          <ConfirmButton
            confirmText={`Archive ${pg.name}? Nothing can be changed in it until you restore it.`}
            yes="Archive"
            onConfirm={() => act('archive')}
          >
            Archive {pg.name}
          </ConfirmButton>
        </>
      )}
    </section>
  );
}

export function BackLink({ href, label = 'Back' }) {
  return (
    <Link href={href} class="back">
      <Icon name="chevron" size={18} class="flip" /> {label}
    </Link>
  );
}

export function NotFoundInline({ what, back }) {
  return (
    <>
      <BackLink href={back} />
      <h1 class="page-title" tabIndex={-1}>
        {what} not found
      </h1>
      <p class="lead">It may have been removed, or the link is wrong.</p>
    </>
  );
}
