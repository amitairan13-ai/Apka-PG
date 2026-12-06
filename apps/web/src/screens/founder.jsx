// The founder panel at /founder: Apka PG's own view of every customer. Its own sign-in (not a
// customer login), counts only — never a tenant's details — and every change is logged.
import { useState } from 'preact/hooks';
import { api } from '../api.js';
import { FormError, MobileField, PasswordField, Submit, useForm } from '../forms.jsx';
import { Logo } from '../icons.jsx';
import { Link, navigate } from '../router.jsx';
import { toast, Toasts } from '../toast.jsx';
import { useLoad } from '../useLoad.js';
import { formatMobile } from './account.jsx';
import { LoadError, Loading } from './settings.jsx';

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

export function FounderApp({ path }) {
  const me = useLoad('/founder/me');
  const [, bump] = useState(0);
  const m = path.match(/^\/founder\/accounts\/([0-9a-f-]{36})$/);
  let body;
  if (me.loading && !me.data) body = <Loading />;
  else if (me.status === 401) body = <FounderSignIn onIn={() => (me.reload(), bump((n) => n + 1))} />;
  else if (me.error) body = <LoadError error={me.error} onRetry={me.reload} />;
  else
    body = m ? <AccountPage id={m[1]} /> : path.startsWith('/founder/problems') ? <Problems /> : <Accounts />;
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

const FILTERS = [
  ['all', 'All'],
  ['trial', 'Trial'],
  ['trial_over', 'Trial over'],
  ['paying', 'Paying'],
  ['paused', 'Paused'],
];

function Accounts() {
  const d = useLoad('/founder/accounts');
  const pr = useLoad('/founder/problems');
  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  if (d.loading && !d.data) return <Loading />;
  if (d.error) return <LoadError error={d.error} onRetry={d.reload} />;
  const t = d.data.totals;
  const text = q.trim().toLowerCase();
  const list = d.data.accounts.filter(
    (a) =>
      (filter === 'all' || (filter === 'trial_over' ? a.trial_over : a.plan === filter)) &&
      (!text ||
        a.business_name.toLowerCase().includes(text) ||
        a.owner_name.toLowerCase().includes(text) ||
        a.owner_mobile.includes(text.replace(/\D/g, '') || '#') ||
        (a.city || '').toLowerCase().includes(text)),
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
      <dl class="kpis">
        {[
          ['Accounts', t.accounts],
          ['Paying', t.paying],
          ['On trial', t.trial],
          ['Trial over', t.trial_over],
          ['Paused', t.paused],
          ['PGs', t.pgs],
          ['Beds', t.beds],
          ['Tenants', t.tenants],
        ].map(([k, v]) => (
          <div class="kpi" key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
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
      <div class="sort-chips" role="radiogroup" aria-label="Show">
        {FILTERS.map(([k, label]) => (
          <button
            type="button"
            key={k}
            role="radio"
            aria-checked={filter === k}
            class={`chip pick${filter === k ? ' on' : ''}`}
            onClick={() => setFilter(k)}
          >
            {label}
          </button>
        ))}
      </div>
      <ul class="menu-list">
        {list.length === 0 && <li class="empty">No accounts here</li>}
        {list.map((a) => (
          <li key={a.id}>
            <Link href={`/founder/accounts/${a.id}`}>
              <span class="two-line">
                <b>
                  {a.business_name} <PlanTag a={a} />
                </b>
                <small class="mut">
                  {a.owner_name} · {formatMobile(a.owner_mobile)}
                  {a.city ? ` · ${a.city}` : ''}
                </small>
                <small class="mut">
                  {a.pgs} PG{a.pgs === 1 ? '' : 's'} · {a.beds} beds · {a.tenants} tenants · team {a.team} ·
                  joined {day(a.created_at)} · last seen {day(a.last_seen_at)}
                </small>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

function AccountPage({ id }) {
  const d = useLoad(`/founder/accounts/${id}`);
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
    if (!r.ok) return toast(r.error, { tone: 'bad', ms: 6000 });
    await d.reload();
    toast(done);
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
        <PlanTag a={a} /> {a.owner_name} · {formatMobile(a.owner_mobile)}
        {a.owner_alt_mobile ? ` · also ${formatMobile(a.owner_alt_mobile)}` : ''}
        {a.city ? ` · ${a.city}` : ''}
      </p>
      <dl class="kpis">
        {[
          ['PGs', a.pgs],
          ['Beds', a.beds],
          ['Tenants', a.tenants],
          ['Team', a.team],
          ['Money entries this month', a.use_this_month.money_entries],
          ['Sign-ins this month', a.use_this_month.sign_ins],
        ].map(([k, v]) => (
          <div class="kpi" key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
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
                  {p.city || 'No city'} · {p.beds} beds · {p.tenants} tenants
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
            await change({ note }, 'Notes saved');
            setNote(null);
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
                <span>
                  {l.action === 'plan'
                    ? `Plan ${l.detail.from} → ${l.detail.to}`
                    : l.action === 'trial_extended'
                      ? `Trial +${l.detail.days} days`
                      : 'Notes changed'}
                </span>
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
