// The founder panel at /founder: Apka PG's own view of every customer. Its own sign-in (not a
// customer login). Customers' teams are shown; tenants only as counts, never their details.
// Every change is logged. Passwords are never shown: a new one can be set.
import { useState } from 'preact/hooks';
import { api } from '../api.js';
import { toCsv } from '../csv.js';
import {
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
import { Logo } from '../icons.jsx';
import { formatRupees, parseRupees, rupeesInput } from '../money.js';
import { Link, navigate } from '../router.jsx';
import { formatDate, todayIndia } from '../tenants.js';
import { toast, Toasts } from '../toast.jsx';
import { useLoad } from '../useLoad.js';
import { formatMobile } from './account.jsx';
import { lastActive, LoadError, Loading } from './settings.jsx';

const PLAN = {
  trial: ['Trial', ''],
  paying: ['Paying', 'tag-ok'],
  paused: ['Paused', 'tag-bad'],
};
const day = (iso) =>
  iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';

function PlanTag({ a }) {
  const [label, cls] = PLAN[a.plan];
  return (
    <span class={`tag ${a.trial_over ? 'tag-bad' : cls}`}>
      {a.plan === 'trial' ? (a.trial_over ? 'Trial over' : `Trial · ${a.trial_days_left} days left`) : label}
    </span>
  );
}

const PAID = { ok: ['Paid', 'tag-ok'], due_soon: ['Due soon', ''], overdue: ['Overdue', 'tag-bad'] };
function PaidTag({ a }) {
  if (!a.paid_status) return null;
  const [label, cls] = PAID[a.paid_status];
  return <span class={`tag ${cls}`}>{`${label} · until ${formatDate(a.paid_until)}`}</span>;
}

function Kpis({ items }) {
  return (
    <dl class="kpis">
      {items.map(([k, v]) => (
        <div class="kpi" key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const TABS = [
  ['/founder', 'Customers'],
  ['/founder/people', 'People'],
  ['/founder/notices', 'Notices'],
  ['/founder/problems', 'Problems'],
];

function FounderTabs({ path }) {
  const here = (href) =>
    href === '/founder' ? path === '/founder' || path.startsWith('/founder/accounts') : path.startsWith(href);
  return (
    <nav class="founder-tabs" aria-label="Founder panel">
      {TABS.map(([href, label]) => (
        <Link
          key={href}
          href={href}
          class={`chip pick${here(href) ? ' on' : ''}`}
          aria-current={here(href) ? 'page' : undefined}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

export function FounderApp({ path }) {
  const me = useLoad('/founder/me');
  const [, bump] = useState(0);
  const m = path.match(/^\/founder\/accounts\/([0-9a-f-]{36})$/);
  let body;
  if (me.loading && !me.data) body = <Loading />;
  else if (me.status === 401) body = <FounderSignIn onIn={() => (me.reload(), bump((n) => n + 1))} />;
  else if (me.error) body = <LoadError error={me.error} onRetry={me.reload} />;
  else
    body = (
      <>
        <FounderTabs path={path} />
        {m ? (
          <AccountPage id={m[1]} />
        ) : path.startsWith('/founder/problems') ? (
          <Problems />
        ) : path.startsWith('/founder/people') ? (
          <People />
        ) : path.startsWith('/founder/notices') ? (
          <Notices />
        ) : (
          <Accounts />
        )}
      </>
    );
  return (
    <div class="app founder">
      <header class="top">
        <div class="top-row">
          <Link href="/founder" class="brand">
            <Logo />
            <span class="brand-name">Apka PG · Founder</span>
          </Link>
          {me.data && (
            <button
              type="button"
              class="btn btn-ghost btn-small"
              onClick={async () => {
                await api('POST', '/founder/logout');
                me.reload();
              }}
            >
              Sign out
            </button>
          )}
        </div>
      </header>
      <main id="main" class="content founder-main">
        {body}
      </main>
      <Toasts />
    </div>
  );
}

function FounderSignIn({ onIn }) {
  const f = useForm({ mobile: '', password: '' });
  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        Founder sign-in
      </h1>
      <p class="lead">For the Apka PG team only. Customers sign in on the normal page.</p>
      <form
        ref={f.formRef}
        class="form"
        noValidate
        onSubmit={f.submit((v) => api('POST', '/founder/login', v), onIn)}
      >
        <FormError error={f.formError} />
        <MobileField
          value={f.values.mobile}
          onInput={f.set('mobile')}
          error={f.errors.mobile}
          autoComplete="username"
        />
        <PasswordField
          value={f.values.password}
          onInput={f.set('password')}
          error={f.errors.password}
          autoComplete="current-password"
        />
        <Submit busy={f.busy} busyText="Signing in…">
          Sign in
        </Submit>
      </form>
    </>
  );
}

// ── Customers ──────────────────────────────────────────────────────────────

const FILTERS = [
  ['all', 'All'],
  ['trial', 'Trial'],
  ['trial_over', 'Trial over'],
  ['paying', 'Paying'],
  ['overdue', 'Overdue'],
  ['paused', 'Paused'],
];
const SORTS = [
  ['new', 'Newest'],
  ['seen', 'Last seen'],
  ['occupancy', 'Occupancy'],
  ['beds', 'Beds'],
];
const matches = (a, filter) =>
  filter === 'all' ||
  (filter === 'trial_over'
    ? a.trial_over
    : filter === 'overdue'
      ? a.paid_status === 'overdue'
      : a.plan === filter);

function download(name, rows) {
  const url = URL.createObjectURL(new Blob(['﻿' + toCsv(rows)], { type: 'text/csv' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportCustomers(list) {
  download(`apka-pg-customers-${todayIndia()}.csv`, [
    [
      'Business',
      'Owner',
      'Mobile',
      'City',
      'Plan',
      'Paid until',
      'Price per month (Rs)',
      'PGs',
      'Beds',
      'Tenants',
      'Occupancy %',
      'Team',
      'Joined',
      'Last seen',
    ],
    ...list.map((a) => [
      a.business_name,
      a.owner_name,
      a.owner_mobile,
      a.city || '',
      a.plan,
      a.paid_until || '',
      a.price_per_month === null ? '' : a.price_per_month / 100,
      a.pgs,
      a.beds,
      a.tenants,
      a.occupancy,
      a.team,
      day(a.created_at),
      day(a.last_seen_at),
    ]),
  ]);
}

function Chips({ label, items, value, onChange }) {
  return (
    <div class="sort-chips" role="radiogroup" aria-label={label}>
      {items.map(([k, text]) => (
        <button
          type="button"
          key={k}
          role="radio"
          aria-checked={value === k}
          class={`chip pick${value === k ? ' on' : ''}`}
          onClick={() => onChange(k)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function Accounts() {
  const d = useLoad('/founder/accounts');
  const pr = useLoad('/founder/problems');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('new');
  const [q, setQ] = useState('');
  if (d.loading && !d.data) return <Loading />;
  if (d.error) return <LoadError error={d.error} onRetry={d.reload} />;
  const t = d.data.totals;
  const text = q.trim().toLowerCase();
  const digits = text.replace(/\D/g, '');
  const seen = (a) => (a.last_seen_at ? new Date(a.last_seen_at).getTime() : 0);
  const list = d.data.accounts
    .filter(
      (a) =>
        matches(a, filter) &&
        (!text ||
          a.business_name.toLowerCase().includes(text) ||
          a.owner_name.toLowerCase().includes(text) ||
          (digits.length >= 3 && a.owner_mobile.includes(digits)) ||
          (a.city || '').toLowerCase().includes(text)),
    )
    .sort((x, y) =>
      sort === 'seen'
        ? seen(y) - seen(x)
        : sort === 'occupancy'
          ? y.occupancy - x.occupancy
          : sort === 'beds'
            ? y.beds - x.beds
            : new Date(y.created_at) - new Date(x.created_at),
    );
  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        Customers
      </h1>
      {pr.data && (
        <p>
          <Link href="/founder/problems" class={pr.data.open ? 'due-text' : ''}>
            {pr.data.open
              ? `${pr.data.open} problem${pr.data.open > 1 ? 's' : ''} to look at`
              : 'Problems: none open'}
          </Link>
        </p>
      )}
      <Kpis
        items={[
          ['Customers', t.accounts],
          ['Paying', t.paying],
          ['Monthly income', formatRupees(t.mrr)],
          ['On trial', t.trial],
          ['Trial over', t.trial_over],
          ['Payment overdue', t.overdue],
          ['Paused', t.paused],
          ['Active in last 7 days', t.active_7d],
          ['New in last 30 days', t.new_30d],
          ['PGs', t.pgs],
          ['Beds', t.beds],
          ['Tenants', t.tenants],
          ['Occupancy', `${t.beds ? Math.round((t.tenants / t.beds) * 100) : 0}%`],
        ]}
      />
      <div class="field">
        <label for="fq">Search</label>
        <input
          id="fq"
          class="input"
          type="search"
          value={q}
          onInput={(e) => setQ(e.currentTarget.value)}
          placeholder="Business, owner, mobile or city"
        />
      </div>
      <Chips label="Show" items={FILTERS} value={filter} onChange={setFilter} />
      <div class="section-head">
        <Chips label="Sort by" items={SORTS} value={sort} onChange={setSort} />
        <button type="button" class="btn btn-outline btn-small" onClick={() => exportCustomers(list)}>
          Download list (Excel)
        </button>
      </div>
      <ul class="menu-list">
        {list.length === 0 && <li class="empty">No customers here</li>}
        {list.map((a) => (
          <li key={a.id}>
            <Link href={`/founder/accounts/${a.id}`}>
              <span class="two-line">
                <b>
                  {a.business_name} <PlanTag a={a} /> <PaidTag a={a} />
                </b>
                <small class="mut">
                  {a.owner_name} · {formatMobile(a.owner_mobile)}
                  {a.city ? ` · ${a.city}` : ''}
                </small>
                <small class="mut">
                  {a.pgs} PG{a.pgs === 1 ? '' : 's'} · {a.tenants} of {a.beds} beds filled ({a.occupancy}%) ·
                  team {a.team} · joined {day(a.created_at)} · last seen {day(a.last_seen_at)}
                </small>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

// ── One customer ───────────────────────────────────────────────────────────

const LOG_TEXT = {
  plan: (d) => `Plan ${d.from} → ${d.to}`,
  trial_extended: (d) => `Trial +${d.days} days`,
  note: () => 'Notes changed',
  price: (d) =>
    `Price per month ${d.from === null ? 'not set' : formatRupees(d.from)} → ${d.to === null ? 'not set' : formatRupees(d.to)}`,
  paid_until: (d) =>
    `Paid until ${d.from ? formatDate(d.from) : 'not set'} → ${d.to ? formatDate(d.to) : 'not set'}`,
  payment: (d) =>
    `Payment ${formatRupees(d.amount)}${d.months ? ` for ${d.months} month${d.months > 1 ? 's' : ''}` : ''}`,
  password_set: (d) => `New password set for ${d.name}`,
};

function AccountPage({ id }) {
  const d = useLoad(`/founder/accounts/${id}`, { fresh: true });
  const [note, setNote] = useState(null);
  if (d.loading && !d.data) return <Loading />;
  if (d.status === 404)
    return (
      <>
        <h1 class="page-title" tabIndex={-1}>
          Account not found
        </h1>
        <Link href="/founder">Back to customers</Link>
      </>
    );
  if (d.error) return <LoadError error={d.error} onRetry={d.reload} />;
  const a = d.data;
  const change = async (body, done) => {
    const r = await api('PATCH', `/founder/accounts/${id}`, body);
    if (!r.ok) {
      toast(r.error, { tone: 'bad', ms: 6000 });
      return r;
    }
    await d.reload();
    toast(done);
    return r;
  };
  return (
    <>
      <Link href="/founder" class="back">
        ← Customers
      </Link>
      <h1 class="page-title" tabIndex={-1}>
        {a.business_name}
      </h1>
      <p class="lead">
        <PlanTag a={a} /> <PaidTag a={a} /> {a.owner_name} · {formatMobile(a.owner_mobile)}
        {a.owner_alt_mobile ? ` · also ${formatMobile(a.owner_alt_mobile)}` : ''}
        {a.city ? ` · ${a.city}` : ''}
      </p>
      <Kpis
        items={[
          ['PGs', a.pgs],
          ['Beds', a.beds],
          ['Tenants', a.tenants],
          ['Occupancy', `${a.occupancy}%`],
          ['Team', a.team],
          ['Money entries this month', a.use_this_month.money_entries],
          ['Sign-ins this month', a.use_this_month.sign_ins],
        ]}
      />
      <p class="mut small">
        Joined {day(a.created_at)} · last seen {day(a.last_seen_at)} · trial ends {day(a.trial_ends_at)}
      </p>

      <section aria-labelledby="plan-h">
        <h2 id="plan-h">Plan</h2>
        <div class="row">
          {Object.entries(PLAN).map(([k, [label]]) => (
            <button
              type="button"
              key={k}
              class={`chip pick${a.plan === k ? ' on' : ''}`}
              aria-pressed={a.plan === k}
              onClick={() => {
                if (a.plan === k) return;
                if (
                  k === 'paused' &&
                  !window.confirm(`Pause ${a.business_name}? They can look but not change anything.`)
                )
                  return;
                change({ plan: k }, `Plan: ${label}`);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <p class="mut small">
          Paused: they can sign in and see everything, but can’t change anything until you switch them back.
          Nothing is ever deleted.
        </p>
        <div class="row">
          <button
            type="button"
            class="btn btn-outline btn-small"
            onClick={() => change({ extend_trial_days: 7 }, 'Trial +7 days')}
          >
            Trial +7 days
          </button>
          <button
            type="button"
            class="btn btn-outline btn-small"
            onClick={() => change({ extend_trial_days: 30 }, 'Trial +30 days')}
          >
            Trial +30 days
          </button>
        </div>
      </section>

      <Subscription a={a} id={id} change={change} reload={d.reload} />

      <section aria-labelledby="team-h">
        <h2 id="team-h">Their logins</h2>
        <p class="mut small">
          The owner and their team. Passwords are never shown, not even to you; if someone forgot theirs, set
          a new one and tell them.
        </p>
        <ul class="menu-list">
          {a.team.map((u) => (
            <Person key={u.id} u={u} accountId={id} reload={d.reload} />
          ))}
        </ul>
      </section>

      <section aria-labelledby="pgs-h">
        <h2 id="pgs-h">PGs</h2>
        <ul class="menu-list">
          {a.pg_list.map((p) => (
            <li key={p.id} class="plain-row">
              <span class="two-line">
                <b>
                  {p.name} {p.archived && <span class="tag">Archived</span>}
                </b>
                <small class="mut">
                  {p.city || 'No city'} · {p.tenants} of {p.beds} beds filled
                  {p.beds ? ` · ${Math.round((p.tenants / p.beds) * 100)}% full` : ''}
                </small>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="note-h">
        <h2 id="note-h">Your notes</h2>
        <div class="field">
          <label for="fnote">Only the founder team sees these</label>
          <textarea
            id="fnote"
            class="input"
            rows={4}
            maxLength={2000}
            value={note ?? a.note}
            onInput={(e) => setNote(e.currentTarget.value)}
          />
        </div>
        <button
          type="button"
          class="btn btn-small"
          disabled={note === null || note === a.note}
          onClick={async () => {
            const r = await change({ note }, 'Notes saved');
            if (r.ok) setNote(null);
          }}
        >
          Save notes
        </button>
      </section>

      <section aria-labelledby="log-h">
        <h2 id="log-h">Changes</h2>
        {a.log.length === 0 ? (
          <p class="mut">No changes yet.</p>
        ) : (
          <ul class="statement">
            {a.log.map((l, i) => (
              <li key={i}>
                <span>{(LOG_TEXT[l.action] || (() => l.action))(l.detail)}</span>
                <small class="mut">
                  {l.founder_name} · {day(l.created_at)}
                </small>
              </li>
            ))}
          </ul>
        )}
      </section>
      <p>
        <button type="button" class="link-btn" onClick={() => navigate('/founder')}>
          Back to customers
        </button>
      </p>
    </>
  );
}

const METHODS = [
  ['upi', 'UPI'],
  ['bank', 'Bank transfer'],
  ['cash', 'Cash'],
  ['card', 'Card'],
  ['other', 'Other'],
];

/** Price, paid-until date, and payments received (kept for ever). */
function Subscription({ a, id, change, reload }) {
  const price = useForm({ price: rupeesInput(a.price_per_month) || '' });
  const pay = useForm({
    amount: a.price_per_month ? rupeesInput(a.price_per_month) : '',
    months: '1',
    paid_on: todayIndia(),
    method: 'upi',
    reference: '',
    note: '',
  });
  const savePrice = async (e) => {
    e.preventDefault();
    const v = price.values.price.trim();
    const paise = v === '' ? null : parseRupees(v);
    if (Number.isNaN(paise)) return toast('Enter a price like 999', { tone: 'bad' });
    await change({ price_per_month: paise }, paise === null ? 'Price removed' : 'Price saved');
  };
  const savePayment = (v) => {
    const amount = parseRupees(v.amount);
    if (amount === null || amount === 0 || Number.isNaN(amount))
      return Promise.resolve({ ok: false, error: null, fields: { amount: 'Enter the amount, like 999' } });
    return api('POST', `/founder/accounts/${id}/payments`, {
      amount,
      months: Number(v.months),
      paid_on: v.paid_on,
      method: v.method,
      reference: v.reference,
      note: v.note,
    });
  };
  return (
    <section aria-labelledby="sub-h">
      <h2 id="sub-h">Subscription</h2>
      <p>
        {a.paid_until ? (
          <>
            Paid until <b>{formatDate(a.paid_until)}</b> <PaidTag a={a} />
          </>
        ) : (
          'No paid period yet.'
        )}
        {a.price_per_month !== null && ` · ${formatRupees(a.price_per_month)} a month`}
      </p>
      <form class="form row-form" noValidate onSubmit={savePrice}>
        <RupeeField
          label="Price per month"
          optional
          value={price.values.price}
          onInput={price.set('price')}
          hint="What this customer pays you each month. Counts in Monthly income while they are Paying."
        />
        <button type="submit" class="btn btn-outline btn-small">
          Save price
        </button>
      </form>

      <h3>Record a payment</h3>
      <form
        ref={pay.formRef}
        class="form"
        noValidate
        onSubmit={pay.submit(savePayment, async (r) => {
          await reload();
          pay.setValues((o) => ({ ...o, reference: '', note: '' }));
          toast(r.paid_until ? `Payment saved. Paid until ${formatDate(r.paid_until)}` : 'Payment saved');
        })}
      >
        <FormError error={pay.formError} />
        <RupeeField
          label="Amount"
          value={pay.values.amount}
          onInput={pay.set('amount')}
          error={pay.errors.amount}
        />
        <SelectField
          label="For"
          value={pay.values.months}
          onChange={(v) => pay.setValues((o) => ({ ...o, months: v }))}
          hint="Moves “paid until” forward and makes the plan Paying"
        >
          {[1, 3, 6, 12].map((n) => (
            <option key={n} value={String(n)}>
              {n} month{n > 1 ? 's' : ''}
            </option>
          ))}
          <option value="0">No change to the paid period (e.g. a one-off or a refund)</option>
        </SelectField>
        <TextField
          label="Paid on"
          type="date"
          max={todayIndia()}
          value={pay.values.paid_on}
          onInput={pay.set('paid_on')}
          error={pay.errors.paid_on}
        />
        <SelectField
          label="How they paid"
          value={pay.values.method}
          onChange={(v) => pay.setValues((o) => ({ ...o, method: v }))}
        >
          {METHODS.map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </SelectField>
        <TextField
          label="Reference"
          optional
          value={pay.values.reference}
          onInput={pay.set('reference')}
          error={pay.errors.reference}
          maxLength={100}
          hint="UTR or transaction number"
        />
        <TextField
          label="Note"
          optional
          value={pay.values.note}
          onInput={pay.set('note')}
          error={pay.errors.note}
          maxLength={300}
        />
        <Submit busy={pay.busy}>Save payment</Submit>
      </form>

      <h3>Payments received</h3>
      {a.payments.length === 0 ? (
        <p class="mut">None yet.</p>
      ) : (
        <ul class="statement">
          {a.payments.map((p) => (
            <li key={p.id}>
              <span>
                {formatRupees(p.amount)} · {METHODS.find(([k]) => k === p.method)?.[1]}
                {p.months ? ` · ${p.months} month${p.months > 1 ? 's' : ''}` : ''}
                {p.reference ? ` · ${p.reference}` : ''}
                {p.note ? ` · ${p.note}` : ''}
              </span>
              <small class="mut">
                {formatDate(p.paid_on)}
                {p.paid_until ? ` · paid until ${formatDate(p.paid_until)}` : ''} · {p.founder_name}
              </small>
            </li>
          ))}
        </ul>
      )}
      <p class="mut small">Payments can’t be changed or deleted. To correct one, save a negative amount.</p>
    </section>
  );
}

/** One login of a customer: who they are, where they work, and setting a new password. */
function Person({ u, accountId, reload }) {
  const [open, setOpen] = useState(false);
  const f = useForm({ new_password: '' });
  return (
    <li class="plain-row">
      <div class="two-line">
        <b>
          {u.name} <span class="tag">{u.role === 'owner' ? 'Owner' : 'Team'}</span>
          {!u.active && <span class="tag tag-bad">Switched off</span>}
        </b>
        <small class="mut">
          {formatMobile(u.mobile)}
          {u.alt_mobile ? ` · also ${formatMobile(u.alt_mobile)}` : ''} · {lastActive(u.last_seen_at)}
        </small>
        {u.role !== 'owner' && (
          <small class="mut">
            {u.access.length
              ? u.access.map((x) => `${x.role[0].toUpperCase()}${x.role.slice(1)} · ${x.pg}`).join(' — ')
              : 'No PG'}
          </small>
        )}
        {!open ? (
          <div class="row">
            <button type="button" class="btn btn-outline btn-small" onClick={() => setOpen(true)}>
              Set a new password
            </button>
          </div>
        ) : (
          <form
            ref={f.formRef}
            class="form"
            noValidate
            onSubmit={f.submit(
              (v) => api('POST', `/founder/accounts/${accountId}/users/${u.id}/password`, v),
              async () => {
                setOpen(false);
                f.setValues({ new_password: '' });
                await reload();
                toast(`New password set for ${u.name}. Tell them; they are signed out everywhere.`, {
                  ms: 6000,
                });
              },
            )}
          >
            <FormError error={f.formError} />
            <PasswordField
              label={`New password for ${u.name}`}
              value={f.values.new_password}
              onInput={f.set('new_password')}
              error={f.errors.new_password}
              autoComplete="new-password"
              hint="At least 8 characters. Tell them in person or on a call; they can change it later."
            />
            <div class="row">
              <Submit busy={f.busy}>Set password</Submit>
              <button type="button" class="btn btn-ghost" onClick={() => setOpen(false)}>
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>
    </li>
  );
}

// ── Everyone who uses the app ──────────────────────────────────────────────

function People() {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const d = useLoad(`/founder/users${query ? `?q=${encodeURIComponent(query)}` : ''}`);
  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        People
      </h1>
      <p class="lead">Everyone who signs in to Apka PG: owners and their teams. Tenants don’t sign in.</p>
      <form
        class="form row-form"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(q.trim());
        }}
      >
        <div class="field">
          <label for="pq">Find a person</label>
          <input
            id="pq"
            class="input"
            type="search"
            value={q}
            onInput={(e) => setQ(e.currentTarget.value)}
            placeholder="Name, mobile or business"
            maxLength={60}
          />
        </div>
        <button type="submit" class="btn btn-outline btn-small">
          Search
        </button>
      </form>
      {d.loading && !d.data ? (
        <Loading />
      ) : d.error ? (
        <LoadError error={d.error} onRetry={d.reload} />
      ) : (
        <>
          <p class="mut small">
            {d.data.users.length} {d.data.users.length === 1 ? 'person' : 'people'}
            {d.data.users.length >= 300 ? ' (first 300: search to narrow down)' : ''}
          </p>
          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Mobile</th>
                  <th scope="col">Business</th>
                  <th scope="col">Role</th>
                  <th scope="col">Last seen</th>
                </tr>
              </thead>
              <tbody>
                {d.data.users.map((u) => (
                  <tr key={u.id}>
                    <td>
                      {u.name}
                      {!u.active && ' (switched off)'}
                    </td>
                    <td>
                      {formatMobile(u.mobile)}
                      {u.alt_mobile && (
                        <>
                          <br />
                          <small class="mut">also {formatMobile(u.alt_mobile)}</small>
                        </>
                      )}
                    </td>
                    <td>
                      <Link href={`/founder/accounts/${u.account_id}`}>{u.business_name}</Link>
                    </td>
                    <td>{u.role === 'owner' ? 'Owner' : 'Team'}</td>
                    <td>{day(u.last_seen_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

// ── Announcements to every customer ────────────────────────────────────────

function Notices() {
  const d = useLoad('/founder/notices', { fresh: true });
  const f = useForm({ title: '', body: '', level: 'info', days: '7' });
  const end = async (n) => {
    if (!window.confirm(`Take down “${n.title}”? Customers stop seeing it at once.`)) return;
    const r = await api('POST', `/founder/notices/${n.id}/end`);
    if (!r.ok) return toast(r.error, { tone: 'bad', ms: 6000 });
    await d.reload();
    toast('Taken down');
  };
  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        Notices
      </h1>
      <p class="lead">
        A message at the top of every customer’s app: new features, planned maintenance, holidays. Each person
        can hide it once read.
      </p>
      <form
        ref={f.formRef}
        class="form"
        noValidate
        onSubmit={f.submit(
          (v) => api('POST', '/founder/notices', { ...v, days: Number(v.days) }),
          async () => {
            f.setValues({ title: '', body: '', level: 'info', days: '7' });
            await d.reload();
            toast('Notice is showing to every customer');
          },
        )}
      >
        <FormError error={f.formError} />
        <TextField
          label="Title"
          value={f.values.title}
          onInput={f.set('title')}
          error={f.errors.title}
          maxLength={80}
          placeholder="New: foreign phone numbers"
        />
        <div class={`field${f.errors.body ? ' has-error' : ''}`}>
          <label for="nbody">Message</label>
          <textarea
            id="nbody"
            class="input"
            rows={3}
            maxLength={500}
            value={f.values.body}
            onInput={f.set('body')}
            aria-invalid={f.errors.body ? 'true' : undefined}
            aria-describedby={f.errors.body ? 'nbody-err' : undefined}
          />
          {f.errors.body && (
            <p class="err" id="nbody-err">
              {f.errors.body}
            </p>
          )}
        </div>
        <Segmented
          legend="How it looks"
          name="level"
          value={f.values.level}
          onChange={(level) => f.setValues((o) => ({ ...o, level }))}
          options={[
            ['info', 'Normal'],
            ['important', 'Important (red)'],
          ]}
        />
        <SelectField
          label="Show it for"
          value={f.values.days}
          onChange={(v) => f.setValues((o) => ({ ...o, days: v }))}
          error={f.errors.days}
        >
          {[1, 3, 7, 14, 30, 60].map((n) => (
            <option key={n} value={String(n)}>
              {n} day{n > 1 ? 's' : ''}
            </option>
          ))}
        </SelectField>
        <Submit busy={f.busy}>Show to every customer</Submit>
      </form>

      <h2>Sent</h2>
      {d.loading && !d.data ? (
        <Loading />
      ) : d.error ? (
        <LoadError error={d.error} onRetry={d.reload} />
      ) : d.data.notices.length === 0 ? (
        <p class="mut">No notices yet.</p>
      ) : (
        <ul class="menu-list">
          {d.data.notices.map((n) => (
            <li key={n.id} class="plain-row">
              <div class="two-line">
                <b>
                  {n.live ? <span class="tag tag-ok">Showing</span> : <span class="tag">Ended</span>}{' '}
                  {n.level === 'important' && <span class="tag tag-bad">Important</span>} {n.title}
                </b>
                <span>{n.body}</span>
                <small class="mut">
                  {day(n.starts_at)} to {day(n.ended_at || n.ends_at)} · {n.founder_name}
                </small>
                {n.live && (
                  <div class="row">
                    <button type="button" class="btn btn-outline btn-small" onClick={() => end(n)}>
                      Take down now
                    </button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

// ── Problems ───────────────────────────────────────────────────────────────

const when = (iso) =>
  new Date(iso).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });

/** Unexpected errors on the server or in someone's browser, grouped; newest first. */
function Problems() {
  const d = useLoad('/founder/problems');
  const [openId, setOpenId] = useState(null);
  if (d.loading && !d.data) return <Loading />;
  if (d.error) return <LoadError error={d.error} onRetry={d.reload} />;
  const fixed = async (id) => {
    const r = await api('POST', `/founder/problems/${id}/fixed`);
    if (!r.ok) return toast(r.error, { tone: 'bad', ms: 6000 });
    await d.reload();
    toast('Marked fixed. If it happens again, it comes back here and you get an alert.');
  };
  return (
    <>
      <Link href="/founder" class="back">
        ← Customers
      </Link>
      <h1 class="page-title" tabIndex={-1}>
        Problems
      </h1>
      <p class="lead">
        Errors in the app, on the server or on someone’s phone. The same error again only adds to its count.
      </p>
      {!d.data.alerts_on && (
        <p class="note">
          Alerts to your phone are off. Set ALERT_WEBHOOK_URL in Railway (a Discord, Slack or Telegram
          address) to get one when something new goes wrong.
        </p>
      )}
      {d.data.problems.length === 0 ? (
        <p class="ok-text">No problems so far.</p>
      ) : (
        <ul class="menu-list problems">
          {d.data.problems.map((p) => (
            <li key={p.id} class="plain-row">
              <div class="two-line">
                <b>
                  {p.fixed_at ? <span class="tag tag-ok">Fixed</span> : <span class="tag tag-bad">Open</span>}{' '}
                  {p.message}
                </b>
                <small class="mut">
                  {p.source === 'browser' ? 'Phone or browser' : 'Server'}
                  {p.place ? ` · ${p.place}` : ''} · {p.count} time{p.count > 1 ? 's' : ''} · last{' '}
                  {when(p.last_at)} · first {when(p.first_at)}
                </small>
                <div class="row">
                  {p.stack && (
                    <button
                      type="button"
                      class="link-btn"
                      aria-expanded={openId === p.id}
                      onClick={() => setOpenId(openId === p.id ? null : p.id)}
                    >
                      {openId === p.id ? 'Hide details' : 'Details for the developer'}
                    </button>
                  )}
                  {!p.fixed_at && (
                    <button type="button" class="btn btn-outline btn-small" onClick={() => fixed(p.id)}>
                      Mark fixed
                    </button>
                  )}
                </div>
                {openId === p.id && <pre class="stack-trace">{p.stack}</pre>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
