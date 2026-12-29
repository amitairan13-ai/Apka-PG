// "All PGs" (brief Part 1 B2): every PG together on one phone screen. Look only — to change
// anything, open one PG (B4: nothing can land in the wrong PG).
import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../api.js';
import { Icon } from '../icons.jsx';
import { formatRupees } from '../money.js';
import { navigate } from '../router.jsx';
import { activePgs, selectProperty } from '../session.js';
import { useLoad } from '../useLoad.js';
import { LoadError, Loading } from './settings.jsx';

const SORTS = [
  ['dues', 'Dues'],
  ['occupancy', 'Occupancy'],
  ['name', 'Name'],
];

const savedKey = (s) => `apka-pg:${s.profile.user.id}:all-pgs`;
const timeOf = (at) => new Date(at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });

/** The last dashboard seen on this phone, for when the internet is down (B6). Counts only. */
function useSavedDashboard(s, d) {
  const [saved, setSaved] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(savedKey(s)) || 'null');
    } catch {
      return null;
    }
  });
  useEffect(() => {
    if (!d.data) return;
    const v = { at: Date.now(), data: d.data };
    try {
      localStorage.setItem(savedKey(s), JSON.stringify(v));
    } catch {
      /* storage full or blocked: fine */
    }
    setSaved(v);
  }, [d.data]);
  return saved;
}

function open(pgId, path = '/') {
  selectProperty(pgId);
  navigate(path);
}

