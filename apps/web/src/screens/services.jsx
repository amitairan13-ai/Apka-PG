// Services (brief Part 5, 5.2a): set once per PG — right after sign-up (no amounts) and in
// Settings → Services (rates, plans, from which month) — and followed by every tenant. A tenant who
// differs gets an exception (with a reason) or, where the PG lets tenants choose, their choice.
// Bills already made never change; a change counts from a month not billed yet.
import { useState } from 'preact/hooks';
import { api } from '../api.js';
import { FormError, RupeeField, Segmented, SelectField, Submit, TextField, useForm } from '../forms.jsx';
import { formatRupees, parseRupees, rupeesInput } from '../money.js';
import { Link, navigate } from '../router.jsx';
import { can, currentProperty, useSession } from '../session.js';
import { toast } from '../toast.jsx';
import { useLoad } from '../useLoad.js';
import { LoadError, Loading, OwnerOnly } from './settings.jsx';

export const servicesPath = (pid) => `/properties/${pid}/services`;

const HELP = {
  electricity: 'Rooms follow this unless a room has its own setting (Rooms & beds).',
  food: 'Meals from the PG kitchen.',
  laundry: 'Washing done by the PG.',
  parking: 'A place for a bike or car.',
  wifi: 'Internet in the PG.',
  housekeeping: 'Room cleaning by PG staff.',
};

