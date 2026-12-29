// App frame. Signed out → sign in / sign up. Signed in → header with PG switcher and account,
// side menu (laptop) or bottom bar (phone), and the screens.
import { useEffect, useRef, useState } from 'preact/hooks';
import { Icon, Logo } from './icons.jsx';
import { Link, navigate, useRoute } from './router.jsx';
import { ServicesSetup } from './screens/services.jsx';
import { findSection, GROUPS, MORE, SECTIONS } from './sections.js';
import {
  activePgs,
  can,
  currentProperty,
  refresh,
  selectAll,
  selectProperty,
  useSession,
} from './session.js';
import { LanguagePicker } from './language.jsx';
import { useTheme } from './theme.js';
import { Toasts } from './toast.jsx';
import { describe, useHealth } from './useHealth.js';
import { Account } from './screens/account.jsx';
import { SignIn, SignUp } from './screens/auth.jsx';
import { BedMap } from './screens/beds.jsx';
import { Billing, InvoicePage } from './screens/billing.jsx';
import { MoveOutHome, SettlePage, SettlementPage } from './screens/moveout.jsx';
import { Activity, Desk, Dues, Expenses, HomeSummary, Reports } from './screens/desk.jsx';
import { CollectPayment, DepositRegister, Payments, PublicReceipt, ReceiptPage } from './screens/money.jsx';
import { Bell } from './screens/tenantApp.jsx';
import { RoomAdd, RoomEdit, RoomsSetup } from './screens/rooms.jsx';
import { TenantImport } from './screens/tenantImport.jsx';
import { ShiftBed, TenantAdd, TenantEdit, TenantPage, TenantsList } from './screens/tenants.jsx';
import { PgForm, SettingsHome } from './screens/settings.jsx';
import { PersonForm, TeamList } from './screens/team.jsx';
import { JoinPage } from './screens/join.jsx';
import { AllPgs, WhichPg } from './screens/allpgs.jsx';
import { FounderApp } from './screens/founder.jsx';
import { roomsPath } from './rooms.js';
import { useLoad } from './useLoad.js';
import { formatDate, todayIndia } from './tenants.js';

const THEME_LABEL = { system: 'Theme: same as phone', light: 'Theme: light', dark: 'Theme: dark' };
const THEME_ICON = { system: 'auto', light: 'sun', dark: 'moon' };

function ThemeButton() {
  const [theme, next] = useTheme();
  return (
    <button
      type="button"
      class="icon-btn"
      onClick={next}
      aria-label={THEME_LABEL[theme]}
      title={THEME_LABEL[theme]}
    >
      <Icon name={THEME_ICON[theme]} />
    </button>
  );
}

function StatusLine({ health, onRetry }) {
  const d = describe(health);
  if (d.level === 'bad') return null; // the banner at the top already says it — never twice
  return (
    <div class={`status status-${d.level}`} role="status" aria-live="polite" data-testid="status">
      <span class="dot" aria-hidden="true" />
      <span class="status-text">{d.text}</span>
      {d.level !== 'good' && (
        <button type="button" class="link-btn" onClick={onRetry} disabled={health.checking}>
          {health.checking ? 'Checking…' : 'Try again'}
        </button>
      )}
    </div>
  );
}