function Kpi({ label, value, due }) {
  return (
    <div class={`kpi${due ? ' kpi-due' : ''}`}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

export function AllPgs({ s }) {
  const d = useLoad('/all-pgs');
  const saved = useSavedDashboard(s, d);
  const [sort, setSort] = useState('dues');
  const offline = !d.data && d.error && saved;
  const x = d.data || (offline ? saved.data : null);
  const firstName = s.profile.user.name.split(' ')[0];
  return (
    <>
      <p class="eyebrow">Hi {firstName}</p>
      <h1 class="page-title" tabIndex={-1}>
        All PGs
      </h1>
      <p class="lead">{activePgs(s).length} PGs together. Tap a PG to open it and make changes there.</p>
      {offline && (
        <p class="note" role="status">
          As of {timeOf(saved.at)}, offline. Numbers update when you’re back online.
        </p>
      )}
      <Search />
      {!x ? (
        d.error ? (
          <LoadError error={d.error} onRetry={d.reload} />
        ) : (
          <Loading />
        )
      ) : (
        <Dashboard x={x} sort={sort} setSort={setSort} />
      )}
    </>
  );
}

function Dashboard({ x, sort, setSort }) {
  const t = x.totals;
  const cards = [...x.pgs].sort((a, b) =>
    sort === 'name'
      ? a.name.localeCompare(b.name)
      : sort === 'occupancy'
        ? a.beds.pct - b.beds.pct
        : (b.money?.outstanding ?? -1) - (a.money?.outstanding ?? -1),
  );
  const alerts = [];
  for (const p of x.pgs) {
    const a = p.alerts;
    if (a.overdue)
      alerts.push([p, `${a.overdue} tenant${a.overdue > 1 ? 's' : ''} past the due date`, '/dues']);
    if (a.agreement_ends)
      alerts.push([
        p,
        `${a.agreement_ends} agreement${a.agreement_ends > 1 ? 's' : ''} ending within 45 days`,
        '/move-out',
      ]);
    if (a.paperwork)
      alerts.push([
        p,
        `${a.paperwork} tenant${a.paperwork > 1 ? 's' : ''} with ID or police check pending`,
        '/dues',
      ]);
    if (a.complaints)
      alerts.push([p, `${a.complaints} open complaint${a.complaints > 1 ? 's' : ''}`, '/desk']);
    if (a.moving_in) alerts.push([p, `${a.moving_in} moving in soon`, '/move-out']);
    if (a.leaving) alerts.push([p, `${a.leaving} on notice, leaving`, '/move-out']);
  }
  return (
    <>
      <dl class="kpis">
        <Kpi label="Beds filled" value={`${t.beds.occupied} / ${t.beds.total}`} />
        <Kpi label="Occupancy" value={`${t.beds.pct}%`} />
        <Kpi label="Vacant beds" value={t.beds.vacant} />
        <Kpi label="On notice" value={t.beds.on_notice} />
      </dl>
      {t.money && (
        <>
          <h2 class="sub">This month{t.money_pgs < t.pgs ? ` (${t.money_pgs} of ${t.pgs} PGs)` : ''}</h2>
          <dl class="kpis">
            <Kpi label="Collected" value={formatRupees(t.money.collected)} />
            <Kpi label="Billed" value={formatRupees(t.money.billed)} />
            <Kpi
              label="Dues outstanding"
              value={formatRupees(t.money.outstanding)}
              due={t.money.outstanding > 0}
            />
            <Kpi label="Overdue tenants" value={t.money.overdue} due={t.money.overdue > 0} />
            <Kpi label="Deposits held" value={formatRupees(t.money.deposits_held)} />
            <Kpi label="Expenses" value={formatRupees(t.money.expenses)} />
            <Kpi label="Net (collected − expenses)" value={formatRupees(t.money.net)} />
          </dl>
        </>
      )}

      <section aria-labelledby="pgs-h">
        <div class="section-head">
          <h2 id="pgs-h">Your PGs</h2>
          <div class="sort-chips" role="radiogroup" aria-label="Sort PGs by">
            {SORTS.map(([k, label]) => (
              <button
                type="button"
                key={k}
                role="radio"
                aria-checked={sort === k}
                class={`chip pick${sort === k ? ' on' : ''}`}
                onClick={() => setSort(k)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <ul class="pg-cards">
          {cards.map((p) => {
            const n = Object.values(p.alerts).reduce((s, v) => s + (v || 0), 0);
            return (
              <li key={p.id}>
                <button type="button" class="pg-card" onClick={() => open(p.id)}>
                  <span class="pg-card-head">
                    <b translate="no">{p.name}</b>
                    {n > 0 && (
                      <span class="tag tag-bad">
                        {n} alert{n > 1 ? 's' : ''}
                      </span>
                    )}
                  </span>
                  <span class="occ" aria-hidden="true">
                    <span style={{ width: `${p.beds.pct}%` }} />
                  </span>
                  <span class="mut small">
                    {p.beds.pct}% full · {p.beds.occupied} of {p.beds.total} beds · {p.beds.vacant} vacant
                  </span>
                  {p.money && (
                    <span class="small">
                      Collected {formatRupees(p.money.collected)} of {formatRupees(p.money.billed)} billed ·{' '}
                      <b class={p.money.outstanding > 0 ? 'due-text' : ''}>
                        Dues {formatRupees(p.money.outstanding)}
                      </b>
                    </span>
                  )}
                  <Icon name="chevron" size={18} class="chev" />
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby="alerts-h">
        <h2 id="alerts-h">Needs attention</h2>
        {alerts.length === 0 ? (
          <p class="ok-text">Nothing needs attention in any PG.</p>
        ) : (
          <ul class="menu-list">
            {alerts.map(([p, text, path]) => (
              <li key={p.id + text}>
                <button type="button" class="menu-btn" onClick={() => open(p.id, path)}>
                  <Icon name="bell" />
                  <span class="two-line">
                    <b>{text}</b>
                    <small class="mut" translate="no">
                      {p.name}
                    </small>
                  </span>
                  <Icon name="chevron" size={18} class="chev" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

/** Find a tenant in every PG at once; the result opens inside that tenant's PG. */
function Search() {
  const [q, setQ] = useState('');
  const [st, setSt] = useState({ busy: false, results: null, error: null });
  const ticket = useRef(0);
  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) {
      setSt({ busy: false, results: null, error: null });
      return undefined;
    }
    const mine = ++ticket.current;
    const t = setTimeout(async () => {
      setSt((o) => ({ ...o, busy: true }));
      const r = await api('GET', `/all-pgs/search?q=${encodeURIComponent(text)}`);
      if (mine !== ticket.current) return;
      setSt({ busy: false, results: r.ok ? r.data.results : null, error: r.ok ? null : r.error });
    }, 300);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div class="all-search" role="search">
      <div class="field">
        <label for="all-q">Find a tenant in any PG</label>
        <input
          id="all-q"
          class="input"
          type="search"
          value={q}
          onInput={(e) => setQ(e.currentTarget.value)}
          placeholder="Name or mobile number"
          maxLength={60}
        />
      </div>
      {st.error && <p class="err">{st.error}</p>}
      {st.results && (
        <ul class="menu-list" aria-live="polite">
          {st.results.length === 0 && <li class="empty">Nobody found</li>}
          {st.results.map((t) => (
            <li key={t.id}>
              <button type="button" class="menu-btn" onClick={() => open(t.property_id, `/tenants/${t.id}`)}>
                <Icon name="users" />
                <span class="two-line">
                  <b>
                    {t.name} {t.status === 'left' && <span class="tag">Left</span>}
                  </b>
                  <small class="mut">
                    {t.property_name}
                    {t.bed_label ? ` · Bed ${t.bed_label}` : ''}
                  </small>
                </span>
                <Icon name="chevron" size={18} class="chev" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** In All PGs, a screen that works inside one PG first asks which one (B4.1). */
export function WhichPg({ s, title }) {
  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        {title ? `${title}: which PG?` : 'Which PG?'}
      </h1>
      <p class="lead">You are looking at All PGs. Choose the PG to open this in.</p>
      <ul class="menu-list">
        {activePgs(s).map((p) => (
          <li key={p.id}>
            <button type="button" class="menu-btn" onClick={() => selectProperty(p.id)}>
              <Icon name="home" />
              <span class="two-line">
                <b translate="no">{p.name}</b>
                {p.city && <small class="mut">{p.city}</small>}
              </span>
              <Icon name="chevron" size={18} class="chev" />
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