/** "2027-01" → "January 2027". */
export const monthLabel = (ym) =>
  new Date(`${ym}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const addMonth = (ym, n) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
/** A year of months from `from`, for "counts from" pickers. */
export const monthOptions = (from, n = 12) =>
  Array.from({ length: n }, (_, i) => addMonth(from, i)).map((m) => [m, monthLabel(m)]);

const charged = (mode) => mode === 'charged' || mode === 'optin';

/** In plain words: "₹3,000 a month", "Included in rent", "Not offered", "Rate not set yet"… */
export function describe(s) {
  if (s.mode === 'off') return 'Not offered';
  if (s.mode === 'included') return 'Included in rent';
  if (s.mode === 'meter') return 'By sub-meter reading, shared in the room';
  const who = s.mode === 'optin' ? ', for those who want it' : '';
  if (s.plans?.length)
    return `${s.plans.map((p) => `${p.name} ${formatRupees(p.amount)}`).join(' · ')} a month${who}`;
  if (!s.amount) return `Charged${who} — rate not set yet`;
  return `${formatRupees(s.amount)} ${s.key === 'electricity' ? 'per bed ' : ''}a month${who}`;
}

// ── Settings → Services (and the welcome step after sign-up) ────────────

export function ServicesSetup({ welcome = false }) {
  const s = useSession();
  const pg = currentProperty(s);
  if (!pg) return null;
  if (!can(s, 'property.edit')) return <OwnerOnly title="Services" />;
  return <ServicesForm key={pg.id} pg={pg} welcome={welcome} />;
}

/** The form's value for one service. "kind" is what the owner picks first; "who" splits charged. */
function startValue(x) {
  return {
    kind: charged(x.mode) ? 'charged' : x.mode,
    who: x.mode === 'optin' ? 'optin' : 'charged',
    amount: rupeesInput(x.amount || null),
    plansOn: x.plans.length > 0,
    plans: x.plans.length
      ? x.plans.map((p) => ({ name: p.name, amount: rupeesInput(p.amount) }))
      : [
          { name: 'Veg', amount: '' },
          { name: 'Non-veg', amount: '' },
        ],
    defaultPlan: x.default_plan ? (x.plans.find((p) => p.code === x.default_plan)?.name ?? '') : 'Veg',
    optIn: x.default_opt_in,
    name: x.name,
  };
}

/** The request body for one service, or { error }. */
function bodyOf(x, v, welcome) {
  const out = { mode: v.kind !== 'charged' ? v.kind : x.key === 'electricity' ? 'charged' : v.who };
  if (x.key === 'custom') out.name = v.name.trim();
  if (out.mode === 'charged' || out.mode === 'optin') {
    if (x.key === 'food' && v.plansOn && !welcome) {
      const plans = v.plans.filter((p) => p.name.trim() || p.amount.trim());
      if (plans.length < 2) return { error: `${x.name}: add at least two plans, or switch plans off` };
      const list = [];
      for (const p of plans) {
        const amount = parseRupees(p.amount);
        if (!p.name.trim()) return { error: `${x.name}: give every plan a name` };
        if (amount === null || Number.isNaN(amount))
          return { error: `${x.name}: enter ${p.name}’s amount a month` };
        list.push({ name: p.name.trim(), amount });
      }
      out.plans = list;
      out.default_plan = v.defaultPlan || list[0].name;
    } else if (!welcome || x.key === 'electricity') {
      const amount = parseRupees(v.amount);
      if (Number.isNaN(amount)) return { error: `${x.name}: the amount should be like 1500` };
      if (x.key === 'electricity' && !amount)
        return { error: `${x.name}: enter the amount per bed a month, like 500` };
      if (amount) out.amount = amount;
    }
    if (out.mode === 'optin') out.default_opt_in = v.optIn;
  }
  return { body: out };
}

/** Did the owner change this service? */
function changedFrom(x, body) {
  if (body.mode !== x.mode) return true;
  if (body.name !== undefined && body.name !== x.name) return true;
  if (!charged(body.mode)) return false;
  if (body.mode === 'optin' && body.default_opt_in !== x.default_opt_in) return true;
  const was = x.plans.map(({ name, amount }) => ({ name, amount }));
  if (JSON.stringify(body.plans || []) !== JSON.stringify(was)) return true;
  if (body.plans) return body.default_plan !== x.plans.find((p) => p.code === x.default_plan)?.name;
  return (body.amount ?? 0) !== x.amount;
}

function ServicesForm({ pg, welcome }) {
  const d = useLoad(servicesPath(pg.id), { fresh: true });
  const [edits, setEdits] = useState({});
  const [from, setFrom] = useState(null);
  const [review, setReview] = useState(null); // [{ x, body, message }] waiting for "Save"
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  if (d.loading && !d.data) return <Loading />;
  if (d.error) return <LoadError error={d.error} onRetry={d.reload} />;
  const list = d.data.services;
  const month = from ?? d.data.first_open_month;
  const value = (x) => ({ ...startValue(x), ...edits[x.id] });
  const change = (x, k, val) => {
    setError(null);
    setReview(null);
    setEdits((e) => ({ ...e, [x.id]: { ...value(x), ...e[x.id], [k]: val } }));
  };
  const next = () => navigate(welcome ? '/' : '/settings', { replace: welcome });

  const collect = () => {
    const out = [];
    for (const x of list) {
      const r = bodyOf(x, value(x), welcome);
      if (r.error) return { error: { id: x.id, message: r.error } };
      if (changedFrom(x, r.body)) out.push({ x, body: r.body });
    }
    return { changes: out };
  };

  const save = async (changes) => {
    setBusy(true);
    try {
      for (const { x, body } of changes) {
        const r = await api('PATCH', `${servicesPath(pg.id)}/${x.id}`, {
          ...body,
          ...(x.key !== 'electricity' && !welcome ? { from_month: month } : {}),
          version: x.version,
        });
        if (!r.ok) {
          setError({ id: x.id, message: `${x.name}: ${r.error}` });
          setReview(null);
          await d.reload();
          return;
        }
        setEdits((all) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== x.id)));
      }
      setReview(null);
      await d.reload();
      toast(changes.length ? 'Services saved' : 'Nothing changed');
      if (welcome) next();
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    const c = collect();
    if (c.error) return setError(c.error);
    if (welcome || !c.changes.length) return save(c.changes);
    // 5.2a: show what the change does before saving.
    setBusy(true);
    try {
      const out = [];
      for (const ch of c.changes) {
        const r = await api('POST', `${servicesPath(pg.id)}/${ch.x.id}/preview`, {
          ...ch.body,
          name: undefined,
          ...(ch.x.key !== 'electricity' ? { from_month: month } : {}),
        });
        if (!r.ok) return setError({ id: ch.x.id, message: `${ch.x.name}: ${r.error}` });
        out.push({ ...ch, message: r.data.message });
      }
      setReview(out);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        {welcome ? 'What does your PG offer?' : 'Services'}
      </h1>
      <p class="lead">
        {welcome
          ? `Set each service once for ${pg.name}. Every tenant gets it automatically. No amounts now: set rates later in Settings → Services.`
          : `Set each service once for ${pg.name}. Every tenant follows it, including new ones. For a tenant who differs, open them and make an exception. Bills already made stay as they are.`}
      </p>
      {welcome && (
        <p>
          <button type="button" class="link-btn" onClick={next}>
            Skip, use defaults
          </button>{' '}
          <small class="mut">
            (nothing offered, electricity included in rent; change any time in Settings)
          </small>
        </p>
      )}
      <form class="form" noValidate onSubmit={submit}>
        {error && <FormError error={error.message} />}
        {!welcome && (
          <SelectField
            label="Changes count from"
            value={month}
            onChange={(m) => (setFrom(m), setReview(null))}
            hint="The first month not billed yet, or later. Electricity changes count from the next bill made."
          >
            {monthOptions(d.data.first_open_month).map(([m, label]) => (
              <option key={m} value={m}>
                {label}
              </option>
            ))}
          </SelectField>
        )}
        {list.map((x) => (
          <ServiceCard
            key={x.id}
            pg={pg}
            x={x}
            v={value(x)}
            change={(k, val) => change(x, k, val)}
            welcome={welcome}
            hasError={error?.id === x.id}
            data={d.data}
            reload={d.reload}
          />
        ))}
        {review ? (
          <div class="card review" role="status">
            <h2>Before you save</h2>
            <ul>
              {review.map((r) => (
                <li key={r.x.id}>
                  <b>{r.x.name}:</b> {r.message}
                </li>
              ))}
            </ul>
            <div class="row">
              <button type="button" class="btn" disabled={busy} onClick={() => save(review)}>
                {busy ? 'Saving…' : 'Save these changes'}
              </button>
              <button type="button" class="btn btn-ghost" onClick={() => setReview(null)}>
                Back
              </button>
            </div>
          </div>
        ) : (
          <Submit busy={busy} busyText={welcome ? 'Saving…' : 'Checking…'}>
            {welcome ? 'Save and continue' : 'Review and save'}
          </Submit>
        )}
      </form>
      {!welcome && (
        <>
          <AddService pg={pg} onDone={d.reload} count={list.filter((x) => x.key === 'custom').length} />
          <Exceptions pg={pg} />
          <p>
            <Link href="/settings">Back to settings</Link>
          </p>
        </>
      )}
    </>
  );
}

function ServiceCard({ pg, x, v, change, welcome, hasError, data, reload }) {
  const elec = x.key === 'electricity';
  const kinds = elec
    ? [
        ['included', 'Included in rent'],
        ['meter', 'Sub-meter per room'],
        ['charged', 'Fixed per bed'],
      ]
    : x.key === 'custom'
      ? [
          ['included', welcome ? 'Free (in rent)' : 'Included in rent'],
          ['charged', 'Charged'],
        ]
      : [
          ['off', 'Not offered'],
          ['included', welcome ? 'Free (in rent)' : 'Included in rent'],
          ['charged', 'Charged'],
        ];
  const isCharged = v.kind === 'charged';
  const showRate = isCharged && (!welcome || elec);
  return (
    <fieldset class={`card service${hasError ? ' has-error' : ''}`}>
      <legend>
        <b>{x.name}</b>
        {!x.rate_set && <span class="tag tag-warn">Rate not set</span>}
      </legend>
      {HELP[x.key] && <p class="hint">{HELP[x.key]}</p>}
      {x.key === 'custom' && !welcome && (
        <TextField
          label="Name on the bill"
          value={v.name}
          onInput={(e) => change('name', e.currentTarget.value)}
          maxLength={40}
        />
      )}
      <Segmented
        legend={`How ${x.name} works`}
        name={`kind-${x.id}`}
        value={v.kind}
        onChange={(k) => change('kind', k)}
        options={kinds}
      />
      {isCharged && !elec && (
        <Segmented
          legend="Who pays"
          name={`who-${x.id}`}
          value={v.who}
          onChange={(k) => change('who', k)}
          options={[
            ['charged', 'Everyone'],
            ['optin', 'Only those who want it'],
          ]}
        />
      )}
      {isCharged && !elec && v.who === 'optin' && (
        <label class="check">
          <input
            type="checkbox"
            checked={v.optIn}
            onChange={(e) => change('optIn', e.currentTarget.checked)}
          />
          <span>Ticked for new tenants (they can say no at move-in)</span>
        </label>
      )}
      {showRate && x.key === 'food' && (
        <label class="check">
          <input
            type="checkbox"
            checked={v.plansOn}
            onChange={(e) => change('plansOn', e.currentTarget.checked)}
          />
          <span>Different plans (like veg / non-veg)</span>
        </label>
      )}
      {showRate && x.key === 'food' && v.plansOn ? (
        <PlanRows v={v} change={change} />
      ) : (
        showRate && (
          <RupeeField
            label={elec ? `${x.name} per bed, a month` : `${x.name} a month`}
            optional={!elec}
            hint={elec ? undefined : 'Leave empty to set it later. Bills wait until it is set.'}
            value={v.amount}
            onInput={(e) => change('amount', e.currentTarget.value)}
          />
        )
      )}
      {welcome && isCharged && !elec && <p class="hint">Set the rate later in Settings → Services.</p>}
      {!welcome && x.takers !== null && (
        <p class="hint">
          {x.takers === 1 ? '1 current tenant takes it' : `${x.takers} current tenants take it`}.{' '}
          <Link href="/tenants?select=1">Turn it on or off for several tenants</Link>
        </p>
      )}
      {!welcome && x.exceptions > 0 && (
        <p class="hint">
          {x.exceptions === 1 ? '1 tenant has an exception' : `${x.exceptions} tenants have exceptions`}; they
          keep it.
        </p>
      )}
      {elec && data.rooms_with_own_electricity > 0 && (
        <p class="hint">
          {data.rooms_with_own_electricity} of {data.rooms} rooms have their own setting and keep it.
        </p>
      )}
      {!welcome && x.upcoming.length > 0 && <Upcoming pg={pg} x={x} reload={reload} />}
      {x.key === 'custom' && !welcome && <StopService pg={pg} x={x} onDone={reload} />}
    </fieldset>
  );
}

function PlanRows({ v, change }) {
  const set = (i, k, val) =>
    change(
      'plans',
      v.plans.map((p, j) => (j === i ? { ...p, [k]: val } : p)),
    );
  return (
    <div class="plans">
      {v.plans.map((p, i) => (
        <div class="row plan-row" key={i}>
          <TextField
            label={`Plan ${i + 1}`}
            value={p.name}
            maxLength={30}
            onInput={(e) => set(i, 'name', e.currentTarget.value)}
          />
          <RupeeField
            label="A month"
            value={p.amount}
            onInput={(e) => set(i, 'amount', e.currentTarget.value)}
          />
        </div>
      ))}
      {v.plans.length < 5 && (
        <button
          type="button"
          class="link-btn"
          onClick={() => change('plans', [...v.plans, { name: '', amount: '' }])}
        >
          Add a plan
        </button>
      )}
      <SelectField
        label="New tenants get"
        value={v.defaultPlan}
        onChange={(val) => change('defaultPlan', val)}
      >
        {v.plans
          .filter((p) => p.name.trim())
          .map((p) => (
            <option key={p.name} value={p.name.trim()}>
              {p.name}
            </option>
          ))}
      </SelectField>
    </div>
  );
}

function Upcoming({ pg, x, reload }) {
  return (
    <ul class="upcoming">
      {x.upcoming.map((u) => (
        <li key={u.id}>
          From {monthLabel(u.from_month)}: {describe({ ...u, key: x.key })}{' '}
          <button
            type="button"
            class="link-btn"
            onClick={async () => {
              const r = await api('DELETE', `${servicesPath(pg.id)}/${x.id}/changes/${u.id}`);
              if (!r.ok) return toast(r.error, { tone: 'bad', ms: 8000 });
              await reload();
              toast('That change is cancelled');
            }}
          >
            Cancel this change
          </button>
        </li>
      ))}
    </ul>
  );
}

function StopService({ pg, x, onDone }) {
  return (
    <button
      type="button"
      class="btn btn-ghost btn-small"
      onClick={async () => {
        if (!window.confirm(`Stop ${x.name}? It leaves the next bills; bills already made keep it.`)) return;
        const r = await api('POST', `${servicesPath(pg.id)}/${x.id}/stop`);
        if (!r.ok) return toast(r.error, { tone: 'bad', ms: 8000 });
        await onDone();
        toast(`${x.name} stopped`);
      }}
    >
      Stop this service
    </button>
  );
}

function AddService({ pg, onDone, count }) {
  const [open, setOpen] = useState(false);
  const f = useForm({ name: '', mode: 'charged', amount: '' });
  if (count >= 10) return null;
  if (!open)
    return (
      <p>
        <button type="button" class="btn btn-outline btn-small" onClick={() => setOpen(true)}>
          Add a service of your own
        </button>{' '}
        <small class="mut">Gym, cupboard, AC charge…</small>
      </p>
    );
  return (
    <form
      ref={f.formRef}
      class="form card"
      noValidate
      onSubmit={f.submit(
        (v) => {
          const amount = charged(v.mode) ? parseRupees(v.amount) : null;
          if (Number.isNaN(amount))
            return Promise.resolve({ ok: false, error: null, fields: { amount: 'Like 300' } });
          return api('POST', servicesPath(pg.id), {
            name: v.name.trim(),
            mode: v.mode,
            ...(amount ? { amount } : {}),
          });
        },
        async (x) => {
          setOpen(false);
          f.setValues({ name: '', mode: 'charged', amount: '' });
          await onDone();
          toast(`${x.name} added for every tenant`);
        },
      )}
    >
      <h2>A service of your own</h2>
      <FormError error={f.formError} />
      <TextField
        label="Name on the bill"
        value={f.values.name}
        onInput={f.set('name')}
        error={f.errors.name}
        maxLength={40}
        placeholder="Gym"
      />
      <Segmented
        legend="How it works"
        name="new-mode"
        value={f.values.mode}
        onChange={(mode) => f.setValues((o) => ({ ...o, mode }))}
        options={[
          ['included', 'Included in rent'],
          ['charged', 'Charged to everyone'],
          ['optin', 'Only those who want it'],
        ]}
      />
      {charged(f.values.mode) && (
        <RupeeField
          label="Amount a month"
          optional
          value={f.values.amount}
          onInput={f.set('amount')}
          error={f.errors.amount}
        />
      )}
      <div class="row">
        <Submit busy={f.busy}>Add service</Submit>
        <button type="button" class="btn btn-ghost" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Settings → Services → "Tenants with exceptions" (5.2a). */
function Exceptions({ pg }) {
  const d = useLoad(`${servicesPath(pg.id)}/exceptions`, { fresh: true });
  if (d.loading && !d.data) return null;
  if (d.error) return <LoadError error={d.error} onRetry={d.reload} />;
  const list = d.data.exceptions;
  return (
    <section aria-labelledby="exc-h" class="card">
      <h2 id="exc-h">Tenants with exceptions</h2>
      {list.length === 0 ? (
        <p class="mut">Nobody. Every current tenant follows the PG.</p>
      ) : (
        <ul class="menu-list">
          {list.map((x) => (
            <li key={x.id}>
              <Link href={`/tenants/${x.tenant.id}`}>
                <span class="two-line">
                  <b>
                    {x.tenant.name} <span class="tag tag-own">Exception</span>
                  </b>
                  <small class="mut">
                    {x.service.name}: {exceptionWords(x)}
                    {x.reason ? ` · ${x.reason}` : ''}
                    {x.from_month ? ` · from ${monthLabel(x.from_month)}` : ''}
                    {x.to_month ? ` to ${monthLabel(x.to_month)}` : ''}
                  </small>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const exceptionWords = (x, perBed = false) =>
  x.mode === 'none'
    ? 'doesn’t take it'
    : x.mode === 'plan'
      ? `${x.plan} plan`
      : x.mode === 'optin'
        ? 'takes it'
        : `${formatRupees(x.amount)} ${perBed ? 'per bed ' : ''}a month`;

// ── A tenant's services (on the tenant's page) ──────────────────────────

export function TenantServices({ pg, t, canEdit, onChange }) {
  const [list, setList] = useState(t.services);
  const [open, setOpen] = useState(null);
  const active = t.status === 'active';
  if (!list.length) return null;
  const done = async (services, message) => {
    setList(services);
    setOpen(null);
    toast(message);
    await onChange?.();
  };
  return (
    <section aria-labelledby="svc-h">
      <h2 id="svc-h">Services</h2>
      <p class="mut small">As set for the PG, unless this tenant has an exception or their own choice.</p>
      <ul class="menu-list">
        {list.map((x) => {
          const own = x.exception;
          const elec = x.key === 'electricity';
          const fixedOnly = elec && x.mode !== 'charged';
          const chooses = x.mode === 'optin';
          const tag = x.is_exception ? (
            <span class="tag tag-own">Exception</span>
          ) : chooses ? (
            <span class="tag">{x.take ? 'Takes it' : 'Not taken'}</span>
          ) : (
            <span class="tag">PG</span>
          );
          const what = elec
            ? own
              ? exceptionWords(own, true)
              : describe(x)
            : !x.take
              ? x.why === 'not chosen'
                ? 'Not taken'
                : x.why === 'not offered'
                  ? 'Not offered now'
                  : 'Doesn’t take it'
              : x.mode === 'included' && !own
                ? 'Included in rent'
                : `${x.plan ? `${x.plan}, ` : ''}${x.monthly ? `${formatRupees(x.monthly)} a month` : 'rate not set yet'}`;
          return (
            <li key={x.id} class="plain-row">
              <div class="two-line">
                <b>
                  {x.name} {tag}
                </b>
                <span>
                  {what}
                  {own?.reason && x.is_exception ? ` · ${own.reason}` : ''}
                </span>
                {(x.is_exception || chooses) && <small class="mut">PG: {describe(x)}</small>}
                {x.later.map((l) => (
                  <small class="mut" key={l.id}>
                    From {monthLabel(l.from_month)}: {exceptionWords(l, elec)}
                    {l.reason ? ` · ${l.reason}` : ''}
                  </small>
                ))}
                {canEdit && active && !fixedOnly && open !== x.id && (
                  <div class="row">
                    <button type="button" class="btn btn-outline btn-small" onClick={() => setOpen(x.id)}>
                      {chooses
                        ? `Change ${x.name}`
                        : own
                          ? `Change ${x.name}`
                          : `Make an exception for ${x.name}`}
                    </button>
                    {own && !chooses && (
                      <button
                        type="button"
                        class="btn btn-ghost btn-small"
                        onClick={async () => {
                          const r = await api(
                            'DELETE',
                            `/properties/${pg.id}/tenants/${t.id}/services/${x.id}`,
                          );
                          if (!r.ok) return toast(r.error, { tone: 'bad', ms: 6000 });
                          await done(
                            r.data.services,
                            `${x.name}: back on the PG setting from ${monthLabel(x.open_month)}`,
                          );
                        }}
                      >
                        Back to PG setting
                      </button>
                    )}
                  </div>
                )}
                {open === x.id && (
                  <ExceptionForm
                    pg={pg}
                    t={t}
                    x={x}
                    onCancel={() => setOpen(null)}
                    onSaved={(services) => done(services, `${x.name} saved for ${t.name}`)}
                  />
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ExceptionForm({ pg, t, x, onCancel, onSaved }) {
  const own = x.exception;
  const chooses = x.mode === 'optin';
  const elec = x.key === 'electricity';
  const options = chooses
    ? [
        ['optin', 'Takes it'],
        ['none', 'Doesn’t take it'],
        ['amount', 'Takes it, a different amount'],
      ]
    : [
        ['none', 'Doesn’t take it'],
        ['amount', 'A different amount'],
        ...(x.plans.length ? [['plan', 'Another plan']] : []),
      ];
  const f = useForm({
    mode: own?.mode ?? (chooses ? (x.take ? 'none' : 'optin') : 'none'),
    amount: own?.mode === 'amount' ? rupeesInput(own.amount) : '',
    plan: own?.plan ?? x.plans.find((p) => p.code !== x.default_plan)?.code ?? '',
    reason: own && !['Tenant’s choice', 'Chosen at move-in'].includes(own.reason) ? own.reason : '',
    from: x.open_month,
  });
  const needsReason = f.values.mode === 'amount' || (f.values.mode === 'none' && !chooses);
  return (
    <form
      ref={f.formRef}
      class="form"
      noValidate
      onSubmit={f.submit(
        (v) => {
          const amount = v.mode === 'amount' ? parseRupees(v.amount) : undefined;
          const fields = {};
          if (v.mode === 'amount' && (!amount || Number.isNaN(amount)))
            fields.amount = 'Enter the amount a month, like 1500';
          if (needsReason && !v.reason.trim()) fields.reason = 'Give a reason, like “eats outside”';
          if (Object.keys(fields).length) return Promise.resolve({ ok: false, error: null, fields });
          return api('PUT', `/properties/${pg.id}/tenants/${t.id}/services/${x.id}`, {
            mode: v.mode,
            amount,
            ...(v.mode === 'plan' ? { plan: v.plan } : {}),
            reason: v.reason.trim(),
            ...(elec ? {} : { from_month: v.from }),
          });
        },
        (data) => onSaved(data.services),
      )}
    >
      <FormError error={f.formError} />
      <Segmented
        legend={`${x.name} for ${t.name}`}
        name={`exc-${x.id}`}
        value={f.values.mode}
        onChange={(mode) => f.setValues((o) => ({ ...o, mode }))}
        options={options}
      />
      {f.values.mode === 'amount' && (
        <RupeeField
          label={elec ? 'Amount per bed, a month' : 'Amount a month'}
          value={f.values.amount}
          onInput={f.set('amount')}
          error={f.errors.amount}
        />
      )}
      {f.values.mode === 'plan' && (
        <SelectField
          label="Plan"
          value={f.values.plan}
          onChange={(plan) => f.setValues((o) => ({ ...o, plan }))}
        >
          {x.plans.map((p) => (
            <option key={p.code} value={p.code}>
              {p.name} — {formatRupees(p.amount)} a month
            </option>
          ))}
        </SelectField>
      )}
      <TextField
        label="Reason"
        optional={!needsReason}
        value={f.values.reason}
        onInput={f.set('reason')}
        error={f.errors.reason}
        maxLength={200}
        placeholder={x.key === 'parking' ? 'No vehicle' : 'Eats outside'}
      />
      {!elec && (
        <SelectField
          label="From"
          value={f.values.from}
          onChange={(from) => f.setValues((o) => ({ ...o, from }))}
          hint="Bills already made stay as they are."
        >
          {monthOptions(x.open_month).map(([m, label]) => (
            <option key={m} value={m}>
              {label}
            </option>
          ))}
        </SelectField>
      )}
      <div class="row">
        <Submit busy={f.busy}>Save</Submit>
        <button type="button" class="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// ── At move-in: services the tenant chooses (on the "Add tenant" form) ─────

/** What a new tenant gets; for "tenant chooses" services a tick, for food plans a choice. */
export function MoveInServices({ services, choices, setChoices }) {
  const list = (services || []).filter((x) => x.key !== 'electricity' && x.mode !== 'off');
  if (!list.length) return null;
  const pick = (id, k, val) => setChoices((c) => ({ ...c, [id]: { ...c[id], [k]: val } }));
  return (
    <fieldset class="field">
      <legend>Services</legend>
      <ul class="plain-list">
        {list.map((x) => {
          const c = choices[x.id] || {};
          const take = c.take ?? x.default_opt_in;
          return (
            <li key={x.id}>
              {x.mode === 'optin' ? (
                <label class="check">
                  <input
                    type="checkbox"
                    checked={take}
                    onChange={(e) => pick(x.id, 'take', e.currentTarget.checked)}
                  />
                  <span>
                    {x.name} — {describe({ ...x, mode: 'charged' })}
                  </span>
                </label>
              ) : (
                <span>
                  {x.name}: {describe(x)}
                </span>
              )}
              {x.plans.length > 0 && (x.mode !== 'optin' || take) && (
                <SelectField
                  label={`${x.name} plan`}
                  value={c.plan ?? x.default_plan}
                  onChange={(plan) => pick(x.id, 'plan', plan)}
                >
                  {x.plans.map((p) => (
                    <option key={p.code} value={p.code}>
                      {p.name} — {formatRupees(p.amount)} a month
                    </option>
                  ))}
                </SelectField>
              )}
            </li>
          );
        })}
      </ul>
      <p class="hint">
        Everything else follows the PG (Settings → Services). Exceptions: on the tenant’s page after saving.
      </p>
    </fieldset>
  );
}

/** The choices to send with a new tenant: only "tenant chooses" answers and plan picks. */
export function moveInBody(services, choices) {
  const out = [];
  for (const x of services || []) {
    const c = choices[x.id];
    if (x.mode === 'optin')
      out.push({ service_id: x.id, take: c?.take ?? x.default_opt_in, ...(c?.plan ? { plan: c.plan } : {}) });
    else if (c?.plan && x.plans.length && c.plan !== x.default_plan)
      out.push({ service_id: x.id, plan: c.plan });
  }
  return out;
}