function OfflineBanner({ health, onRetry }) {
  const d = describe(health);
  if (d.level !== 'bad') return null;
  return (
    <div class="banner" role="alert">
      <div class="wrap banner-row">
        <Icon name="offline" size={20} />
        <span>{d.text}</span>
        <button type="button" class="banner-btn" onClick={onRetry} disabled={health.checking}>
          {health.checking ? 'Checking…' : 'Try again'}
        </button>
      </div>
    </div>
  );
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

function Home({ health, onRetry, s }) {
  if (s.allMode) return <AllPgs s={s} />;
  const pg = currentProperty(s);
  return <HomeInner key={pg?.id} health={health} onRetry={onRetry} s={s} pg={pg} />;
}

function HomeInner({ health, onRetry, s, pg }) {
  const firstName = s.profile.user.name.split(' ')[0];
  const owner = can(s, 'rooms.manage');
  const setup = useLoad(pg ? roomsPath(pg.id) : null);
  const totals = setup.data?.totals;
  const hasRooms = totals?.beds > 0;
  const hasTenants = totals?.occupied + totals?.booked > 0;
  const steps = [
    { done: true, title: 'Add your PG', text: 'Name, address and UPI ID', href: owner ? '/settings' : null },
    can(s, 'team.manage') && {
      title: 'Add your team',
      text: 'Manager or caretaker, on their own phone',
      href: '/settings/team/new',
      ready: true,
    },
    {
      done: hasRooms,
      title: 'Add rooms and beds',
      text: hasRooms
        ? `${totals.rooms} rooms, ${totals.beds} beds`
        : owner
          ? 'Floors, rooms and sharing'
          : 'The owner adds these',
      href: owner && !hasRooms ? '/settings/rooms' : '/beds',
      ready: true,
    },
    {
      done: hasTenants,
      title: 'Add your tenants',
      text: hasTenants
        ? `${totals.occupied} staying${totals.booked ? `, ${totals.booked} booked` : ''}`
        : 'Or import them from Excel',
      href: hasTenants ? '/tenants' : '/tenants/new',
      ready: true,
    },
    {
      title: 'Collect your first rent',
      text: 'Cash, UPI, bank, card or cheque — with a receipt',
      href: hasTenants ? '/payments/new' : '/payments',
      ready: true,
    },
  ].filter(Boolean);
  return (
    <>
      <p class="eyebrow">
        {greeting()}, {firstName}
      </p>
      <h1 class="page-title" tabIndex={-1} translate={pg ? 'no' : undefined}>
        {pg?.name || 'Welcome to Apka PG'}
      </h1>
      <p class="lead">Rent, beds, tenants and deposits for your PG — in one place, on your phone.</p>
      <StatusLine health={health} onRetry={onRetry} />
      {hasRooms && <HomeSummary key={pg.id} pg={pg} />}

      {!hasTenants && <h2>Get started</h2>}
      {!hasTenants && (
        <ol class="steps">
          {steps.map((st, i) => {
            const inner = (
              <>
                <span class={`step-no${st.done ? ' done' : ''}`} aria-hidden="true">
                  {st.done ? <Icon name="check" size={18} /> : i + 1}
                </span>
                <span class="step-body">
                  <b>{st.title}</b>
                  <span class="mut">{st.text}</span>
                  {st.done ? (
                    <span class="tag tag-ok">Done</span>
                  ) : st.ready ? null : (
                    <span class="tag">Coming soon</span>
                  )}
                </span>
                {st.href && <Icon name="chevron" size={18} class="chev" />}
              </>
            );
            return (
              <li key={st.title}>
                {st.href ? (
                  <Link href={st.href} class="step">
                    {inner}
                  </Link>
                ) : (
                  <div class="step">{inner}</div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}

function Placeholder({ section }) {
  return (
    <>
      <div class="ph-icon" aria-hidden="true">
        <Icon name={section.icon} size={30} />
      </div>
      <h1 class="page-title" tabIndex={-1}>
        {section.title || section.label}
      </h1>
      <p class="lead">{section.blurb}</p>
      <h2>What you’ll do here</h2>
      <ul class="points">
        {section.points.map((p) => (
          <li key={p}>
            <Icon name="check" size={18} />
            <span>{p}</span>
          </li>
        ))}
      </ul>
      <p class="soon">
        <span class="tag">Coming soon</span> Part of build step {section.milestone} of 8.
      </p>
    </>
  );
}

function MorePage({ health, items }) {
  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        More
      </h1>
      <ul class="menu-list">
        {items.map((s) => (
          <li key={s.path}>
            <Link href={s.path}>
              <Icon name={s.icon} />
              <span>{s.title || s.label}</span>
              <Icon name="chevron" size={18} class="chev" />
            </Link>
          </li>
        ))}
        <li>
          <Link href="/account">
            <Icon name="users" />
            <span>Your account</span>
            <Icon name="chevron" size={18} class="chev" />
          </Link>
        </li>
      </ul>
      <p class="mut small">Apka PG {health.version ? `v${health.version}` : ''}</p>
    </>
  );
}

function NotFound() {
  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        Page not found
      </h1>
      <p class="lead">This address doesn’t exist in Apka PG.</p>
      <Link href="/" class="btn">
        Go to Home
      </Link>
    </>
  );
}

const ALL = '__all__';

/** Top of every screen: All PGs, each PG, and archived PGs last (brief B1). */
function PgSwitcher({ s }) {
  const list = s.profile.properties;
  const active = activePgs(s);
  const archived = list.filter((p) => p.archived);
  if (list.length <= 1) return <span class="pg-name">{list[0]?.name || ''}</span>;
  return (
    <label class="pg-switch">
      <span class="sr-only">Current PG</span>
      <select
        value={s.allMode ? ALL : s.propertyId}
        onChange={(e) => {
          const v = e.currentTarget.value;
          if (v === ALL) {
            selectAll();
            navigate('/');
          } else selectProperty(v);
        }}
      >
        {active.length > 1 && <option value={ALL}>All PGs</option>}
        {active.map((p) => (
          <option key={p.id} value={p.id} translate="no">
            {p.name}
          </option>
        ))}
        {archived.length > 0 && (
          <optgroup label="Archived (read-only)">
            {archived.map((p) => (
              <option key={p.id} value={p.id} translate="no">
                {p.name}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    </label>
  );
}

/** One-line notices at the top: archived PG, paused account, free trial ending. */
function AccountBanners({ s }) {
  const [dismissed, setDismissed] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('apka-pg:hidden-notices') || '[]');
    } catch {
      return [];
    }
  });
  const pg = currentProperty(s);
  const acc = s.profile.account;
  const out = [];
  if (acc.plan === 'paused')
    out.push(
      <p class="banner-note bad" role="alert" key="paused">
        Your Apka PG account is paused. You can look at everything, but nothing can be changed. Contact Apka
        PG to switch it back on.
      </p>,
    );
  else if (s.profile.user.is_owner && acc.plan === 'trial' && acc.trial_days_left <= 7)
    out.push(
      <p class="banner-note" role="status" key="trial">
        {acc.trial_days_left > 0
          ? `Free trial: ${acc.trial_days_left} day${acc.trial_days_left === 1 ? '' : 's'} left.`
          : 'Your free trial has ended.'}{' '}
        Contact Apka PG to keep going without a break.
      </p>,
    );
  else if (s.profile.user.is_owner && acc.plan === 'paying' && acc.paid_until) {
    const left = Math.round((new Date(acc.paid_until) - new Date(todayIndia())) / 864e5);
    if (left <= 7)
      out.push(
        <p class={`banner-note${left < 0 ? ' bad' : ''}`} role="status" key="paid">
          {left < 0
            ? `Your Apka PG plan ran out on ${formatDate(acc.paid_until)}.`
            : `Your Apka PG plan is paid until ${formatDate(acc.paid_until)}.`}{' '}
          Contact Apka PG to renew.
        </p>,
      );
  }
  for (const n of s.profile.announcements || [])
    if (!dismissed.includes(n.id))
      out.push(
        <div class={`banner-note announce${n.level === 'important' ? ' bad' : ''}`} role="status" key={n.id}>
          <p>
            <b>{n.title}</b> {n.body}
          </p>
          <button
            type="button"
            class="link-btn"
            aria-label={`Hide: ${n.title}`}
            onClick={() => {
              const next = [...dismissed, n.id].slice(-50);
              setDismissed(next);
              try {
                localStorage.setItem('apka-pg:hidden-notices', JSON.stringify(next));
              } catch {
                /* storage blocked: hidden until the page reloads */
              }
            }}
          >
            Hide
          </button>
        </div>,
      );
  if (pg?.archived && !s.allMode)
    out.push(
      <p class="banner-note" role="status" key="archived">
        {pg.name} is archived: you can look, but nothing can be changed.
      </p>,
    );
  return out.length ? <div class="wrap banners">{out}</div> : null;
}

const initials = (name) =>
  name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');

/** Moves to the top, sets the tab title and focuses the new screen's heading. */
function useScreenChange(path, title) {
  const mainRef = useRef(null);
  const first = useRef(true);
  useEffect(() => {
    document.title = title ? `${title} · Apka PG` : 'Apka PG';
    if (first.current) {
      first.current = false;
      return undefined;
    }
    window.scrollTo(0, 0);
    const t = setTimeout(
      () => mainRef.current?.querySelector('.page-title')?.focus({ preventScroll: true }),
      0,
    );
    return () => clearTimeout(t);
  }, [path, title]);
  return mainRef;
}

function Header({ children }) {
  return (
    <header class="top">
      <div class="top-row">{children}</div>
    </header>
  );
}

function SignedOutApp({ path, health, recheck }) {
  const signup = path === '/signup';
  const mainRef = useScreenChange(path, signup ? 'Create account' : 'Sign in');
  return (
    <div class="app auth">
      <a class="skip" href="#main">
        Skip to content
      </a>
      <Header>
        <span class="brand">
          <Logo />
          <span class="brand-name">Apka PG</span>
        </span>
        <LanguagePicker />
        <ThemeButton />
      </Header>
      <OfflineBanner health={health} onRetry={recheck} />
      <main id="main" ref={mainRef} class="auth-main">
        {signup ? <SignUp /> : <SignIn />}
      </main>
      <Toasts />
    </div>
  );
}

function JoinApp({ token }) {
  const mainRef = useScreenChange('/join', 'Join your team');
  return (
    <div class="app auth">
      <a class="skip" href="#main">
        Skip to content
      </a>
      <Header>
        <span class="brand">
          <Logo />
          <span class="brand-name">Apka PG</span>
        </span>
        <LanguagePicker />
        <ThemeButton />
      </Header>
      <main id="main" ref={mainRef} class="auth-main">
        <JoinPage token={token} />
      </main>
      <Toasts />
    </div>
  );
}

function SignedInApp({ path, s, health, recheck }) {
  const visible = SECTIONS.filter((x) => !x.permission || [].concat(x.permission).some((p) => can(s, p)));
  const section = findSection(path);
  const title = path === '/' ? null : section ? section.title || section.label : 'Not found';
  const mainRef = useScreenChange(path, title);

  const moreItems = visible.filter((x) => !x.primary);
  const primaryParent = visible.some((x) => x.primary && x.path === section?.parent);
  const isActive = (p) => {
    if (p === path) return true;
    if (primaryParent) return p === section.parent; // e.g. a tenant's page lights up "Tenants"
    if (p === MORE.path) {
      if (!section || section === MORE || section.primary) return false;
      return Boolean(section.extra) || moreItems.some((x) => x.path === section.path);
    }
    return false;
  };
  const sideActive = (p) => p === path || (section?.parent === p && p !== '/');

  let screen;
  const m = path.match(/^\/settings\/(pgs|staff|team|rooms)\/([^/]+)$/);
  const t = path.match(/^\/tenants\/([0-9a-f-]{36})(?:\/(edit|shift|move-out))?$/);
  const rc = path.match(/^\/receipts\/([0-9a-f-]{36})$/);
  const inv = path.match(/^\/invoices\/([0-9a-f-]{36})$/);
  const stl = path.match(/^\/settlements\/([0-9a-f-]{36})$/);
  // All PGs is for looking: a screen that works inside one PG first asks which one (brief B4.1).
  const onePgOnly =
    path !== '/' &&
    path !== '/account' &&
    path !== MORE.path &&
    (!path.startsWith('/settings') ||
      path.startsWith('/settings/rooms') ||
      path.startsWith('/settings/services'));
  if (s.allMode && onePgOnly) screen = <WhichPg s={s} title={title} />;
  else if (path === '/') screen = <Home health={health} onRetry={recheck} s={s} />;
  else if (path === '/account') screen = <Account />;
  else if (path === '/settings') screen = <SettingsHome />;
  else if (path === '/settings/team') screen = <TeamList />;
  else if (m && m[1] === 'pgs') screen = <PgForm id={m[2] === 'new' ? null : m[2]} />;
  else if (m && (m[1] === 'staff' || m[1] === 'team'))
    screen = <PersonForm id={m[2] === 'new' ? null : m[2]} />;
  else if (path === '/beds') screen = <BedMap />;
  else if (path === '/tenants') screen = <TenantsList />;
  else if (path === '/tenants/new') screen = <TenantAdd />;
  else if (path === '/tenants/import') screen = <TenantImport />;
  else if (t)
    screen =
      t[2] === 'edit' ? (
        <TenantEdit id={t[1]} />
      ) : t[2] === 'shift' ? (
        <ShiftBed id={t[1]} />
      ) : t[2] === 'move-out' ? (
        <SettlePage id={t[1]} />
      ) : (
        <TenantPage id={t[1]} />
      );
  else if (path === '/payments') screen = <Payments />;
  else if (path === '/payments/new') screen = <CollectPayment />;
  else if (path === '/deposits') screen = <DepositRegister />;
  else if (rc) screen = <ReceiptPage id={rc[1]} />;
  else if (path === '/billing') screen = <Billing />;
  else if (inv) screen = <InvoicePage id={inv[1]} />;
  else if (path === '/move-out') screen = <MoveOutHome />;
  else if (path === '/dues') screen = <Dues />;
  else if (path === '/desk') screen = <Desk />;
  else if (path === '/expenses') screen = <Expenses />;
  else if (path === '/reports') screen = <Reports />;
  else if (path === '/activity') screen = <Activity />;
  else if (stl) screen = <SettlementPage id={stl[1]} />;
  else if (path === '/settings/rooms') screen = <RoomsSetup />;
  else if (path === '/settings/services') screen = <ServicesSetup />;
  else if (path === '/welcome') screen = <ServicesSetup welcome />;
  else if (path === '/settings/rooms/new') screen = <RoomAdd />;
  else if (m && m[1] === 'rooms') screen = <RoomEdit id={m[2]} />;
  else if (section === MORE) screen = <MorePage health={health} items={moreItems} />;
  else if (section && section.blurb) screen = <Placeholder section={section} />;
  else screen = <NotFound />;

  return (
    <div class="app">
      <a class="skip" href="#main">
        Skip to content
      </a>
      <Header>
        <Link href="/" class="brand" aria-label="Apka PG home">
          <Logo />
          <span class="brand-name hide-phone">Apka PG</span>
        </Link>
        <PgSwitcher s={s} />
        <div class="top-actions">
          <Bell />
          <ThemeButton />
          <Link
            href="/account"
            class="avatar"
            aria-label={`Your account: ${s.profile.user.name}`}
            aria-current={path === '/account' ? 'page' : undefined}
          >
            {initials(s.profile.user.name)}
          </Link>
        </div>
      </Header>
      <OfflineBanner health={health} onRetry={recheck} />
      <AccountBanners s={s} />

      <div class="frame">
        <nav class="side" aria-label="Main menu">
          {GROUPS.map((g) => (
            <div class="side-group" key={g}>
              <p class="side-label">{g}</p>
              {visible
                .filter((x) => x.group === g)
                .map((x) => (
                  <Link key={x.path} href={x.path} aria-current={sideActive(x.path) ? 'page' : undefined}>
                    <Icon name={x.icon} />
                    <span>{x.title || x.label}</span>
                  </Link>
                ))}
            </div>
          ))}
        </nav>
        <main id="main" ref={mainRef} class="content">
          {screen}
        </main>
      </div>

      <nav class="bottom" aria-label="Main menu">
        {[...visible.filter((x) => x.primary), MORE].map((x) => (
          <Link key={x.path} href={x.path} aria-current={isActive(x.path) ? 'page' : undefined}>
            <Icon name={x.icon} />
            <span>{x.label}</span>
          </Link>
        ))}
      </nav>
      <Toasts />
    </div>
  );
}

function Splash({ error, onRetry }) {
  return (
    <div class="splash" role="status">
      <Logo size={56} />
      {error ? (
        <>
          <p>{error}</p>
          <button type="button" class="btn" onClick={onRetry}>
            Try again
          </button>
        </>
      ) : (
        <p class="mut">Loading Apka PG…</p>
      )}
    </div>
  );
}

export function App() {
  const path = useRoute();
  const s = useSession();
  const [health, recheck] = useHealth();

  useEffect(() => {
    refresh();
    // Opening the app again re-checks the sign-in (e.g. the owner switched this login off meanwhile).
    const onVisible = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);
  // Coming back online after a failed start: try again by itself.
  useEffect(() => {
    if (s.status === 'error' && health.server) refresh();
  }, [health.server, s.status]);
  // Signed in on the sign-in page (or after signing up): go Home.
  useEffect(() => {
    if (s.status === 'in' && (path === '/signin' || path === '/signup')) navigate('/', { replace: true });
  }, [s.status, path]);

  // A receipt or bill shared on WhatsApp opens for anyone with the link, signed in or not.
  const shared = path.match(/^\/r\/([A-Za-z0-9_-]{1,100})$/);
  if (shared)
    return (
      <>
        <PublicReceipt token={shared[1]} />
        <Toasts />
      </>
    );
  // The founder panel has its own sign-in, separate from customers'.
  if (path === '/founder' || path.startsWith('/founder/')) return <FounderApp path={path} />;
  // An invite link from WhatsApp opens the same way whether or not someone is signed in here.
  const join = path.match(/^\/join\/([A-Za-z0-9_-]{20,64})$/);
  if (join) return <JoinApp token={join[1]} />;
  if (s.status === 'loading') return <Splash />;
  if (s.status === 'error') return <Splash error={s.error} onRetry={refresh} />;
  if (s.status === 'out') return <SignedOutApp path={path} health={health} recheck={recheck} />;
  return <SignedInApp path={path} s={s} health={health} recheck={recheck} />;
}
