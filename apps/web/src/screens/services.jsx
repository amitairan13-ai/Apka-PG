// Services: set once per PG (Settings → Services, and right after sign-up), followed by every
// tenant. A tenant who differs gets an exception on their page. Bills already made never change.
import { useState } from 'preact/hooks';
import { api } from '../api.js';
import { FormError, RupeeField, Segmented, Submit, TextField, useForm } from '../forms.jsx';
import { formatRupees, parseRupees, rupeesInput } from '../money.js';
import { Link, navigate } from '../router.jsx';
import { can, currentProperty, useSession } from '../session.js';
import { toast } from '../toast.jsx';
import { useLoad } from '../useLoad.js';
import { LoadError, Loading, OwnerOnly } from './settings.jsx';

const servicesPath = (pid) => `/properties/${pid}/services`;

const MODES = {
  electricity: [
    ['meter', 'Sub-meter per room'],
    ['charged', 'Fixed per bed'],
    ['included', 'Included in rent'],
  ],
  custom: [
    ['included', 'Included in rent'],
    ['charged', 'Charged monthly'],
  ],
  other: [
    ['off', 'Not offered'],
    ['included', 'Included in rent'],
    ['charged', 'Charged monthly'],
  ],
};
const modesOf = (s) => MODES[s.key] || (s.key === 'custom' ? MODES.custom : MODES.other);

const HELP = {
  electricity: 'Rooms follow this unless a room has its own setting (Rooms & beds).',
  food: 'Meals from the PG kitchen.',
  laundry: 'Washing done by the PG.',
  parking: 'A place for a bike or car.',
  wifi: 'Internet in the PG.',
};

/** In plain words: "₹3,000 a month", "Included in rent", "Not offered"… */
export function describe(s) {
  if (s.mode === 'off') return 'Not offered';
  if (s.mode === 'included') return 'Included in rent';
  if (s.mode === 'meter') return 'By sub-meter reading, shared in the room';
  return `${formatRupees(s.amount)} ${s.key === 'electricity' ? 'per bed ' : ''}a month`;
}

// ── Settings → Services (and the welcome step after sign-up) ────────────

export function ServicesSetup({ welcome = false }) {
  const s = useSession();
  const pg = currentProperty(s);
  if (!pg) return null;
  if (!can(s, 'property.edit')) return <OwnerOnly title="Services" />;
  return <ServicesForm key={pg.id} pg={pg} welcome={welcome} />;
}

