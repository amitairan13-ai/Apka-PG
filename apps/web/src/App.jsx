// App frame: header, side menu (laptop) or bottom bar (phone), offline banner, and the screens.
import { useEffect, useRef } from 'preact/hooks';
import { Icon, Logo } from './icons.jsx';
import { Link, useRoute } from './router.jsx';
import { findSection, GROUPS, MORE, SECTIONS } from './sections.js';
import { useTheme } from './theme.js';
import { describe, useHealth } from './useHealth.js';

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

function Home({ health, onRetry }) {
  const steps = SECTIONS.filter((s) => ['/settings', '/beds', '/tenants', '/payments'].includes(s.path)).sort(
    (a, b) => a.milestone - b.milestone,
  );
  const stepText = {
    '/settings': ['Add your PG', 'Name, address, UPI ID and billing day'],
    '/beds': ['Add rooms and beds', 'Floors, rooms and sharing'],
    '/tenants': ['Add your tenants', 'Or import them from Excel'],
    '/payments': ['Collect your first rent', 'Cash, UPI, bank, card or cheque'],
  };
  return (
    <>
      <p class="eyebrow">{greeting()}</p>
      <h1 class="page-title" tabIndex={-1}>
        Welcome to Apka PG
      </h1>
      <p class="lead">Rent, beds, tenants and deposits for your PG — in one place, on your phone.</p>
      <StatusLine health={health} onRetry={onRetry} />

      <h2>Get started</h2>
      <ol class="steps">
        {steps.map((s, i) => (
          <li key={s.path}>
            <Link href={s.path} class="step">
              <span class="step-no" aria-hidden="true">
                {i + 1}
              </span>
              <span class="step-body">
                <b>{stepText[s.path][0]}</b>
                <span class="mut">{stepText[s.path][1]}</span>
                <span class="tag">Coming soon</span>
              </span>
            </Link>
          </li>
        ))}
      </ol>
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

function MorePage({ health }) {
  const items = SECTIONS.filter((s) => !s.primary);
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

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export function App() {
  const path = useRoute();
  const [health, recheck] = useHealth();
  const section = findSection(path);
  const mainRef = useRef(null);
  const first = useRef(true);

  // New screen: top of page, tab title, and move keyboard/screen-reader focus to the heading.
  useEffect(() => {
    const name = section ? section.title || section.label : 'Page not found';
    document.title = path === '/' ? 'Apka PG' : `${name} · Apka PG`;
    if (first.current) {
      first.current = false;
      return;
    }
    window.scrollTo(0, 0);
    mainRef.current?.querySelector('.page-title')?.focus({ preventScroll: true });
  }, [path]);

  const isActive = (p) =>
    p === path ||
    (p === MORE.path && section && !section.primary && section.path !== '/' && section !== MORE);

  let screen;
  if (!section) screen = <NotFound />;
  else if (section === MORE) screen = <MorePage health={health} />;
  else if (section.path === '/') screen = <Home health={health} onRetry={recheck} />;
  else screen = <Placeholder section={section} />;

  return (
    <div class="app">
      <a class="skip" href="#main">
        Skip to content
      </a>
      <header class="top">
        <div class="top-row">
          <Link href="/" class="brand" aria-label="Apka PG home">
            <Logo />
            <span class="brand-name">Apka PG</span>
          </Link>
          <ThemeButton />
        </div>
      </header>
      <OfflineBanner health={health} onRetry={recheck} />

      <div class="frame">
        <nav class="side" aria-label="Main menu">
          {GROUPS.map((g) => (
            <div class="side-group" key={g}>
              <p class="side-label">{g}</p>
              {SECTIONS.filter((s) => s.group === g).map((s) => (
                <Link key={s.path} href={s.path} aria-current={s.path === path ? 'page' : undefined}>
                  <Icon name={s.icon} />
                  <span>{s.title || s.label}</span>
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
        {[...SECTIONS.filter((s) => s.primary), MORE].map((s) => (
          <Link key={s.path} href={s.path} aria-current={isActive(s.path) ? 'page' : undefined}>
            <Icon name={s.icon} />
            <span>{s.label}</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}
