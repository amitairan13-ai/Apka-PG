// Milestone 0 shell: header, section rail (screens arrive in later milestones) and a live
// system-status panel that proves web → API → database works end to end.
import { useEffect, useState } from 'preact/hooks';
import { api } from './api.js';

const SECTIONS = [
  { id: 'overview', label: 'Overview', milestone: 0 },
  { id: 'beds', label: 'Bed map', milestone: 2 },
  { id: 'tenants', label: 'Tenants', milestone: 3 },
  { id: 'payments', label: 'Payments', milestone: 4 },
  { id: 'billing', label: 'Billing', milestone: 5 },
  { id: 'moveout', label: 'Notice & move-out', milestone: 6 },
  { id: 'dues', label: 'Dues', milestone: 7 },
  { id: 'reports', label: 'Reports', milestone: 7 },
];

function useHealth() {
  const [state, setState] = useState({ loading: true });
  const check = async () => {
    setState((s) => ({ ...s, loading: true }));
    const r = await api('GET', '/health');
    setState({ loading: false, status: r.status, db: r.data?.db, version: r.data?.version, error: r.error });
  };
  useEffect(() => {
    check();
  }, []);
  return [state, check];
}

function StatusRow({ label, good, text }) {
  return (
    <div class="kpi" data-good={good ? 'yes' : 'no'}>
      <b class={good ? '' : 'red'}>{text}</b>
      <span>{label}</span>
    </div>
  );
}

export function App() {
  const [tab, setTab] = useState('overview');
  const [health, recheck] = useHealth();
  const current = SECTIONS.find((s) => s.id === tab);

  return (
    <>
      <header class="top">
        <div class="wrap toprow">
          <div>
            <h1>Apka PG</h1>
            <div class="sub">Monthly PG &amp; hostel management</div>
          </div>
        </div>
      </header>
      <nav class="tabs" aria-label="Sections">
        <div class="wrap tabrow">
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-current={s.id === tab ? 'page' : undefined}
              onClick={() => setTab(s.id)}
            >
              {s.label}
            </button>
          ))}
        </div>
      </nav>
      <main class="wrap">
        {tab === 'overview' ? (
          <section aria-labelledby="sys">
            <h2 id="sys">System status</h2>
            {health.loading && health.status === undefined ? (
              <p class="mut">Checking…</p>
            ) : (
              <div class="kpis" data-testid="status">
                <StatusRow
                  label="Server"
                  good={health.status > 0}
                  text={health.status > 0 ? 'Online' : 'Offline'}
                />
                <StatusRow
                  label="Database"
                  good={health.db === 'ok'}
                  text={health.db === 'ok' ? 'Connected' : 'Not reachable'}
                />
                <StatusRow label="Version" good text={health.version || '—'} />
              </div>
            )}
            {health.error ? <p class="red mt">{health.error}</p> : null}
            <p class="mt">
              <button class="btn" type="button" onClick={recheck} disabled={health.loading}>
                {health.loading ? 'Checking…' : 'Check again'}
              </button>
            </p>
          </section>
        ) : (
          <section>
            <h2>{current.label}</h2>
            <p class="mut">This screen is built in milestone {current.milestone}.</p>
          </section>
        )}
      </main>
    </>
  );
}