function ServicesForm({ pg, welcome }) {
  const d = useLoad(servicesPath(pg.id), { fresh: true });
  const [edits, setEdits] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  if (d.loading && !d.data) return <Loading />;
  if (d.error) return <LoadError error={d.error} onRetry={d.reload} />;
  const list = d.data.services;
  const value = (x) => ({
    mode: x.mode,
    amount: rupeesInput(x.amount || null),
    name: x.name,
    ...edits[x.id],
  });
  const change = (x, k, v) => {
    setError(null);
    setEdits((e) => ({ ...e, [x.id]: { ...value(x), ...e[x.id], [k]: v } }));
  };
  const next = () => navigate(welcome ? '/' : '/settings', { replace: welcome });

  const save = async (e) => {
    e.preventDefault();
    setError(null);
    const changed = list.filter((x) => {
      const v = value(x);
      return (
        v.mode !== x.mode ||
        (v.mode === 'charged' && parseRupees(v.amount) !== x.amount) ||
        (x.key === 'custom' && v.name.trim() !== x.name)
      );
    });
    // Check every amount first, so nothing is half saved because of a typo.
    for (const x of changed) {
      const v = value(x);
      if (v.mode === 'charged') {
        const amount = parseRupees(v.amount);
        if (!amount || Number.isNaN(amount))
          return setError({ id: x.id, message: `${x.name}: enter the amount a month, like 1500` });
      }
    }
    setBusy(true);
    try {
      for (const x of changed) {
        const v = value(x);
        const r = await api('PATCH', `${servicesPath(pg.id)}/${x.id}`, {
          mode: v.mode,
          ...(v.mode === 'charged' ? { amount: parseRupees(v.amount) } : {}),
          ...(x.key === 'custom' ? { name: v.name.trim() } : {}),
          version: x.version,
        });
        if (!r.ok) {
          setError({ id: x.id, message: `${x.name}: ${r.error}` });
          await d.reload();
          return;
        }
        setEdits((all) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== x.id)));
      }
      await d.reload();
      toast(changed.length ? 'Services saved. They count from the next bill.' : 'Nothing changed');
      if (welcome) next();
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
        Set each service once for {pg.name}. Every tenant follows it, including new ones. For a tenant who
        differs, open them and make an exception. Changes count from the next bill; bills already made stay as
        they are.
      </p>
      {welcome && (
        <p>
          <button type="button" class="link-btn" onClick={next}>
            Skip, use defaults
          </button>{' '}
          <small class="mut">(nothing offered, electricity by sub-meter; change any time in Settings)</small>
        </p>
      )}
      <form class="form" noValidate onSubmit={save}>
        {error && <FormError error={error.message} />}
        {list.map((x) => {
          const v = value(x);
          return (
            <fieldset key={x.id} class={`card service${error?.id === x.id ? ' has-error' : ''}`}>
              <legend>
                <b>{x.name}</b>
              </legend>
              {HELP[x.key] && <p class="hint">{HELP[x.key]}</p>}
              {x.key === 'custom' && (
                <TextField
                  label="Name on the bill"
                  value={v.name}
                  onInput={(e) => change(x, 'name', e.currentTarget.value)}
                  maxLength={40}
                />
              )}
              <Segmented
                legend={`How ${x.name} works`}
                name={`mode-${x.id}`}
                value={v.mode}
                onChange={(m) => change(x, 'mode', m)}
                options={modesOf(x)}
              />
              {v.mode === 'charged' && (
                <RupeeField
                  label={x.key === 'electricity' ? `${x.name} per bed, a month` : `${x.name} a month`}
                  value={v.amount}
                  onInput={(e) => change(x, 'amount', e.currentTarget.value)}
                />
              )}
              {x.exceptions > 0 && (
                <p class="hint">
                  {x.exceptions === 1 ? '1 tenant has' : `${x.exceptions} tenants have`} their own amount;
                  they keep it.
                </p>
              )}
              {x.key === 'electricity' && d.data.rooms_with_own_electricity > 0 && (
                <p class="hint">
                  {d.data.rooms_with_own_electricity} of {d.data.rooms} rooms have their own setting and keep
                  it.
                </p>
              )}
              {x.key === 'custom' && <StopService pg={pg} x={x} onDone={d.reload} />}
            </fieldset>
          );
        })}
        <Submit busy={busy}>{welcome ? 'Save and continue' : 'Save services'}</Submit>
      </form>
      <AddService pg={pg} onDone={d.reload} count={list.filter((x) => x.key === 'custom').length} />
      {!welcome && (
        <p>
          <Link href="/settings">Back to settings</Link>
        </p>
      )}
    </>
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
        <small class="mut">Housekeeping, gym, cupboard…</small>
      </p>
    );
  return (
    <form
      ref={f.formRef}
      class="form card"
      noValidate
      onSubmit={f.submit(
        (v) => {
          const amount = v.mode === 'charged' ? parseRupees(v.amount) : undefined;
          if (v.mode === 'charged' && (!amount || Number.isNaN(amount)))
            return Promise.resolve({
              ok: false,
              error: null,
              fields: { amount: 'Enter the amount a month, like 300' },
            });
          return api('POST', servicesPath(pg.id), { name: v.name.trim(), mode: v.mode, amount });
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
        placeholder="Housekeeping"
      />
      <Segmented
        legend="How it works"
        name="new-mode"
        value={f.values.mode}
        onChange={(mode) => f.setValues((o) => ({ ...o, mode }))}
        options={MODES.custom}
      />
      {f.values.mode === 'charged' && (
        <RupeeField
          label="Amount a month"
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
      <p class="mut small">
        As set for the PG, unless this tenant has their own. Changes count from the next bill.
      </p>
      <ul class="menu-list">
        {list.map((x) => {
          const own = x.exception;
          const meter = x.key === 'electricity' && x.mode !== 'charged';
          return (
            <li key={x.id} class="plain-row">
              <div class="two-line">
                <b>
                  {x.name} {own ? <span class="tag tag-own">Own amount</span> : <span class="tag">PG</span>}
                </b>
                <span>
                  {own
                    ? own.mode === 'none'
                      ? 'Doesn’t take it'
                      : `${formatRupees(own.amount)} ${x.key === 'electricity' ? 'per bed ' : ''}a month`
                    : describe(x)}
                  {own?.reason ? ` · ${own.reason}` : ''}
                </span>
                {own && <small class="mut">PG: {describe(x)}</small>}
                {canEdit && active && !meter && open !== x.id && (
                  <div class="row">
                    <button type="button" class="btn btn-outline btn-small" onClick={() => setOpen(x.id)}>
                      {own ? `Change ${x.name}` : `Make an exception for ${x.name}`}
                    </button>
                    {own && (
                      <button
                        type="button"
                        class="btn btn-ghost btn-small"
                        onClick={async () => {
                          const r = await api(
                            'DELETE',
                            `/properties/${pg.id}/tenants/${t.id}/services/${x.id}`,
                          );
                          if (!r.ok) return toast(r.error, { tone: 'bad', ms: 6000 });
                          await done(r.data.services, `${x.name}: back on the PG price`);
                        }}
                      >
                        Back to PG price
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
  const f = useForm({
    mode: own?.mode ?? 'none',
    amount: own?.mode === 'amount' ? rupeesInput(own.amount) : '',
    reason: own?.reason ?? '',
  });
  return (
    <form
      ref={f.formRef}
      class="form"
      noValidate
      onSubmit={f.submit(
        (v) => {
          const amount = v.mode === 'amount' ? parseRupees(v.amount) : undefined;
          if (v.mode === 'amount' && (!amount || Number.isNaN(amount)))
            return Promise.resolve({
              ok: false,
              error: null,
              fields: { amount: 'Enter the amount a month, like 1500' },
            });
          return api('PUT', `/properties/${pg.id}/tenants/${t.id}/services/${x.id}`, {
            mode: v.mode,
            amount,
            reason: v.reason.trim(),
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
        options={[
          ['none', 'Doesn’t take it'],
          ['amount', 'A different amount'],
        ]}
      />
      {f.values.mode === 'amount' && (
        <RupeeField
          label={x.key === 'electricity' ? 'Amount per bed, a month' : 'Amount a month'}
          value={f.values.amount}
          onInput={f.set('amount')}
          error={f.errors.amount}
        />
      )}
      <TextField
        label="Reason"
        optional
        value={f.values.reason}
        onInput={f.set('reason')}
        error={f.errors.reason}
        maxLength={200}
        placeholder="Own bike, no parking"
      />
      <div class="row">
        <Submit busy={f.busy}>Save</Submit>
        <button type="button" class="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
