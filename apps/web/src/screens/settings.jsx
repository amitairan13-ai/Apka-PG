// Settings (owner only): your PGs and your staff logins.
import { api } from '../api.js';
import {
  AmenityPicker,
  ConfirmButton,
  FormError,
  MobileField,
  PasswordField,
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
import { useLoad } from '../useLoad.js';
import { formatMobile } from './account.jsx';
import { FACILITIES } from '../rooms.js';

const ROLE_INFO = {
  manager: ['Manager', 'Everything except settings, rooms, staff and imports'],
  caretaker: ['Caretaker', 'Beds, tenants, collecting payments and the front desk'],
};

export function OwnerOnly({ title = 'Settings' }) {
  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        {title}
      </h1>
      <p class="lead">
        Only the PG owner can change settings and staff. Ask the owner if something needs changing.
      </p>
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

const lastActive = (iso) => {
  if (!iso) return 'Never signed in';
  const d = new Date(iso);
  return `Last active ${d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`;
};

export function SettingsHome() {
  const s = useSession();
  if (!can(s, 'staff.view')) return <OwnerOnly />;
  return <SettingsLists s={s} />;
}

function SettingsLists({ s }) {
  const staff = useLoad('/staff');
  const pgName = (id) => s.profile.properties.find((p) => p.id === id)?.name || '';
  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        PG, staff &amp; settings
      </h1>
      <section aria-labelledby="pgs">
        <div class="section-head">
          <h2 id="pgs">Your PGs</h2>
          <Link href="/settings/pgs/new" class="btn btn-small">
            Add PG
          </Link>
        </div>
        <ul class="menu-list">
          {s.profile.properties.map((p) => (
            <li key={p.id}>
              <Link href={`/settings/pgs/${p.id}`}>
                <Icon name="home" />
                <span class="two-line">
                  <b>{p.name}</b>
                  <small class="mut">
                    {[p.city, p.upi_id && `UPI ${p.upi_id}`].filter(Boolean).join(' · ') ||
                      'Add address and UPI ID'}
                  </small>
                </span>
                <Icon name="chevron" size={18} class="chev" />
              </Link>
            </li>
          ))}
        </ul>
      </section>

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
                <small class="mut">{currentProperty(s)?.name}. Switch PG at the top to set up another.</small>
              </span>
              <Icon name="chevron" size={18} class="chev" />
            </Link>
          </li>
        </ul>
      </section>

      <section aria-labelledby="staff">
        <div class="section-head">
          <h2 id="staff">Staff</h2>
          <Link href="/settings/staff/new" class="btn btn-small">
            Add staff
          </Link>
        </div>
        {staff.loading && !staff.data ? (
          <Loading />
        ) : staff.error ? (
          <LoadError error={staff.error} onRetry={staff.reload} />
        ) : staff.data.length === 0 ? (
          <p class="empty">
            No staff yet. Add your manager or caretaker so they can collect rent and look after tenants from
            their own phone.
          </p>
        ) : (
          <ul class="menu-list">
            {staff.data.map((u) => (
              <li key={u.id}>
                <Link href={`/settings/staff/${u.id}`}>
                  <Icon name="users" />
                  <span class="two-line">
                    <b>
                      {u.name} {!u.active && <span class="tag tag-bad">Switched off</span>}
                    </b>
                    <small class="mut">
                      {ROLE_INFO[u.role][0]} · {u.property_ids.map(pgName).join(', ')} ·{' '}
                      {lastActive(u.last_active_at)}
                    </small>
                  </span>
                  <Icon name="chevron" size={18} class="chev" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

// ── Add / edit a PG ──────────────────────────────────────────────────────
const shortPhone = (p) => (p ? p.slice(3) : '');

export function PgForm({ id }) {
  const s = useSession();
  if (!can(s, 'property.edit')) return <OwnerOnly />;
  const pg = id ? s.profile.properties.find((p) => p.id === id) : null;
  if (id && !pg) return <NotFoundInline what="PG" back="/settings" />;
  return <PgFormInner key={id || 'new'} pg={pg} />;
}

function PgFormInner({ pg }) {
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
  });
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
      <h1 class="page-title" tabIndex={-1}>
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
    </>
  );
}

// ── Add / edit staff ─────────────────────────────────────────────────────
export function StaffForm({ id }) {
  const s = useSession();
  if (!can(s, 'staff.manage')) return <OwnerOnly />;
  return id ? <StaffEdit id={id} s={s} /> : <StaffAdd s={s} />;
}

function RolePicker({ value, onChange, error }) {
  return (
    <fieldset class="field choice">
      <legend>Role</legend>
      {Object.entries(ROLE_INFO).map(([role, [label, info]]) => (
        <label class="choice-opt" key={role}>
          <input
            type="radio"
            name="role"
            value={role}
            checked={value === role}
            onChange={() => onChange(role)}
          />
          <span>
            <b>{label}</b>
            <small class="mut">{info}</small>
          </span>
        </label>
      ))}
      {error && <p class="err">{error}</p>}
    </fieldset>
  );
}

function PgPicker({ properties, value, onChange, error }) {
  const toggle = (id) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <fieldset class={`field choice${error ? ' has-error' : ''}`}>
      <legend>PGs they can open</legend>
      {properties.map((p) => (
        <label class="choice-opt" key={p.id}>
          <input type="checkbox" checked={value.includes(p.id)} onChange={() => toggle(p.id)} />
          <span>
            <b>{p.name}</b>
            {p.city && <small class="mut">{p.city}</small>}
          </span>
        </label>
      ))}
      {error && <p class="err">{error}</p>}
    </fieldset>
  );
}

function StaffAdd({ s }) {
  const props = s.profile.properties;
  const f = useForm({
    name: '',
    mobile: '',
    role: 'caretaker',
    password: '',
    property_ids: props.length === 1 ? [props[0].id] : s.propertyId ? [s.propertyId] : [],
  });
  return (
    <>
      <BackLink href="/settings" />
      <h1 class="page-title" tabIndex={-1}>
        Add staff
      </h1>
      <p class="lead">They sign in on their own phone with this mobile number and password.</p>
      <form
        ref={f.formRef}
        class="form"
        noValidate
        onSubmit={f.submit(
          (v) => api('POST', '/staff', v),
          (d) => {
            toast(`${d.name} added. Share their password with them.`);
            navigate('/settings');
          },
        )}
      >
        <FormError error={f.formError} />
        <TextField
          label="Name"
          value={f.values.name}
          onInput={f.set('name')}
          error={f.errors.name}
          maxLength={80}
        />
        <MobileField
          value={f.values.mobile}
          onInput={f.set('mobile')}
          error={f.errors.mobile}
          autoComplete="off"
        />
        <RolePicker
          value={f.values.role}
          onChange={(role) => f.setValues((o) => ({ ...o, role }))}
          error={f.errors.role}
        />
        <PgPicker
          properties={props}
          value={f.values.property_ids}
          onChange={(ids) => f.setValues((o) => ({ ...o, property_ids: ids }))}
          error={f.errors.property_ids}
        />
        <PasswordField
          label="Their password"
          value={f.values.password}
          onInput={f.set('password')}
          error={f.errors.password}
          autoComplete="new-password"
          hint="At least 8 characters. They can change it after signing in."
        />
        <Submit busy={f.busy}>Add staff</Submit>
      </form>
    </>
  );
}

function StaffEdit({ id, s }) {
  const st = useLoad(`/staff/${id}`);
  if (st.loading && !st.data) return <Loading />;
  if (st.status === 404) return <NotFoundInline what="Staff member" back="/settings" />;
  if (st.error) return <LoadError error={st.error} onRetry={st.reload} />;
  return <StaffEditInner key={st.data.id} u={st.data} s={s} reload={st.reload} />;
}

function StaffEditInner({ u, s, reload }) {
  const f = useForm({ name: u.name, role: u.role, property_ids: u.property_ids });
  const pw = useForm({ new_password: '' });
  const setActive = async (active) => {
    const r = await api('PATCH', `/staff/${u.id}`, { active });
    if (r.ok) {
      toast(active ? `${u.name} can sign in again` : `${u.name} is switched off and signed out`);
      reload();
    } else toast(r.error, { tone: 'bad' });
  };
  return (
    <>
      <BackLink href="/settings" />
      <h1 class="page-title" tabIndex={-1}>
        {u.name}
      </h1>
      <p class="lead">
        {formatMobile(u.mobile)} {!u.active && <span class="tag tag-bad">Switched off</span>}
      </p>
      <form
        ref={f.formRef}
        class="form"
        noValidate
        onSubmit={f.submit(
          (v) => api('PATCH', `/staff/${u.id}`, v),
          () => {
            toast('Saved');
            reload();
          },
        )}
      >
        <FormError error={f.formError} />
        <TextField
          label="Name"
          value={f.values.name}
          onInput={f.set('name')}
          error={f.errors.name}
          maxLength={80}
        />
        <RolePicker
          value={f.values.role}
          onChange={(role) => f.setValues((o) => ({ ...o, role }))}
          error={f.errors.role}
        />
        <PgPicker
          properties={s.profile.properties}
          value={f.values.property_ids}
          onChange={(ids) => f.setValues((o) => ({ ...o, property_ids: ids }))}
          error={f.errors.property_ids}
        />
        {f.values.role !== u.role && (
          <p class="hint">Changing the role signs them out; they sign in again.</p>
        )}
        <Submit busy={f.busy}>Save changes</Submit>
      </form>

      <h2>Reset password</h2>
      <form
        ref={pw.formRef}
        class="form"
        noValidate
        onSubmit={pw.submit(
          (v) => api('POST', `/staff/${u.id}/reset-password`, v),
          () => {
            pw.setValues({ new_password: '' });
            toast(`Password reset. ${u.name} is signed out — share the new password with them.`);
          },
        )}
      >
        <FormError error={pw.formError} />
        <PasswordField
          label="New password"
          value={pw.values.new_password}
          onInput={pw.set('new_password')}
          error={pw.errors.new_password}
          autoComplete="new-password"
        />
        <Submit busy={pw.busy}>Reset password</Submit>
      </form>

      <h2>Access</h2>
      {u.active ? (
        <ConfirmButton
          confirmText={`Switch off ${u.name}? They are signed out at once and can’t sign in until you switch them on.`}
          yes="Yes, switch off"
          onConfirm={() => setActive(false)}
        >
          Switch off this login
        </ConfirmButton>
      ) : (
        <button type="button" class="btn btn-outline" onClick={() => setActive(true)}>
          Switch on again
        </button>
      )}
    </>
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
