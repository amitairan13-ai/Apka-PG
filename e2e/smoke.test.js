// End-to-end: the real server (production mode, built web app, fresh database) in a real browser.
// Phone (390 px) and laptop: sign up, PGs, staff, roles, sign out, navigation, theme, offline,
// no sideways scroll, no console errors, and an automatic accessibility scan (axe) on every screen.
/* global document, window */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { AxeBuilder } from '@axe-core/playwright';
import { createTestDatabase, freePort, TEST_SECRET, waitForServer } from '../apps/api/test/helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, 'e2e', 'screenshots');
const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1280, height: 800 };
const PASSWORD = 'Ghar#Pg2026';
const FOUNDER_MOBILE = '9811100000';

let db;
let server;
let browser;
let base;
let output = '';
let seq = 0;
const newMobile = () => `98${String(Date.now() % 1e4).padStart(4, '0')}${String(++seq).padStart(4, '0')}`;

before(async () => {
  db = await createTestDatabase();
  const port = await freePort();
  base = `http://localhost:${port}`; // "localhost" so the Secure sign-in cookie works without HTTPS
  server = spawn(process.execPath, ['apps/api/src/server.js'], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      DATABASE_URL: db.url,
      JWT_SECRET: TEST_SECRET,
      PORT: String(port),
      SIGNUPS_PER_IP_PER_HOUR: '1000',
      FOUNDER_MOBILE: FOUNDER_MOBILE,
      FOUNDER_PASSWORD: PASSWORD + 'F',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => (output += d));
  server.stderr.on('data', (d) => (output += d));
  assert.ok(await waitForServer(base, () => output, 60_000), `the app did not start:\n${output}`);
  browser = await chromium.launch();
  await mkdir(SHOTS, { recursive: true });
});

after(async () => {
  await browser?.close();
  server?.kill('SIGTERM');
  await new Promise((r) => (server ? server.on('exit', r) : r()));
  await db?.drop();
});

async function open(viewport, opts = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, ...opts });
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => {
    // A refused request (401/403/409…) logs a network line in Chrome; that's expected, not a bug.
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(e.message));
  return { context, page, problems };
}

async function noSidewaysScroll(page, where) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 0, `${where}: page scrolls sideways by ${overflow}px`);
}

async function noA11yProblems(page, where) {
  // Check what a person reads: after fade-ins end (a half-faded message is not "too faint").
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity),
  );
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  const bad = r.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target).join(' | ')})`);
  assert.deepEqual(bad, [], `${where}: accessibility problems`);
}

/** Full-page screenshot once any toast has gone (so it doesn't cover the content). */
async function shot(page, name) {
  await page
    .locator('.toast')
    .first()
    .waitFor({ state: 'detached', timeout: 10_000 })
    .catch(() => {});
  await page.screenshot({ path: path.join(SHOTS, name), fullPage: true });
}

const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const menu = (page) => page.getByRole('navigation', { name: 'Main menu' }).filter({ visible: true });

async function signUp(page, { name = 'Ravi Kumar', pg = 'Shanti PG' } = {}) {
  const mobile = newMobile();
  await page.goto(base + '/signup');
  await heading(page, 'Create your account').waitFor();
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Mobile number').fill(mobile);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Your PG’s name').fill(pg);
  await page.getByLabel('City').fill('Pune');
  await page.getByRole('button', { name: 'Create account' }).click();
  // Next comes "What does your PG offer?"; the defaults are fine here.
  await heading(page, 'What does your PG offer?').waitFor();
  await page.getByRole('button', { name: 'Skip, use defaults' }).click();
  await heading(page, pg).waitFor();
  return mobile;
}

async function signIn(page, mobile, password = PASSWORD) {
  await page.goto(base + '/signin');
  await heading(page, 'Sign in').waitFor();
  await page.getByLabel('Mobile number').fill(mobile);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('phone: owner signs up, adds a PG and a caretaker; the caretaker sees only what they may', async () => {
  const { context, page, problems } = await open(PHONE);
  await page.goto(base + '/');
  await heading(page, 'Sign in').waitFor();
  await noSidewaysScroll(page, 'sign in');
  await noA11yProblems(page, 'sign in');
  await page.screenshot({ path: path.join(SHOTS, 'phone-signin.png') });

  // Empty sign-up: every problem shown next to its field, focus on the first one.
  await page.getByRole('link', { name: 'Create your account' }).click();
  await heading(page, 'Create your account').waitFor();
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByText('Your name is required').waitFor();
  await page.getByText('Enter a 10-digit Indian mobile number').waitFor();
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    await page.getByLabel('Your name').getAttribute('id'),
  );
  await noA11yProblems(page, 'sign up with errors');
  await page.screenshot({ path: path.join(SHOTS, 'phone-signup-errors.png'), fullPage: true });

  const ownerMobile = await signUp(page);
  assert.equal(new URL(page.url()).pathname, '/');
  await page.getByText(/Good (morning|afternoon|evening), Ravi/).waitFor();
  await page.getByTestId('status').getByText('All systems working').waitFor();
  assert.equal(await menu(page).getByRole('link').count(), 5);
  await noSidewaysScroll(page, 'home');
  await noA11yProblems(page, 'home');
  await page.screenshot({ path: path.join(SHOTS, 'phone-home.png') });

  // Back button and deep links still work when signed in.
  await menu(page).getByRole('link', { name: 'Tenants' }).click();
  await heading(page, 'Tenants').waitFor();
  await page.goBack();
  await heading(page, 'Shanti PG').waitFor();

  // Settings via More → add a second PG.
  await menu(page).getByRole('link', { name: 'More' }).click();
  await page.getByRole('main').getByRole('link', { name: 'PG, team & settings' }).click();
  await heading(page, 'PG, team & settings').waitFor();
  assert.equal(await menu(page).getByRole('link', { name: 'More' }).getAttribute('aria-current'), 'page');
  await page.getByRole('link', { name: 'Add PG' }).click();
  await heading(page, 'Add a PG').waitFor();
  await page.getByLabel('PG name').fill('Green Valley PG');
  await page.getByLabel('UPI ID').fill('not a upi');
  await page.getByRole('button', { name: 'Add PG' }).click();
  await page.getByText('UPI ID looks like name@bank').waitFor();
  await page.getByLabel('UPI ID').fill('greenvalley@okhdfc');
  await noA11yProblems(page, 'add PG form');
  await page.getByRole('button', { name: 'Add PG' }).click();
  await page.getByText('PG added').waitFor();
  await heading(page, 'PG, team & settings').waitFor();

  // The header now has a PG switcher.
  const switcher = page.getByLabel('Current PG');
  await switcher.selectOption({ label: 'Green Valley PG' });
  await page.goto(base + '/');
  await heading(page, 'Green Valley PG').waitFor();
  await switcher.selectOption({ label: 'Shanti PG' });
  await heading(page, 'Shanti PG').waitFor();

  // Add a caretaker for Shanti PG only (Settings → Team & access → Add person).
  await page.goto(base + '/settings/team');
  await heading(page, 'Team & access').waitFor();
  await page.getByRole('link', { name: 'Add person' }).click();
  await heading(page, 'Add a person').waitFor();
  const careMobile = newMobile();
  await page.getByLabel('Name', { exact: true }).fill('Sunil Caretaker');
  await page.getByLabel('Mobile number').fill(careMobile);
  assert.equal(await page.getByRole('checkbox', { name: 'Shanti PG' }).isChecked(), true, 'current PG ready');
  assert.equal(await page.getByRole('checkbox', { name: 'Green Valley PG' }).isChecked(), false);
  assert.equal(
    await page.getByRole('radio', { name: 'Caretaker' }).getAttribute('aria-checked'),
    'true',
    'caretaker by default',
  );
  await page.getByText('I’ll set a password now', { exact: true }).click();
  assert.ok(await page.getByRole('radio', { name: 'I’ll set a password now' }).isChecked());
  await page.getByLabel('Their password').fill(PASSWORD);
  await noA11yProblems(page, 'add person form');
  await page.screenshot({ path: path.join(SHOTS, 'phone-add-staff.png'), fullPage: true });
  await page.getByRole('button', { name: 'Add person' }).click();
  await page.getByText('Sunil Caretaker added').waitFor();
  await page.getByRole('link', { name: /Sunil Caretaker/ }).waitFor();
  await noSidewaysScroll(page, 'team');
  await noA11yProblems(page, 'team');
  await page.screenshot({ path: path.join(SHOTS, 'phone-settings.png'), fullPage: true });

  // Sign out.
  await page
    .getByRole('link', { name: /Your account/ })
    .first()
    .click();
  await heading(page, 'Your account').waitFor();
  await noA11yProblems(page, 'account');
  await page.getByRole('button', { name: 'Sign out on this device' }).click();
  await heading(page, 'Sign in').waitFor();

  // Wrong password: one clear message.
  await signIn(page, careMobile, 'Wrong#Pass1');
  await page.getByText('Wrong mobile number or password').waitFor();

  // Caretaker: only Shanti PG, no Settings anywhere, owner screens refuse politely.
  await signIn(page, careMobile);
  await heading(page, 'Shanti PG').waitFor();
  assert.equal(await page.getByLabel('Current PG').count(), 0, 'one PG → no switcher');
  await menu(page).getByRole('link', { name: 'More' }).click();
  await heading(page, 'More').waitFor();
  assert.equal(await page.getByRole('main').getByRole('link', { name: 'PG, team & settings' }).count(), 0);
  await page.goto(base + '/settings/team/new');
  await page.getByText('You don’t have access to settings').waitFor();

  // The owner switches the caretaker off (from another phone); the caretaker is signed out.
  const owner = await open(PHONE);
  await signIn(owner.page, ownerMobile);
  await heading(owner.page, 'Green Valley PG').waitFor(); // new phone: first PG by name
  await owner.page.goto(base + '/settings/team');
  await owner.page.getByRole('link', { name: /Sunil Caretaker/ }).click();
  await heading(owner.page, 'Sunil Caretaker').waitFor();
  await noA11yProblems(owner.page, 'person edit');
  await owner.page.screenshot({ path: path.join(SHOTS, 'phone-staff-edit.png'), fullPage: true });
  await owner.page.getByRole('button', { name: 'Switch off Sunil Caretaker' }).click();
  await owner.page.getByRole('button', { name: 'Switch off', exact: true }).click();
  await owner.page.getByText('Sunil Caretaker switched off').waitFor();
  await owner.context.close();

  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await heading(page, 'Sign in').waitFor();
  await signIn(page, careMobile);
  await page.getByText('Your login is switched off. Please ask the owner.').waitFor();

  assert.deepEqual(problems, [], 'no console errors');
  await context.close();
});

test('laptop: side menu, owner settings, focus follows navigation, skip link', async () => {
  const { context, page, problems } = await open(LAPTOP);
  await signUp(page, { name: 'Meera Shah', pg: 'Lotus Girls PG' });
  const side = menu(page);
  assert.equal(await side.getByRole('link').count(), 13, 'side menu lists every screen for the owner');
  await noSidewaysScroll(page, 'laptop home');
  await noA11yProblems(page, 'laptop home');
  await page.screenshot({ path: path.join(SHOTS, 'laptop-home.png') });

  await side.getByRole('link', { name: 'PG, team & settings' }).click();
  await heading(page, 'PG, team & settings').waitFor();
  assert.equal(
    await page.evaluate(() => document.activeElement?.textContent),
    'PG, team & settings',
    'focus moves to the new screen’s heading',
  );
  await page.getByRole('link', { name: /^Lotus Girls PG/ }).click();
  await heading(page, 'Lotus Girls PG').waitFor();
  assert.equal(
    await side.getByRole('link', { name: 'PG, team & settings' }).getAttribute('aria-current'),
    'page',
    'parent stays highlighted',
  );
  await page.getByLabel('Address').fill('Plot 12, Baner Road');
  await page.getByLabel('GSTIN').fill('27abcde1234f1z5');
  // Facilities for the whole PG: tick laundry and Wi-Fi, add a note; they stay after saving.
  await page.getByRole('button', { name: 'Laundry service' }).click();
  await page.getByRole('button', { name: 'Wi-Fi' }).click();
  await page.getByLabel('Other facilities').fill('Veg meals 3 times a day');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('PG saved').waitFor();
  await page.getByRole('link', { name: /^Lotus Girls PG/ }).click();
  await heading(page, 'Lotus Girls PG').waitFor();
  assert.equal(
    await page.getByRole('button', { name: 'Laundry service' }).getAttribute('aria-pressed'),
    'true',
  );
  assert.equal(await page.getByRole('button', { name: 'Gym' }).getAttribute('aria-pressed'), 'false');
  assert.equal(await page.getByLabel('Other facilities').inputValue(), 'Veg meals 3 times a day');
  await page.goto(base + '/settings');
  await heading(page, 'PG, team & settings').waitFor();
  await page.screenshot({ path: path.join(SHOTS, 'laptop-settings.png') });

  await page.goto(base + '/');
  await heading(page, 'Lotus Girls PG').waitFor();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Skip to content');
  assert.deepEqual(problems, [], 'no console errors');
  await context.close();
});

test('theme: light → dark, remembered after reload, still accessible', async () => {
  const { context, page, problems } = await open(PHONE, { colorScheme: 'light' });
  await signUp(page, { pg: 'Dark Mode PG' });
  const btn = page.getByRole('button', { name: /^Theme:/ });
  await btn.click(); // same as phone → light
  await btn.click(); // light → dark
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.reload();
  await heading(page, 'Dark Mode PG').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.getByTestId('status').getByText('All systems working').waitFor();
  await noA11yProblems(page, 'dark home');
  await page.screenshot({ path: path.join(SHOTS, 'phone-home-dark.png') });
  await page.goto(base + '/settings');
  await heading(page, 'PG, team & settings').waitFor();
  await noA11yProblems(page, 'dark settings');
  await page.getByRole('button', { name: /^Theme:/ }).click(); // dark → same as phone
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), undefined);
  assert.deepEqual(problems, []);
  await context.close();
});

test('offline: a clear banner appears and clears by itself when the connection is back', async () => {
  const { context, page } = await open(PHONE);
  await signUp(page, { pg: 'Offline PG' });
  await page.getByTestId('status').getByText('All systems working').waitFor();

  await page.route('**/api/**', (route) => route.abort('connectionrefused'));
  await context.setOffline(true);
  await page
    .getByRole('alert')
    .getByText(/You’re offline/)
    .waitFor();
  assert.equal(await page.getByText(/You’re offline/).count(), 1, 'the warning is shown once, not twice');
  await noSidewaysScroll(page, 'offline banner');
  await page.screenshot({ path: path.join(SHOTS, 'phone-offline.png') });

  await page.unroute('**/api/**');
  await context.setOffline(false); // fires 'online' → the app re-checks by itself
  await page.getByTestId('status').getByText('All systems working').waitFor();
  assert.equal(await page.getByRole('alert').count(), 0, 'banner gone');
  await heading(page, 'Offline PG').waitFor();
  await context.close();
  assert.ok(!/"level":"error"/.test(output), 'no server errors:\n' + output);
});

test('installable: manifest and icons are served', async () => {
  const m = await fetch(base + '/manifest.webmanifest');
  assert.equal(m.status, 200);
  const manifest = await m.json();
  assert.equal(manifest.name, 'Apka PG');
  for (const icon of manifest.icons) {
    const r = await fetch(base + icon.src);
    assert.equal(r.status, 200, icon.src);
  }
  assert.equal((await fetch(base + '/apple-touch-icon.png')).status, 200);

  // The service worker starts, keeps the app's own files, and never keeps money or tenant data.
  const { context, page } = await open(PHONE);
  await signUp(page, { name: 'Kiran Rao', pg: 'Fast Stay PG' });
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await heading(page, 'Fast Stay PG').waitFor();
  await page.goto(base + '/account');
  await heading(page, 'Your account').waitFor();
  await page.getByRole('heading', { name: 'Install the app' }).waitFor();
  const kept = await page.evaluate(async () => {
    const out = [];
    const store = globalThis.caches;
    for (const name of await store.keys())
      for (const req of await (await store.open(name)).keys()) out.push(new URL(req.url).pathname);
    return out;
  });
  assert.ok(kept.includes('/'), 'the app page is kept for a fast start');
  assert.ok(
    kept.some((p) => p.startsWith('/assets/')),
    'scripts and styles are kept',
  );
  assert.deepEqual(
    kept.filter((p) => p.startsWith('/api')),
    [],
    'no money or tenant data on the device',
  );

  // Offline: the app still opens (and says it is offline) instead of a browser error page.
  await context.setOffline(true);
  await page.goto(base + '/');
  await page.locator('#app').waitFor();
  await context.setOffline(false);
  await context.close();
});

test('rooms & beds: owner sets up floors and rooms, uses the bed map; staff only look', async () => {
  const { context, page, problems } = await open(PHONE);
  await signUp(page, { name: 'Meena Shah', pg: 'Sai Residency' });

  // Home sends the owner to set up rooms; the bed map is empty with a way to start.
  await menu(page).getByRole('link', { name: 'Beds' }).click();
  await heading(page, 'Bed map').waitFor();
  await page.getByText('No rooms yet.').waitFor();
  await page.getByRole('link', { name: 'Set up rooms' }).click();
  await heading(page, 'Rooms & beds').waitFor();

  // Floors: quick add two, type one, reorder.
  await page.getByRole('button', { name: '+ 1st floor' }).click();
  await page.getByText('1st floor added').waitFor();
  await page.getByRole('button', { name: '+ Ground floor' }).click();
  await page.getByText('Ground floor added').first().waitFor();
  await page.getByLabel('Add a floor', { exact: true }).fill('1st floor');
  await page.getByRole('button', { name: 'Add floor' }).click();
  await page.getByText('This PG already has a floor with this name').waitFor();
  await page.getByRole('button', { name: 'Move Ground floor up' }).click();
  await page.waitForFunction(() =>
    /Ground floor[\s\S]*1st floor/.test(document.querySelector('.floor-list')?.innerText || ''),
  );
  await noA11yProblems(page, 'rooms setup');

  // Add 101–106 on the 1st floor, triple sharing, AC, ₹8,000.
  await page.getByRole('link', { name: 'Add rooms' }).click();
  await heading(page, 'Add rooms').waitFor();
  await page.getByRole('button', { name: 'Add room' }).click();
  await page.getByText('Enter the room number').waitFor();
  await page.getByText('Enter the rent for one bed, like 8000').waitFor();
  await page.getByText('Several in a row').click();
  await page.getByLabel('From').fill('106');
  await page.getByLabel('To').fill('101');
  await page.getByText('The last room number must be the same or higher than the first').waitFor();
  await page.getByLabel('From').fill('101');
  await page.getByLabel('To').fill('106');
  await page.getByLabel('Floor').selectOption({ label: '1st floor' });
  await page.getByLabel('Sharing').selectOption('3');
  await page.getByText('6 rooms: 101, 102, 103, 104, 105, 106 — 18 beds').waitFor();
  await page.getByText('AC', { exact: true }).click();
  await page.getByLabel('Rent per bed, per month').fill('8,000');
  // A wardrobe in every room; then room by room: 105 single for a moment, 106 gets its own extras.
  await page.getByRole('button', { name: 'Wardrobe' }).click();
  await page.getByText('All rooms are the same.', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Change room 105' }).click();
  await page.getByLabel('Sharing in room 105').selectOption('1');
  await page.getByText('6 rooms: 101, 102, 103, 104, 105, 106 — 16 beds').waitFor();
  await page.getByRole('button', { name: 'Make room 105 the same as the others' }).click();
  await page.getByText('6 rooms: 101, 102, 103, 104, 105, 106 — 18 beds').waitFor();
  await page.getByRole('button', { name: 'Done room 105' }).click();
  await page.getByRole('button', { name: 'Change room 106' }).click();
  const r106 = page.locator('.rbr').filter({ hasText: '106' });
  await r106.getByRole('button', { name: 'TV' }).click();
  await r106.getByRole('group', { name: 'Balcony' }).getByText('Yes').click();
  await page.getByLabel('Rent per bed in room 106').fill('9000');
  await page.getByText('1 room is different from the rest.').waitFor();
  await r106.getByText('₹9,000 a bed · Wardrobe, TV · own settings').waitFor();
  assert.equal(
    await page.locator('.rbr').filter({ hasText: '105' }).getByText('₹8,000 a bed · Wardrobe').count(),
    1,
    'room 105 keeps the shared details',
  );
  await noSidewaysScroll(page, 'add rooms');
  await noA11yProblems(page, 'add rooms');
  await page.screenshot({ path: path.join(SHOTS, 'phone-add-rooms.png'), fullPage: true });
  await page.getByRole('button', { name: 'Add 6 rooms' }).click();
  await page.getByText('6 rooms added with 18 beds').waitFor();
  await heading(page, 'Rooms & beds').waitFor();

  // One more room on the ground floor: single, non-AC, fixed electricity. Same number refused.
  await page.getByRole('link', { name: 'Add rooms' }).click();
  await heading(page, 'Add rooms').waitFor();
  await page.getByLabel('Room number').fill('101');
  await page.getByLabel('Floor').selectOption({ label: '1st floor' });
  await page.getByLabel('Rent per bed, per month').fill('8000');
  await page.getByRole('button', { name: 'Add room' }).click();
  await page.getByText('Room 101 already exists in this PG').waitFor();
  await page.getByLabel('Room number').fill('g1');
  await page.getByLabel('Floor').selectOption({ label: 'Ground floor' });
  await page.getByLabel('Sharing').selectOption('1');
  await page.getByLabel('Rent per bed, per month').fill('12000.50');
  await page.getByText('Fixed per bed').click();
  await page.getByLabel('Electricity per bed, per month').fill('500');
  await page.getByRole('button', { name: 'Add room' }).click();
  await page.getByText('Room G1 added with 1 bed').waitFor();
  await page.screenshot({ path: path.join(SHOTS, 'phone-rooms-setup.png'), fullPage: true });

  // Edit room 106: 3 → 4 beds, new rent.
  await page.getByRole('link', { name: /^Room 106/ }).click();
  await heading(page, 'Room 106').waitFor();
  await page.getByText('Triple · AC · Attached bath · Balcony · Wardrobe, TV').waitFor();
  assert.equal(await page.getByLabel('Rent per bed, per month').inputValue(), '9000');
  await page.getByLabel('Sharing').selectOption('4');
  await page.getByText('Adds a bed.').waitFor();
  await page.getByLabel('Rent per bed, per month').fill('7500');
  await noA11yProblems(page, 'edit room');
  await page.screenshot({ path: path.join(SHOTS, 'phone-edit-room.png'), fullPage: true });
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Room 106 saved').waitFor();

  // Bed map: 7 rooms, 20 beds, all vacant; filters; tap a bed.
  await menu(page).getByRole('link', { name: 'Beds' }).click();
  await heading(page, 'Bed map').waitFor();
  await page.locator('.bed').first().waitFor();
  const kpi = (name) => page.locator('.kpi').filter({ hasText: name }).locator('dd');
  assert.equal(await kpi('Beds').textContent(), '20');
  assert.equal(await kpi('Vacant').textContent(), '20');
  assert.equal(await kpi('Occupancy').textContent(), '0%');
  assert.equal(await page.locator('.bed').count(), 20);
  await noSidewaysScroll(page, 'bed map');
  await noA11yProblems(page, 'bed map');
  await page.screenshot({ path: path.join(SHOTS, 'phone-bed-map.png'), fullPage: true });

  await page.getByLabel('AC', { exact: true }).selectOption('no');
  await page.getByText('Showing 1 of 7 rooms.').waitFor();
  assert.equal(await page.locator('.bed').count(), 1);
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByLabel('Sharing').selectOption({ label: 'Triple' });
  await page.getByText('Showing 5 of 7 rooms.').waitFor();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  // A tenant who wants a TV: only room 106 has one.
  await page.getByRole('group', { name: 'Must have' }).getByRole('button', { name: 'TV' }).click();
  await page.getByText('Showing 1 of 7 rooms.').waitFor();
  assert.equal(await page.locator('.bed').count(), 4);
  await page.getByRole('button', { name: 'Clear filters' }).click();

  await page.getByRole('button', { name: 'Bed G1-1, Vacant' }).click();
  await page
    .getByText('Rent ₹12,000.50 a month. Electricity: fixed per bed (₹500 a bed).', { exact: false })
    .waitFor();
  await page.getByRole('table').getByText('Triple · AC · Attached bath').waitFor();

  // Home: rooms step done and today's figures.
  await menu(page).getByRole('link', { name: 'Home' }).click();
  await page.getByText('7 rooms, 20 beds').waitFor();
  await page.screenshot({ path: path.join(SHOTS, 'phone-home-beds.png'), fullPage: true });

  // A caretaker sees the bed map but no setup.
  const care = newMobile();
  await page.goto(base + '/settings/team/new');
  await heading(page, 'Add a person').waitFor();
  await page.getByLabel('Name').fill('Raju');
  await page.getByLabel('Mobile number').fill(care);
  await page.getByText('I’ll set a password now', { exact: true }).click();
  assert.ok(await page.getByRole('radio', { name: 'I’ll set a password now' }).isChecked());
  await page.getByLabel('Their password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Add person' }).click();
  await page.getByText('Raju added').waitFor();

  const staff = await open(PHONE);
  await signIn(staff.page, care);
  await heading(staff.page, 'Sai Residency').waitFor();
  await menu(staff.page).getByRole('link', { name: 'Beds' }).click();
  await heading(staff.page, 'Bed map').waitFor();
  await staff.page.locator('.bed').first().waitFor();
  assert.equal(await staff.page.locator('.bed').count(), 20);
  await staff.page.getByRole('button', { name: 'Bed 101-1, Vacant' }).click();
  assert.equal(
    await staff.page.getByRole('link', { name: /Edit room/ }).count(),
    0,
    'no edit link for staff',
  );
  await staff.page.goto(base + '/settings/rooms');
  await heading(staff.page, 'Rooms & beds').waitFor();
  await staff.page.getByText('You don’t have access to settings').waitFor();

  // Laptop view of the bed map.
  const lap = await open(LAPTOP);
  await lap.context.addCookies(await context.cookies());
  await lap.page.goto(base + '/beds');
  await heading(lap.page, 'Bed map').waitFor();
  await noSidewaysScroll(lap.page, 'laptop bed map');
  await lap.page.screenshot({ path: path.join(SHOTS, 'laptop-bed-map.png'), fullPage: true });

  for (const p of [problems, staff.problems, lap.problems]) assert.deepEqual(p, [], 'no console errors');
  await Promise.all([context.close(), staff.context.close(), lap.context.close()]);
  assert.ok(!/"level":"error"/.test(output), 'no server errors:\n' + output);
});

// A real 2×2 PNG, as a phone camera file would be (the app turns it into a JPEG before upload).
const PHOTO = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==',
  'base64',
);

test('tenants: add in steps (draft kept), photo, booking from the bed map, shift, cancel, import', async () => {
  const { context, page, problems } = await open(PHONE);
  await signUp(page, { name: 'Kavita Joshi', pg: 'Om Sai PG' });
  const me = await (await page.request.get(base + '/api/auth/me')).json();
  const pid = me.properties[0].id;
  const floor = await (
    await page.request.post(`${base}/api/properties/${pid}/floors`, { data: { name: 'Ground' } })
  ).json();
  const rooms = await page.request.post(`${base}/api/properties/${pid}/rooms`, {
    data: {
      floor_id: floor.id,
      room_nos: ['101', '102'],
      sharing: 3,
      ac: true,
      balcony: false,
      attached_bath: true,
      rent_per_bed: 800000,
      elec_mode: 'meter',
    },
  });
  assert.equal(rooms.status(), 201);

  // Empty list → add a tenant.
  await menu(page).getByRole('link', { name: 'Tenants' }).click();
  await heading(page, 'Tenants').waitFor();
  await page.getByText('No tenants yet.').waitFor();
  await noA11yProblems(page, 'tenants empty');
  await page.getByRole('link', { name: 'Add tenant' }).click();
  await heading(page, 'Add tenant').waitFor();

  // Draft: type a name, leave, come back — still there.
  await page.getByLabel('Full name').fill('Ananya Iyer');
  await page.waitForTimeout(600);
  await page.goto(base + '/tenants');
  await heading(page, 'Tenants').waitFor();
  await page.goto(base + '/tenants/new');
  await page.getByText('Your unfinished form was kept on this phone.').waitFor();
  assert.equal(await page.getByLabel('Full name').inputValue(), 'Ananya Iyer');

  // Jump to the end and save: the problems take us back to the right step.
  await page.getByRole('button', { name: /Step 4/ }).click();
  await page.getByRole('button', { name: 'Add tenant' }).click();
  await page.getByRole('heading', { name: '1. Person' }).waitFor();
  await page.getByText('Enter their mobile number').waitFor();
  await page.getByLabel('Mobile number').fill('98450 12345');
  await page.getByLabel('Guardian’s mobile').fill('9845098450');
  await noSidewaysScroll(page, 'add tenant step 1');
  await noA11yProblems(page, 'add tenant step 1');
  await page.screenshot({ path: path.join(SHOTS, 'phone-add-tenant-1.png'), fullPage: true });
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('heading', { name: '2. Bed & dates' }).waitFor();
  await page.getByLabel('Bed').selectOption({ label: '101-1 · Triple · AC · Attached bath · ₹8,000' });
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('heading', { name: '3. Rent & agreement' }).waitFor();
  assert.equal(await page.getByLabel('Rent per month').inputValue(), '8000', 'room rent filled in');
  assert.equal(
    await page.getByText('Enter the rent').count(),
    0,
    'no leftover message once the rent is filled in',
  );
  await page.getByLabel('Deposit agreed').fill('16,000');
  await page.getByText('Yearly', { exact: true }).click();
  await page.getByText(/Leave empty for 11 months/).waitFor();
  await noA11yProblems(page, 'add tenant step 3');
  await page.screenshot({ path: path.join(SHOTS, 'phone-add-tenant-3.png'), fullPage: true });
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('heading', { name: '4. ID' }).waitFor();
  await page.getByLabel('ID type').selectOption('aadhaar');
  await page.getByLabel('ID number').fill('1234 5678 9012');
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'front.png', mimeType: 'image/png', buffer: PHOTO });
  await page.getByAltText('Front preview').waitFor();
  await noA11yProblems(page, 'add tenant step 4');
  await page.getByRole('button', { name: 'Add tenant' }).click();
  await page.getByText('Ananya Iyer added to bed 101-1').waitFor();
  await heading(page, 'Ananya Iyer').waitFor();
  await page.getByText('Aadhaar XXXX XXXX 9012').waitFor();
  const img = page.getByAltText('ID front of Ananya Iyer');
  await img.waitFor();
  await page.waitForFunction(() => document.querySelector('.id-thumb')?.naturalWidth > 0);
  await noSidewaysScroll(page, 'tenant page');
  await noA11yProblems(page, 'tenant page');
  await page.screenshot({ path: path.join(SHOTS, 'phone-tenant-page.png'), fullPage: true });

  // The draft is gone after saving.
  await page.goto(base + '/tenants/new');
  await page.getByRole('heading', { name: '1. Person' }).waitFor();
  assert.equal(await page.getByText('Your unfinished form was kept').count(), 0);

  // Booking from the bed map: tap a vacant bed → "Add tenant to 102-1" with the bed already chosen.
  await menu(page).getByRole('link', { name: 'Beds' }).click();
  await page.getByRole('button', { name: 'Bed 101-1, Occupied, Ananya Iyer' }).waitFor();
  await page.getByRole('button', { name: 'Bed 102-1, Vacant' }).click();
  await page.getByRole('link', { name: 'Add tenant to 102-1' }).click();
  await page.getByLabel('Full name').fill('Rohan Das');
  await page.getByLabel('Mobile number').fill('9845054321');
  await page.getByRole('button', { name: 'Next' }).click();
  assert.equal(
    await page.getByLabel('Bed').evaluate((s) => s.options[s.selectedIndex].text),
    '102-1 · Triple · AC · Attached bath · ₹8,000',
  );
  const future = await page.evaluate(() => {
    const d = new Date(Date.now() + 330 * 60000 + 10 * 86400000);
    return d.toISOString().slice(0, 10);
  });
  await page.getByLabel('Move-in date').fill(future);
  await page.getByText('A future date: this is a booking.', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Book bed' }).click();
  await page.getByText('Rohan Das booked into bed 102-1').waitFor();

  // Shift Ananya to 101-3.
  await page.goto(base + '/tenants');
  await page.getByRole('link', { name: /Ananya Iyer/ }).click();
  await page.getByRole('link', { name: 'Shift bed' }).click();
  await heading(page, 'Shift Ananya Iyer').waitFor();
  await page.getByLabel('New bed').selectOption({ label: '101-3 · Triple · AC · Attached bath · ₹8,000' });
  await noA11yProblems(page, 'shift bed');
  await page.getByRole('button', { name: 'Shift bed' }).click();
  await page.getByText('Ananya Iyer moves to bed 101-3').waitFor();
  await heading(page, 'Ananya Iyer').waitFor();

  // Cancel Rohan's booking.
  await page.goto(base + '/tenants');
  await page.getByRole('button', { name: 'Booked' }).click();
  await page.getByRole('link', { name: /Rohan Das/ }).click();
  await page.getByRole('button', { name: 'Cancel booking' }).click();
  await page.getByRole('button', { name: 'Yes, cancel' }).click();
  await page
    .getByText('Enter the reason', { exact: false })
    .or(page.getByText('Reason is required'))
    .first()
    .waitFor();
  await page.getByLabel('Reason').fill('Changed plans');
  await page.getByRole('button', { name: 'Yes, cancel' }).click();
  await page.getByText('Rohan Das cancelled. The bed is free.').waitFor();
  await page.getByText('Cancelled: Changed plans').waitFor();

  // Import: a file with a problem → list; fixed file → preview → import.
  await page.goto(base + '/tenants/import');
  await heading(page, 'Import tenants').waitFor();
  const csv = (rows) => Buffer.from(['Name,Mobile,Room,Bed,Move-in date,Rent', ...rows].join('\n'));
  await page.locator('input[type=file]').setInputFiles({
    name: 'tenants.csv',
    mimeType: 'text/csv',
    buffer: csv(['Meera K,9845011122,102,2,01-11-2026,7500', 'Bad Room,9845011133,999,1,01-11-2026,']),
  });
  await page.getByText('Room 999 doesn’t exist in this PG').waitFor();
  await noA11yProblems(page, 'import errors');
  await page.screenshot({ path: path.join(SHOTS, 'phone-import-errors.png'), fullPage: true });
  await page.locator('input[type=file]').setInputFiles({
    name: 'tenants.csv',
    mimeType: 'text/csv',
    buffer: csv(['Meera K,9845011122,102,2,01-11-2026,7500', 'Sana Ali,9845011133,102,3,01-11-2026,']),
  });
  await page.getByRole('heading', { name: '2 tenants ready' }).waitFor();
  await page.screenshot({ path: path.join(SHOTS, 'phone-import-preview.png'), fullPage: true });
  await page.getByRole('button', { name: 'Import 2 tenants' }).click();
  await page.getByText('2 tenants imported').waitFor();
  await heading(page, 'Tenants').waitFor();
  await page.getByRole('link', { name: /Sana Ali/ }).waitFor();
  assert.equal(await page.locator('.menu-list li').count(), 3);
  await noSidewaysScroll(page, 'tenants list');
  await noA11yProblems(page, 'tenants list');
  await page.screenshot({ path: path.join(SHOTS, 'phone-tenants.png'), fullPage: true });

  // Bed map now shows names.
  await menu(page).getByRole('link', { name: 'Beds' }).click();
  await page.getByRole('button', { name: 'Bed 101-3, Occupied, Ananya Iyer' }).waitFor();
  await page.screenshot({ path: path.join(SHOTS, 'phone-bed-map-tenants.png'), fullPage: true });

  // A caretaker can add tenants but the rent is the room's.
  const care = newMobile();
  await page.request.post(`${base}/api/staff`, {
    data: { name: 'Raju', mobile: care, role: 'caretaker', password: PASSWORD, property_ids: [pid] },
  });
  const staff = await open(PHONE);
  await signIn(staff.page, care);
  await heading(staff.page, 'Om Sai PG').waitFor();
  await staff.page.goto(base + '/tenants/new');
  await staff.page.getByRole('button', { name: /Step 3/ }).click();
  assert.equal(await staff.page.getByLabel('Rent per month').isDisabled(), true);
  assert.equal(await staff.page.getByLabel('Monthly discount').count(), 0);
  await staff.page.goto(base + '/tenants/import');
  await staff.page.getByText('You don’t have access to settings').waitFor();

  for (const p of [problems, staff.problems]) assert.deepEqual(p, [], 'no console errors');
  await Promise.all([context.close(), staff.context.close()]);
  assert.ok(!/"level":"error"/.test(output), 'no server errors:\n' + output);
});

test('money: opening dues, collect by UPI, receipt, WhatsApp link, reverse, deposit, cancel with refund', async () => {
  const { context, page, problems } = await open(PHONE);
  // WhatsApp is outside this test: answer its address with a blank page and remember what was sent.
  const sent = [];
  await context.route('https://wa.me/**', (route) => {
    sent.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<title>WhatsApp</title>' });
  });
  await signUp(page, { name: 'Kavita Joshi', pg: 'Om Sai PG' });
  const me = await (await page.request.get(base + '/api/auth/me')).json();
  const pid = me.properties[0].id;
  const api = async (method, p, data) => {
    const r = await page.request[method](`${base}/api/properties/${pid}${p}`, { data });
    assert.ok(r.ok(), `${p}: ${r.status()} ${await r.text()}`);
    return r.json();
  };
  const floor = await api('post', '/floors', { name: 'Ground' });
  const rooms = await api('post', '/rooms', {
    floor_id: floor.id,
    room_nos: ['101', '102'],
    sharing: 2,
    ac: false,
    balcony: false,
    attached_bath: true,
    rent_per_bed: 800000,
    elec_mode: 'meter',
  });
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const later = new Date(Date.now() + 330 * 60_000 + 7 * 864e5).toISOString().slice(0, 10);
  const priya = await api('post', '/tenants', {
    name: 'Priya Nair',
    mobile: '9845011111',
    move_in: today,
    bed_id: rooms.rooms[0].beds[0].id,
    deposit_agreed: 1000000,
  });

  // Opening dues from before, on the tenant's page.
  await page.goto(`${base}/tenants/${priya.id}`);
  await heading(page, 'Priya Nair').waitFor();
  await page.getByRole('heading', { name: 'Account' }).waitFor();
  await page.getByLabel('More actions').selectOption('opening_dues');
  await page.getByLabel('Amount').fill('8,000');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('Opening dues', { exact: true }).waitFor();
  await page.getByText('Owes', { exact: false }).count();

  // Collect it by UPI: the UTR is required.
  await page.getByRole('link', { name: 'Collect payment' }).click();
  await heading(page, 'Collect payment').waitFor();
  assert.equal(await page.getByLabel('Amount').inputValue(), '8000', 'what they owe, filled in');
  await page.getByText('UPI', { exact: true }).click();
  await noA11yProblems(page, 'collect payment');
  await page.getByRole('button', { name: /Save ₹8,000 and make receipt/ }).click();
  await page.getByText('Enter the UTR / transaction number').waitFor();
  await page.getByLabel('UTR / transaction number').fill('4123 9876 5501');
  await page.screenshot({ path: path.join(SHOTS, 'phone-collect-payment.png'), fullPage: true });
  await page.getByRole('button', { name: /Save ₹8,000 and make receipt/ }).click();
  await heading(page, 'Receipt OSP/26-27/0001').waitFor();
  await page.getByText('Rupees Eight Thousand only').waitFor();
  await noSidewaysScroll(page, 'receipt');
  await noA11yProblems(page, 'receipt');
  await page.screenshot({ path: path.join(SHOTS, 'phone-receipt.png'), fullPage: true });
  await page.emulateMedia({ media: 'print' });
  await page.screenshot({ path: path.join(SHOTS, 'phone-receipt-print.png'), fullPage: true });
  assert.equal(
    await page.getByRole('button', { name: 'Share on WhatsApp' }).isVisible(),
    false,
    'buttons not printed',
  );
  await page.emulateMedia({ media: 'screen' });

  // Share on WhatsApp: the message carries a private link that opens without signing in.
  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Share on WhatsApp' }).click();
  await (await popup).waitForLoadState();
  await page.getByText('Shared link:').waitFor();
  assert.equal(sent.length, 1);
  const msg = decodeURIComponent(new URL(sent[0]).searchParams.get('text'));
  assert.match(sent[0], /^https:\/\/wa\.me\/919845011111\?/);
  assert.match(msg, /Receipt OSP\/26-27\/0001 — Om Sai PG/);
  const link = msg.match(/https?:\/\/\S+\/r\/[A-Za-z0-9_-]{43}/)[0];
  const visitor = await open(PHONE);
  await visitor.page.goto(link);
  await visitor.page.getByRole('article', { name: 'Receipt OSP/26-27/0001' }).waitFor();
  await visitor.page.getByText('Priya Nair').waitFor();
  assert.equal(
    await visitor.page.getByText('9845011111').count(),
    0,
    'no phone number on the shared receipt',
  );
  await noA11yProblems(visitor.page, 'shared receipt');
  await visitor.page.screenshot({ path: path.join(SHOTS, 'phone-shared-receipt.png'), fullPage: true });

  // Payments screen.
  await menu(page).getByRole('link', { name: 'Payments' }).click();
  await heading(page, 'Payments').waitFor();
  await page.getByText('Priya Nair').waitFor();
  await noSidewaysScroll(page, 'payments');
  await noA11yProblems(page, 'payments');
  await page.screenshot({ path: path.join(SHOTS, 'phone-payments.png'), fullPage: true });

  // Reverse it (the cheque bounced): the receipt says so, the shared link too.
  await page.getByRole('link', { name: /Priya Nair/ }).click();
  await heading(page, 'Receipt OSP/26-27/0001').waitFor();
  await page.getByRole('button', { name: 'Reverse this payment' }).click();
  await page.getByRole('button', { name: 'Yes, reverse' }).click();
  await page.getByText('Reason is required').waitFor();
  await page.getByLabel('Reason').fill('UPI payment failed');
  await page.getByRole('button', { name: 'Yes, reverse' }).click();
  await page.getByText(/Reversed on .* UPI payment failed/).waitFor();
  await visitor.page.reload();
  await visitor.page.getByText(/Reversed on/).waitFor();
  assert.equal(await visitor.page.getByText('UPI payment failed').count(), 0, 'reason stays private');

  // The bed map shows the dues corner again.
  await menu(page).getByRole('link', { name: 'Beds' }).click();
  await page.getByRole('button', { name: 'Bed 101-1, Occupied, Priya Nair, overdue dues' }).waitFor();

  // Deposit: collected from the tenant's page, on the register.
  await page.goto(`${base}/tenants/${priya.id}`);
  await page.getByRole('link', { name: 'Collect deposit' }).click();
  await heading(page, 'Collect deposit').waitFor();
  assert.equal(await page.getByLabel('Amount').inputValue(), '10000');
  await page.getByRole('button', { name: /Save ₹10,000 and make receipt/ }).click();
  await heading(page, 'Receipt OSP/26-27/0002').waitFor();
  await page.getByText('Security deposit').waitFor();
  await page.goto(`${base}/tenants/${priya.id}`);
  await page.getByRole('heading', { name: 'Statement' }).waitFor();
  await noSidewaysScroll(page, 'tenant account');
  await noA11yProblems(page, 'tenant account');
  await page.screenshot({ path: path.join(SHOTS, 'phone-tenant-account.png'), fullPage: true });
  await page.goto(`${base}/deposits`);
  await heading(page, 'Deposit register').waitFor();
  await page.getByRole('cell', { name: /Priya Nair/ }).waitFor();
  await noA11yProblems(page, 'deposit register');
  await page.screenshot({ path: path.join(SHOTS, 'phone-deposits.png'), fullPage: true });

  // A booking with a deposit is cancelled: part refunded, the rest kept.
  const rahul = await api('post', '/tenants', {
    name: 'Rahul Verma',
    mobile: '9845022222',
    move_in: later,
    bed_id: rooms.rooms[1].beds[0].id,
    deposit_agreed: 500000,
  });
  await api('post', `/tenants/${rahul.id}/entries`, {
    type: 'deposit',
    amount: 500000,
    mode: 'cash',
    date: today,
    idempotency_key: 'e2e-deposit-rahul-0001',
  });
  await page.goto(`${base}/tenants/${rahul.id}`);
  await page.getByRole('button', { name: 'Cancel booking' }).click();
  await page.getByText('Deposit held: ₹5,000').waitFor();
  await page.getByLabel('Reason').fill('Got a job in another city');
  await page.getByLabel('Refund to tenant').fill('3000');
  await page.getByText('₹2,000 is kept as a cancellation charge').waitFor();
  await page.getByText('Bank', { exact: true }).click();
  await page.getByLabel('UTR / transaction number').fill('NEFT991');
  await page.screenshot({ path: path.join(SHOTS, 'phone-cancel-deposit.png'), fullPage: true });
  await page.getByRole('button', { name: 'Yes, cancel' }).click();
  await page.getByText('Cancelled: Got a job in another city').waitFor();
  await page.getByText('Deposit refunded', { exact: true }).waitFor();
  await page
    .locator('.statement')
    .getByText(/Cancellation charge/)
    .first()
    .waitFor();
  await page.screenshot({ path: path.join(SHOTS, 'phone-cancelled-booking.png'), fullPage: true });

  // A caretaker collects but can't reverse or add charges.
  const care = newMobile();
  await page.request.post(`${base}/api/staff`, {
    data: { name: 'Raju', mobile: care, role: 'caretaker', password: PASSWORD, property_ids: [pid] },
  });
  const staff = await open(PHONE);
  await signIn(staff.page, care);
  await heading(staff.page, 'Om Sai PG').waitFor();
  await staff.page.goto(`${base}/tenants/${priya.id}`);
  await staff.page.getByRole('heading', { name: 'Statement' }).waitFor();
  assert.equal(await staff.page.getByLabel('More actions').count(), 0);
  assert.equal(await staff.page.getByRole('button', { name: 'Reverse' }).count(), 0);
  await staff.page.getByRole('link', { name: 'OSP/26-27/0002' }).click();
  await heading(staff.page, 'Receipt OSP/26-27/0002').waitFor();
  assert.equal(await staff.page.getByRole('button', { name: 'Reverse this payment' }).count(), 0);

  // Laptop: payments with the side menu.
  const lap = await open(LAPTOP);
  await signIn(lap.page, me.user.mobile.replace(/^\+91/, ''));
  await heading(lap.page, 'Om Sai PG').waitFor();
  await lap.page.goto(`${base}/payments`);
  await heading(lap.page, 'Payments').waitFor();
  await lap.page.getByText('Rahul Verma').waitFor();
  await noA11yProblems(lap.page, 'laptop payments');
  await lap.page.screenshot({ path: path.join(SHOTS, 'laptop-payments.png'), fullPage: true });

  for (const p of [problems, visitor.problems, staff.problems, lap.problems])
    assert.deepEqual(p, [], 'no console errors');
  await Promise.all([context.close(), visitor.context.close(), staff.context.close(), lap.context.close()]);
  assert.ok(!/"level":"error"/.test(output), 'no server errors:\n' + output);
});

test('billing: meter readings, preview, make bills, bill page, WhatsApp link, late fees, change rent', async () => {
  const { context, page, problems } = await open(PHONE);
  const sent = [];
  await context.route('https://wa.me/**', (route) => {
    sent.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<title>WhatsApp</title>' });
  });
  await signUp(page, { name: 'Meena Shah', pg: 'Om Sai PG' });
  const me = await (await page.request.get(base + '/api/auth/me')).json();
  const pid = me.properties[0].id;
  const api = async (method, p, data) => {
    const r = await page.request[method](`${base}/api/properties/${pid}${p}`, { data });
    assert.ok(r.ok(), `${p}: ${r.status()} ${await r.text()}`);
    return r.json();
  };
  const ym = (n) => {
    const d = new Date(Date.now() + 330 * 60_000);
    const i = d.getUTCFullYear() * 12 + d.getUTCMonth() + n;
    return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
  };
  const [prev, now] = [ym(-1), ym(0)];
  const r = await page.request.patch(`${base}/api/properties/${pid}`, {
    data: { first_bill_month: prev, upi_id: 'omsaipg@okhdfc' },
  });
  assert.ok(r.ok());
  const floor = await api('post', '/floors', { name: 'Ground' });
  const meter = await api('post', '/rooms', {
    floor_id: floor.id,
    room_nos: ['101'],
    sharing: 2,
    ac: true,
    balcony: false,
    attached_bath: true,
    rent_per_bed: 800000,
    elec_mode: 'meter',
  });
  const fixed = await api('post', '/rooms', {
    floor_id: floor.id,
    room_nos: ['102'],
    sharing: 2,
    ac: false,
    balcony: false,
    attached_bath: true,
    rent_per_bed: 650000,
    elec_mode: 'fixed',
    elec_fixed_per_bed: 50000,
  });
  const add = (name, mobile, bed, extra = {}) =>
    api('post', '/tenants', { name, mobile, move_in: `${prev}-01`, bed_id: bed, ...extra });
  const priya = await add('Priya Nair', '9845011111', meter.rooms[0].beds[0].id);
  // Food here: only for those who want it (nobody by default); Priya pays ₹3,000 (her own amount).
  const food = (await api('get', '/services')).services.find((x) => x.key === 'food');
  await api('patch', `/services/${food.id}`, { mode: 'optin', default_opt_in: false, version: food.version });
  await api('put', `/tenants/${priya.id}/services/${food.id}`, {
    mode: 'amount',
    amount: 300000,
    reason: 'Agreed at move-in',
  });
  await add('Anjali Rao', '9845033333', meter.rooms[0].beds[1].id);
  await add('Sneha Iyer', '9845044444', fixed.rooms[0].beds[0].id, { monthly_discount: 50000 });
  // Last month's bills are already made (and now overdue).
  await api('post', `/billing/${prev}/generate`, {});

  // This month: Billing asks for last month's meter reading first.
  await menu(page).getByRole('link', { name: 'More' }).click();
  await page.getByRole('link', { name: 'Billing' }).click();
  await heading(page, 'Monthly billing').waitFor();
  await page.getByRole('heading', { name: /1\. Meter readings/ }).waitFor();
  await page.getByRole('button', { name: /Preview .* bills/ }).click();
  await page.getByText(/Enter .* meter readings first for room 101/).waitFor();
  await page.getByRole('button', { name: 'OK' }).click();
  const form = page.getByRole('form', { name: 'Room 101 meter' });
  await form.getByLabel('Opening').fill('1200');
  await form.getByLabel('Closing').fill('1100');
  await form.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Can’t be less than the opening reading').waitFor();
  await form.getByLabel('Closing').fill('1350');
  await page.getByText('150 units × ₹10 = ₹1,500').waitFor();
  await noA11yProblems(page, 'billing meter entry');
  await shot(page, 'phone-billing-meter.png');
  await form.getByRole('button', { name: 'Save' }).click();
  await page.getByText('1200 → 1350 = 150 units · ₹1,500').waitFor();

  // Preview: nothing saved yet; then make the bills.
  await page.getByRole('button', { name: /Preview .* bills/ }).click();
  await page.getByText('3 bills, ₹27,000 in all').waitFor();
  const row = page.locator('.preview-list li', { hasText: 'Priya Nair' });
  await row.locator('summary').click(); // open her lines
  await row.getByText(/Electricity, room 101: 150 units × ₹10, \d+ of \d+ bed-days/).waitFor();
  await noSidewaysScroll(page, 'billing preview');
  await noA11yProblems(page, 'billing preview');
  await shot(page, 'phone-billing-preview.png');
  await page.getByRole('button', { name: 'Make 3 bills' }).click();
  await page.getByText(/3 bills made for/).waitFor();
  await page.getByRole('heading', { name: /Bills of/ }).waitFor();
  await page.getByText('Room 101').first().waitFor();
  // The meter reading is now locked ("Billed"); wait for it rather than counting at once.
  await page.getByText('Billed', { exact: true }).first().waitFor();
  await noSidewaysScroll(page, 'billing month');
  await noA11yProblems(page, 'billing month');
  await shot(page, 'phone-billing.png');

  // The bill page: lines, UPI, print, WhatsApp with a private link.
  await page.getByRole('link', { name: /Priya Nair/ }).click();
  await heading(page, /^Bill OSP\/INV\//).waitFor();
  const article = page.getByRole('article', { name: /^Bill OSP\/INV\// });
  await article.getByText('Food').waitFor();
  await article.getByText('Pay by UPI to').waitFor();
  await noSidewaysScroll(page, 'bill');
  await noA11yProblems(page, 'bill');
  await shot(page, 'phone-bill.png');
  await page.emulateMedia({ media: 'print' });
  await shot(page, 'phone-bill-print.png');
  await page.emulateMedia({ media: 'screen' });
  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Share on WhatsApp' }).click();
  await (await popup).waitForLoadState();
  await page.getByText('Shared link:').waitFor();
  const msg = decodeURIComponent(new URL(sent[0]).searchParams.get('text'));
  assert.match(msg, /bill OSP\/INV\/\d\d-\d\d\/\d{4} — Om Sai PG/);
  assert.match(msg, /Pay by UPI to omsaipg@okhdfc/);
  const link = msg.match(/https?:\/\/\S+\/r\/[A-Za-z0-9_-]{43}/)[0];
  const visitor = await open(PHONE);
  await visitor.page.goto(link);
  await visitor.page.getByRole('article', { name: /^Bill OSP\/INV\// }).waitFor();
  assert.equal(await visitor.page.getByText('9845011111').count(), 0, 'no phone number on the shared bill');
  await noA11yProblems(visitor.page, 'shared bill');
  await shot(visitor.page, 'phone-shared-bill.png');

  // Last month: overdue → late fees, once.
  await page.goto(`${base}/billing?m=${prev}`);
  await heading(page, 'Monthly billing').waitFor();
  await page.getByRole('button', { name: 'Check late fees' }).click();
  await page.getByRole('button', { name: 'Add 3 late fees' }).click();
  await page.getByText('3 late fees added.').waitFor();
  await page.getByRole('button', { name: 'Check late fees' }).click();
  await page.getByText('No bill of this month is overdue without a late fee.').waitFor(); // once per bill
  await noA11yProblems(page, 'billing late fees');

  // Tenant page: bills with status, and Change rent from a month not yet billed.
  await page.goto(`${base}/tenants/${priya.id}`);
  await page.getByRole('heading', { name: 'Bills' }).waitFor();
  await page.getByRole('button', { name: 'Change rent' }).click();
  await page.getByLabel('From month').fill(now);
  await page.getByLabel('New rent a month').fill('8500');
  await page.getByRole('button', { name: 'Save new rent' }).click();
  await page.getByText(/is already billed/).waitFor();
  await page.getByLabel('From month').fill(ym(1));
  await page.getByRole('button', { name: 'Save new rent' }).click();
  await page.getByText(/₹8,500 a month from/).waitFor();
  await noSidewaysScroll(page, 'tenant bills');
  await noA11yProblems(page, 'tenant bills');
  await shot(page, 'phone-tenant-bills.png');

  // PG settings: billing rules; the bill period is locked now.
  await page.goto(`${base}/settings/pgs/${pid}`);
  await page.getByText('Monthly bills').waitFor();
  await page.getByText('From move-in date', { exact: true }).click();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText(/billing cycle can’t change/i).waitFor();
  await noA11yProblems(page, 'pg billing settings');
  await shot(page, 'phone-pg-billing-settings.png');

  // Laptop.
  const lap = await open(LAPTOP);
  await signIn(lap.page, me.user.mobile.replace(/^\+91/, ''));
  await heading(lap.page, 'Om Sai PG').waitFor();
  await lap.page.goto(`${base}/billing`);
  await lap.page.getByRole('heading', { name: /Bills of/ }).waitFor();
  await lap.page.getByText('Priya Nair').waitFor();
  await noA11yProblems(lap.page, 'laptop billing');
  await shot(lap.page, 'laptop-billing.png');

  for (const p of [problems, visitor.problems, lap.problems]) assert.deepEqual(p, [], 'no console errors');
  await Promise.all([context.close(), visitor.context.close(), lap.context.close()]);
  assert.ok(!/"level":"error"/.test(output), 'no server errors:\n' + output);
});

test('move-out: give notice with warnings, Move-out page, settle with live preview, statement, WhatsApp, bed freed', async () => {
  const { context, page, problems } = await open(PHONE);
  const sent = [];
  await context.route('https://wa.me/**', (route) => {
    sent.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<title>WhatsApp</title>' });
  });
  await signUp(page, { name: 'Meena Shah', pg: 'Om Sai PG' });
  const me = await (await page.request.get(base + '/api/auth/me')).json();
  const pid = me.properties[0].id;
  const api = async (method, p, data) => {
    const r = await page.request[method](`${base}/api/properties/${pid}${p}`, { data });
    assert.ok(r.ok(), `${p}: ${r.status()} ${await r.text()}`);
    return r.json();
  };
  const now = new Date(Date.now() + 330 * 60_000);
  const today = now.toISOString().slice(0, 10);
  const day = now.getUTCDate();
  const i = now.getUTCFullYear() * 12 + now.getUTCMonth() - 1;
  const prev = `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
  await page.request.patch(`${base}/api/properties/${pid}`, { data: { first_bill_month: prev } });
  const floor = await api('post', '/floors', { name: 'Ground' });
  const room = await api('post', '/rooms', {
    floor_id: floor.id,
    room_nos: ['101'],
    sharing: 2,
    ac: false,
    balcony: false,
    attached_bath: true,
    rent_per_bed: 800000,
    elec_mode: 'meter',
  });
  const priya = await api('post', '/tenants', {
    name: 'Priya Nair',
    mobile: '9845011111',
    move_in: `${prev}-01`,
    bed_id: room.rooms[0].beds[0].id,
    deposit_agreed: 1500000,
  });
  await api('post', '/tenants', {
    name: 'Anjali Rao',
    mobile: '9845033333',
    move_in: `${prev}-01`,
    bed_id: room.rooms[0].beds[1].id,
  });
  await api('post', `/billing/${prev}/generate`, {});
  await api('put', `/meter-readings/${prev}/${room.rooms[0].id}`, { opening: 1000, closing: 1300 });
  for (const [type, amount, k] of [
    ['deposit', 1500000, 'e2e-moveout-deposit-01'],
    ['payment', 800000, 'e2e-moveout-payment-01'],
  ])
    await api('post', `/tenants/${priya.id}/entries`, {
      type,
      amount,
      mode: 'cash',
      date: today,
      idempotency_key: k,
    });

  // Give notice: the short-notice warning shows before saving.
  await page.goto(`${base}/tenants/${priya.id}`);
  await heading(page, 'Priya Nair').waitFor();
  await page.getByRole('button', { name: 'Give notice' }).click();
  const noticeForm = page.getByRole('form', { name: 'Give notice' });
  const fiveAgo = new Date(now.getTime() - 5 * 864e5).toISOString().slice(0, 10);
  await noticeForm.getByLabel('Notice given on').fill(fiveAgo);
  await noticeForm.getByLabel('Moving out on').fill(today);
  await page.getByText(/this gives 5, so 25 days short/).waitFor();
  await noA11yProblems(page, 'give notice');
  await shot(page, 'phone-give-notice.png');
  await noticeForm.getByRole('button', { name: 'Save notice' }).click();
  await page.getByText(/Gave notice on/).waitFor();
  await page.getByText('On notice', { exact: true }).first().waitFor();

  // The Move-out page lists her.
  await menu(page).getByRole('link', { name: 'More' }).click();
  await page.getByRole('link', { name: 'Move-out' }).click();
  await heading(page, 'Notice & move-out').waitFor();
  await page.getByRole('link', { name: /Priya Nair/ }).waitFor();
  await noSidewaysScroll(page, 'move-out page');
  await noA11yProblems(page, 'move-out page');
  await shot(page, 'phone-move-out.png');

  // Settle with the live preview.
  await page.getByRole('link', { name: /Priya Nair/ }).click();
  await page.getByRole('link', { name: 'Move out & settle' }).click();
  await heading(page, 'Move out: Priya Nair').waitFor();
  await page.getByRole('heading', { name: 'Settlement' }).waitFor();
  await page.getByText(/Short notice: 25 of 30 days/).waitFor();
  if (day > 1) {
    await page.getByLabel('Room 101: reading on the move-out day').fill('1340');
    await page.getByText(/Electricity, room 101/).waitFor();
  }
  await page.getByRole('button', { name: '+ Add a charge' }).click();
  await page.getByLabel('Charge 1: what for').fill('Broken chair');
  await page.getByLabel('Amount').fill('500');
  await page.locator('.settle-lines').getByText('Broken chair').waitFor();
  await page.getByRole('button', { name: /^Settle/ }).click();
  await page.getByText('Tick all three before settling').waitFor();
  for (const c of ['Room inspected', 'Keys returned', 'Belongings removed']) await page.getByText(c).click();
  const refundButton = page.getByRole('button', { name: /^Settle and refund/ });
  if (await refundButton.count()) {
    await page.getByText('UPI', { exact: true }).click();
    await page.getByLabel('UTR / transaction number').fill('5501 2233');
  }
  await noSidewaysScroll(page, 'settle');
  await noA11yProblems(page, 'settle');
  await shot(page, 'phone-settle.png');
  await page.getByRole('button', { name: /^Settle/ }).click();
  await heading(page, 'Settlement: Priya Nair').waitFor();
  await page.getByRole('article', { name: 'Settlement of Priya Nair' }).waitFor();
  await noSidewaysScroll(page, 'settlement');
  await noA11yProblems(page, 'settlement');
  await shot(page, 'phone-settlement.png');
  await page.getByRole('button', { name: 'Undo this settlement' }).waitFor();

  // WhatsApp: a private link, no phone number on it.
  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Share on WhatsApp' }).click();
  await (await popup).waitForLoadState();
  await page.getByText('Shared link:').waitFor();
  const msg = decodeURIComponent(new URL(sent[0]).searchParams.get('text'));
  assert.match(msg, /Move-out settlement — Om Sai PG/);
  const link = msg.match(/https?:\/\/\S+\/r\/[A-Za-z0-9_-]{43}/)[0];
  const visitor = await open(PHONE);
  await visitor.page.goto(link);
  await visitor.page.getByRole('article', { name: 'Settlement of Priya Nair' }).waitFor();
  assert.equal(await visitor.page.getByText('9845011111').count(), 0);
  await noA11yProblems(visitor.page, 'shared settlement');
  await shot(visitor.page, 'phone-shared-settlement.png');

  // The bed is free; the tenant page says she moved out.
  await page.goto(`${base}/beds`);
  await page.getByRole('button', { name: /^Bed 101-1, Vacant/ }).waitFor();
  await page.goto(`${base}/tenants/${priya.id}`);
  await page.getByRole('link', { name: 'Settlement statement' }).waitFor();

  // Laptop.
  const lap = await open(LAPTOP);
  await signIn(lap.page, me.user.mobile.replace(/^\+91/, ''));
  await heading(lap.page, 'Om Sai PG').waitFor();
  await lap.page.goto(`${base}/move-out`);
  await lap.page.getByRole('heading', { name: 'Moved out in the last 90 days' }).waitFor();
  await lap.page.getByText('Priya Nair').first().waitFor();
  await noA11yProblems(lap.page, 'laptop move-out');
  await shot(lap.page, 'laptop-move-out.png');

  for (const p of [problems, visitor.problems, lap.problems]) assert.deepEqual(p, [], 'no console errors');
  await Promise.all([context.close(), visitor.context.close(), lap.context.close()]);
  assert.ok(!/"level":"error"/.test(output), 'no server errors:\n' + output);
});

test('dues, desk, expenses, reports, activity and Home: the whole day of a PG owner', async () => {
  const { context, page, problems } = await open(PHONE);
  const sent = [];
  await context.route('https://wa.me/**', (route) => {
    sent.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<title>WhatsApp</title>' });
  });
  await signUp(page, { name: 'Kavita Joshi', pg: 'Sai Krupa PG' });
  const me = await (await page.request.get(base + '/api/auth/me')).json();
  const pid = me.properties[0].id;
  const api = async (method, p, data) => {
    const r = await page.request[method](
      `${base}/api${p.startsWith('/') && !p.startsWith('/staff') ? `/properties/${pid}${p}` : p}`,
      { data },
    );
    assert.ok(r.ok(), `${p}: ${r.status()} ${await r.text()}`);
    return r.json();
  };
  const now = new Date(Date.now() + 330 * 60_000);
  const today = now.toISOString().slice(0, 10);
  const ago = (n) => new Date(now.getTime() - n * 864e5).toISOString().slice(0, 10);
  await page.request.patch(`${base}/api/properties/${pid}`, { data: { upi_id: 'saikrupa@okaxis' } });
  const floor = await api('post', '/floors', { name: 'Ground' });
  const room = await api('post', '/rooms', {
    floor_id: floor.id,
    room_nos: ['G01'],
    sharing: 3,
    ac: false,
    balcony: true,
    attached_bath: true,
    rent_per_bed: 650000,
    elec_mode: 'none',
  });
  const beds = room.rooms[0].beds.map((b) => b.id);
  const rahul = await api('post', '/tenants', {
    name: 'Rahul Verma',
    mobile: '9845022222',
    move_in: ago(40),
    bed_id: beds[0],
  });
  await api('post', '/tenants', {
    name: 'Imran Shaikh',
    mobile: '9845044444',
    move_in: ago(40),
    bed_id: beds[1],
  });
  await api('post', `/tenants/${rahul.id}/entries`, {
    type: 'opening_dues',
    amount: 650000,
    date: ago(35),
    note: 'Last month rent',
    idempotency_key: 'e2e-dues-opening-0001',
  });
  await api('post', `/tenants/${rahul.id}/entries`, {
    type: 'payment',
    amount: 200000,
    mode: 'cash',
    date: today,
    idempotency_key: 'e2e-dues-payment-0001',
  });

  // Home: live summary.
  await page.goto(base + '/');
  await page.getByRole('heading', { name: 'Highest dues' }).waitFor();
  await page.getByText('Rahul Verma').first().waitFor();
  await noSidewaysScroll(page, 'home');
  await noA11yProblems(page, 'home');
  await shot(page, 'phone-home.png');

  // Dues: remind on WhatsApp, with the UPI ID; it is recorded.
  await menu(page).getByRole('link', { name: 'More' }).click();
  await page.getByRole('link', { name: 'Dues & reminders' }).click();
  await heading(page, 'Dues & reminders').waitFor();
  await page.getByText('35 days late').waitFor();
  await page.getByText('Not reminded yet').waitFor();
  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Remind Rahul Verma on WhatsApp' }).click();
  await (await popup).waitForLoadState();
  await page.getByText(/^Reminded /).waitFor();
  const msg = decodeURIComponent(new URL(sent[0]).searchParams.get('text'));
  assert.match(
    msg,
    /Hi Rahul, this is Sai Krupa PG\. Your pending amount is ₹4,500 for bed G01-1\. Please pay by UPI to saikrupa@okaxis/,
  );
  assert.match(sent[0], /wa\.me\/919845022222/);
  await page.getByRole('heading', { name: 'Paperwork pending' }).waitFor();
  await noSidewaysScroll(page, 'dues');
  await noA11yProblems(page, 'dues');
  await shot(page, 'phone-dues.png');

  // Desk: complaint start → resolve; visitor in → out; notice.
  await page.goto(base + '/desk');
  await heading(page, 'Front desk').waitFor();
  await page.getByRole('button', { name: '+ Complaint' }).click();
  const cf = page.getByRole('form', { name: 'New complaint' });
  await cf.getByLabel('Category').selectOption('plumbing');
  await cf.getByLabel('Room').selectOption({ label: 'G01' });
  await cf.getByLabel('What is wrong').fill('Bathroom tap leaking');
  await cf.getByRole('button', { name: 'Log complaint' }).click();
  await page.getByText('Bathroom tap leaking').waitFor();
  await page.getByRole('button', { name: 'Start' }).click();
  await page.getByText('In progress', { exact: true }).waitFor();
  await page.getByRole('button', { name: '+ Visitor' }).click();
  const vf = page.getByRole('form', { name: 'Visitor in' });
  await vf.getByLabel('Visitor name').fill('Mr. Shaikh (father)');
  await vf.getByLabel('Visiting').selectOption({ label: 'Imran Shaikh · G01-2' });
  await vf.getByRole('button', { name: 'Sign in' }).click();
  await page.getByText('Inside', { exact: true }).waitFor();
  await page.getByRole('button', { name: '+ Notice' }).click();
  const nf = page.getByRole('form', { name: 'Post a notice' });
  await nf.getByLabel('Notice').fill('Water supply off on Sunday, 10 am to 1 pm.');
  await nf.getByRole('button', { name: 'Post' }).click();
  await page.getByText('Water supply off on Sunday, 10 am to 1 pm.').waitFor();
  await noSidewaysScroll(page, 'desk');
  await noA11yProblems(page, 'desk');
  await shot(page, 'phone-desk.png');
  await page.getByRole('button', { name: 'Resolve' }).click();
  await page.getByText('Resolved', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Sign out Mr. Shaikh (father)' }).click();
  await page.getByText('Inside', { exact: true }).waitFor({ state: 'detached' });

  // Expenses: add, then void with a reason (stays on the list).
  await page.goto(base + '/expenses');
  await heading(page, 'Expenses').waitFor();
  await page.getByRole('button', { name: '+ Add expense' }).click();
  const ef = page.getByRole('form', { name: 'Add expense' });
  await ef.getByLabel('Category').selectOption('food');
  await ef.getByLabel('Amount').fill('1250');
  await ef.getByLabel('Note').fill('Vegetables for the week');
  await ef.getByRole('button', { name: 'Save expense' }).click();
  await page.getByText('Vegetables for the week').waitFor();
  await page.getByRole('button', { name: '+ Add expense' }).click();
  await ef.getByLabel('Category').selectOption('repairs');
  await ef.getByLabel('Amount').fill('800');
  await ef.getByRole('button', { name: 'Save expense' }).click();
  await page.getByText('Repairs & maintenance').first().waitFor();
  await page
    .locator('.card', { hasText: 'Repairs & maintenance' })
    .getByRole('button', { name: 'Void' })
    .click();
  await page.getByLabel('Why void it?').fill('Paid by the building owner');
  await page.getByRole('button', { name: 'Void expense' }).click();
  await page.getByText('Paid by the building owner').waitFor();
  await page.locator('.kpi', { hasText: 'Spent in' }).getByText('₹1,250').waitFor();
  await noSidewaysScroll(page, 'expenses');
  await noA11yProblems(page, 'expenses');
  await shot(page, 'phone-expenses.png');

  // Reports.
  await page.goto(base + '/reports');
  await heading(page, 'Reports').waitFor();
  await page.getByRole('heading', { name: 'Occupancy by room type (today)' }).waitFor();
  await page.getByRole('row', { name: /Non-AC · 3-sharing · balcony 3 2 0 1/ }).waitFor();
  await noSidewaysScroll(page, 'reports');
  await noA11yProblems(page, 'reports');
  await shot(page, 'phone-reports.png');

  // Activity log: every step above is there.
  await page.goto(base + '/activity');
  await heading(page, 'Activity log').waitFor();
  for (const a of [
    'Expense voided',
    'Complaint updated',
    'Visitor out',
    'Notice posted',
    'Reminded about dues',
  ])
    await page.getByText(a, { exact: true }).first().waitFor();
  await noA11yProblems(page, 'activity');
  await shot(page, 'phone-activity.png');

  // A caretaker: dues and desk, but no expenses, reports or activity.
  const care = newMobile();
  await api('post', '/staff', {
    name: 'Ramesh K',
    mobile: care,
    role: 'caretaker',
    password: PASSWORD,
    property_ids: [pid],
  });
  const c = await open(PHONE);
  await signIn(c.page, care);
  await menu(c.page).getByRole('link', { name: 'More' }).click();
  await heading(c.page, 'More').waitFor();
  await c.page.getByRole('link', { name: 'Front desk' }).waitFor();
  for (const n of ['Expenses', 'Reports', 'Activity log'])
    assert.equal(await c.page.getByRole('link', { name: n }).count(), 0, `caretaker sees no ${n}`);
  await c.page.goto(base + '/expenses');
  await c.page.getByText(/don’t have access/).waitFor();

  // Laptop: Home and Reports side by side.
  const lap = await open(LAPTOP);
  await signIn(lap.page, me.user.mobile.replace(/^\+91/, ''));
  await lap.page.getByRole('heading', { name: 'Coming up' }).waitFor();
  await noA11yProblems(lap.page, 'laptop home');
  await shot(lap.page, 'laptop-home-summary.png');
  await lap.page.goto(base + '/reports');
  await lap.page.getByRole('heading', { name: 'Profit and loss' }).waitFor();
  await shot(lap.page, 'laptop-reports.png');

  for (const p of [problems, c.problems, lap.problems]) assert.deepEqual(p, [], 'no console errors');
  await Promise.all([context.close(), c.context.close(), lap.context.close()]);
  assert.ok(!/"level":"error"/.test(output), 'no server errors:\n' + output);
});

test('every screen at 390 px, light and dark: no sideways scroll, no accessibility problems, no errors; renew and undo', async () => {
  const { context, page, problems } = await open(PHONE, { colorScheme: 'light' });
  await signUp(page, { name: 'Sunita Rao', pg: 'Every Screen PG' });
  const me = await (await page.request.get(base + '/api/auth/me')).json();
  const pid = me.properties[0].id;
  const api = async (method, p, data) => {
    const r = await page.request[method](`${base}/api/properties/${pid}${p}`, { data });
    assert.ok(r.ok(), `${p}: ${r.status()} ${await r.text()}`);
    return r.json();
  };
  const now = new Date(Date.now() + 330 * 60_000);
  const today = now.toISOString().slice(0, 10);
  const ago = (n) => new Date(now.getTime() - n * 864e5).toISOString().slice(0, 10);
  const ahead = (n) => new Date(now.getTime() + n * 864e5).toISOString().slice(0, 10);
  await page.request.patch(`${base}/api/properties/${pid}`, {
    data: { first_bill_month: today.slice(0, 7) },
  });
  const floor = await api('post', '/floors', { name: 'First floor' });
  const room = await api('post', '/rooms', {
    floor_id: floor.id,
    room_nos: ['101', '102'],
    sharing: 2,
    ac: true,
    balcony: false,
    attached_bath: true,
    rent_per_bed: 900000,
    elec_mode: 'none',
  });
  const beds = room.rooms.flatMap((r) => r.beds.map((b) => b.id));
  const yearly = await api('post', '/tenants', {
    name: 'Arjun Nair',
    mobile: '9845055555',
    move_in: ago(330),
    bed_id: beds[0],
    agreement_type: 'yearly',
    deposit_agreed: 1800000,
  });
  const leaver = await api('post', '/tenants', {
    name: 'Divya Menon',
    mobile: '9845066666',
    move_in: ago(20),
    bed_id: beds[1],
  });
  await api('post', '/tenants', {
    name: 'Kiran Das',
    mobile: '9845077777',
    move_in: ahead(12),
    bed_id: beds[2],
  });
  await api('post', `/billing/${today.slice(0, 7)}/generate`, {});
  const pay = await api('post', `/tenants/${yearly.id}/entries`, {
    type: 'payment',
    amount: 500000,
    mode: 'cash',
    date: today,
    idempotency_key: 'e2e-sweep-payment-0001',
  });
  await api('post', '/expenses', {
    date: today,
    category: 'internet',
    amount: 150000,
    idempotency_key: 'e2e-sweep-expense-01',
  });
  await api('post', '/complaints', { category: 'wifi', description: 'Wi-Fi drops every evening' });
  await api('post', '/visitors', { name: 'Rohan (friend)' });
  await api('post', '/notices', { text: 'Rent is due by the 5th.' });
  const inv = (await api('get', `/billing/${today.slice(0, 7)}`)).bills[0].id;
  const dv = await api('get', `/tenants/${leaver.id}`);
  const st = await api('post', `/tenants/${leaver.id}/settlement`, {
    version: dv.version,
    move_out: today,
    checklist: { inspected: true, keys: true, belongings: true },
  });

  // Renew the fixed-term agreement from the tenant page.
  await page.goto(`${base}/tenants/${yearly.id}`);
  await heading(page, 'Arjun Nair').waitFor();
  await page.getByRole('button', { name: 'Renew agreement' }).click();
  const af = page.getByRole('form', { name: 'Agreement' });
  await af.getByLabel('Months').fill('11');
  await af.getByText('Signed by the tenant').click();
  await af.getByRole('button', { name: 'Save agreement' }).click();
  await page.getByText('Agreement saved').waitFor();

  // Undo the settlement (owner, with a reason): Divya is back in her bed.
  await page.goto(`${base}/settlements/${st.id}`);
  await heading(page, 'Settlement: Divya Menon').waitFor();
  await page.getByRole('button', { name: 'Undo this settlement' }).click();
  await page.getByLabel('Reason').fill('Settled the wrong tenant');
  await page.getByRole('button', { name: 'Yes, undo' }).click();
  await page.getByText(/This settlement was undone on/).waitFor();
  await shot(page, 'phone-settlement-undone.png');
  await page.goto(`${base}/beds`);
  await page.getByRole('button', { name: /^Bed 101-2, Occupied/ }).waitFor();

  const paths = [
    '/',
    '/beds',
    '/tenants',
    '/tenants/new',
    `/tenants/${yearly.id}`,
    `/tenants/${yearly.id}/edit`,
    `/tenants/${yearly.id}/shift`,
    `/tenants/${leaver.id}/move-out`,
    '/tenants/import',
    '/payments',
    '/payments/new',
    `/receipts/${pay.id}`,
    '/deposits',
    '/billing',
    `/invoices/${inv}`,
    '/dues',
    '/move-out',
    `/settlements/${st.id}`,
    '/desk',
    '/expenses',
    '/reports',
    '/activity',
    '/settings',
    `/settings/pgs/${pid}`,
    '/settings/team',
    '/settings/team/new',
    '/settings/rooms',
    '/settings/rooms/new',
    '/account',
    '/more',
  ];
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const p of paths) {
      await page.goto(base + p);
      await page.locator('h1').first().waitFor();
      await page
        .getByText('Loading…')
        .first()
        .waitFor({ state: 'detached', timeout: 10_000 })
        .catch(() => {});
      assert.equal(
        await page
          .getByRole('alert')
          .filter({ hasText: /went wrong|not found/i })
          .count(),
        0,
        `${p}: error shown`,
      );
      await noSidewaysScroll(page, `${scheme} ${p}`);
      await noA11yProblems(page, `${scheme} ${p}`);
    }
  }
  assert.deepEqual(problems, [], 'no console errors on any screen');
  await context.close();
  assert.ok(!/"level":"error"/.test(output), 'no server errors:\n' + output);
});

test('team & All PGs & founder: copy settings, All PGs, invite on WhatsApp, join, archive, pause', async () => {
  const { context, page, problems } = await open(PHONE);
  page.on('dialog', (d) => d.accept());
  const ownerMobile = await signUp(page, { name: 'Asha Owner', pg: 'Rose PG' });

  // A second PG, copying Rose PG's settings.
  await page.goto(base + '/settings/pgs/new');
  await heading(page, 'Add a PG').waitFor();
  await page.getByLabel('PG name').fill('Lily PG');
  await page.getByLabel('Copy settings from').selectOption({ label: 'Rose PG' });
  await noA11yProblems(page, 'add PG with copy');
  await page.getByRole('button', { name: 'Add PG' }).click();
  await page.getByText('PG added').waitFor();

  // All PGs: totals, a card per PG, search; tapping a card opens that PG.
  await page.getByLabel('Current PG').selectOption({ label: 'All PGs' });
  await heading(page, 'All PGs').waitFor();
  await page.getByRole('button', { name: /^Lily PG/ }).waitFor();
  await page.getByText('Nothing needs attention in any PG.').waitFor();
  await noSidewaysScroll(page, 'all PGs');
  await noA11yProblems(page, 'all PGs');
  await shot(page, 'phone-all-pgs.png');
  await page.getByLabel('Find a tenant in any PG').fill('zz');
  await page.getByText('Nobody found').waitFor();
  // A screen that works in one PG asks which one first.
  await menu(page).getByRole('link', { name: 'Tenants' }).click();
  await heading(page, 'Tenants: which PG?').waitFor();
  await noA11yProblems(page, 'which PG');
  await page.getByRole('button', { name: /^Rose PG/ }).click();
  await heading(page, 'Tenants').waitFor();
  assert.equal(
    await page
      .getByLabel('Current PG')
      .inputValue()
      .then((v) => v.length > 10),
    true,
  );
  await page.getByLabel('Current PG').selectOption({ label: 'All PGs' });
  await heading(page, 'All PGs').waitFor();
  await page.reload();
  await heading(page, 'All PGs').waitFor(); // remembered on this phone
  await page.getByRole('button', { name: /^Rose PG/ }).click();
  await heading(page, 'Rose PG').waitFor();

  // Team & access: a manager in Rose PG who is also a custom role in Lily PG, invited on WhatsApp.
  await page.goto(base + '/settings/team/new');
  await heading(page, 'Add a person').waitFor();
  const meena = newMobile();
  await page.getByLabel('Name', { exact: true }).fill('Meena Manager');
  await page.getByLabel('Mobile number').fill(meena);
  await page
    .getByRole('radiogroup', { name: 'Role in Rose PG' })
    .getByRole('radio', { name: 'Manager' })
    .click();
  await page.getByRole('checkbox', { name: 'Lily PG' }).check();
  await page
    .getByRole('group', { name: 'Lily PG' })
    .getByRole('button', { name: /Change what they can do/ })
    .click();
  await page.getByRole('switch', { name: 'Expenses in Lily PG', exact: true }).check();
  assert.equal(
    await page
      .getByRole('radiogroup', { name: 'Role in Lily PG' })
      .getByRole('radio', { name: 'Custom' })
      .getAttribute('aria-checked'),
    'true',
    'a changed preset shows as Custom',
  );
  await noA11yProblems(page, 'add person with switches');
  await shot(page, 'phone-add-person.png');
  await page.getByRole('button', { name: 'Add and get the invite link' }).click();
  await heading(page, 'Meena Manager added').waitFor();
  const wa = await page.getByRole('link', { name: 'Send on WhatsApp' }).getAttribute('href');
  assert.ok(wa.startsWith(`https://wa.me/91${meena}?text=`), wa);
  const link = decodeURIComponent(wa.split('text=')[1]).match(/https?:\/\/\S+\/join\/[\w-]+/)[0];
  await noA11yProblems(page, 'invite share');
  await shot(page, 'phone-invite.png');
  await page.goto(base + '/settings/team');
  await page.getByText('Invite sent').waitFor();
  await noA11yProblems(page, 'team list');
  await shot(page, 'phone-team.png');

  // Meena opens the link on her phone, sets a password, and sees only what she may.
  const m = await open(PHONE);
  await m.page.goto(link);
  await heading(m.page, 'Join Rose PG').waitFor();
  await noA11yProblems(m.page, 'join');
  await shot(m.page, 'phone-join.png');
  await m.page.getByLabel('Choose a password').fill(PASSWORD);
  await m.page.getByLabel('Type it again').fill(PASSWORD + 'x');
  await m.page.getByRole('button', { name: 'Join and sign in' }).click();
  await m.page.getByText('The two passwords are different').waitFor();
  await m.page.getByLabel('Type it again').fill(PASSWORD);
  await m.page.getByRole('button', { name: 'Join and sign in' }).click();
  await m.page.getByLabel('Current PG').waitFor();
  await menu(m.page).getByRole('link', { name: 'More' }).click();
  await heading(m.page, 'More').waitFor();
  assert.equal(await m.page.getByRole('main').getByRole('link', { name: 'PG, team & settings' }).count(), 0);
  await m.page.goto(link);
  await heading(m.page, 'You’ve already joined').waitFor();
  await m.context.close();

  // Archive Lily PG (empty): read-only, out of All PGs; then restore.
  await page.goto(base + '/settings');
  await page.getByRole('link', { name: /^Lily PG/ }).click();
  await heading(page, 'Lily PG').waitFor();
  await page.getByRole('button', { name: 'Archive Lily PG' }).click();
  await page.getByRole('button', { name: 'Archive', exact: true }).click();
  await page.getByText('Lily PG archived').waitFor();
  await page
    .getByText('Lily PG is archived: you can look, but nothing can be changed.')
    .first()
    .waitFor({ state: 'attached' })
    .catch(() => {});
  assert.equal(await page.getByLabel('Current PG').locator('option', { hasText: 'All PGs' }).count(), 0);
  await page.getByRole('button', { name: 'Restore Lily PG' }).click();
  await page.getByText('Lily PG is back').waitFor();

  // Founder panel: separate sign-in; pausing makes the customer read-only.
  const f = await open(LAPTOP);
  f.page.on('dialog', (d) => d.accept());
  await f.page.goto(base + '/founder');
  await heading(f.page, 'Founder sign-in').waitFor();
  await noA11yProblems(f.page, 'founder sign-in');
  await f.page.getByLabel('Mobile number').fill(FOUNDER_MOBILE);
  await f.page.getByLabel('Password', { exact: true }).fill(PASSWORD + 'F');
  await f.page.getByRole('button', { name: 'Sign in' }).click();
  await heading(f.page, 'Customers').waitFor();
  await noA11yProblems(f.page, 'founder customers');
  await f.page.getByLabel('Search').fill(ownerMobile.slice(-6));
  await f.page.getByRole('link', { name: /Rose PG/ }).click();
  await heading(f.page, 'Rose PG').waitFor();
  await f.page.getByText('Trial · 30 days left').first().waitFor();
  await noA11yProblems(f.page, 'founder account');
  await shot(f.page, 'laptop-founder-account.png');
  await f.page.getByRole('button', { name: 'Paused' }).click();
  await f.page.getByText('Plan: Paused').waitFor();
  await f.page.goto(base + '/founder');
  await shot(f.page, 'laptop-founder.png');

  await page.goto(base + '/');
  await page.getByText(/Your Apka PG account is paused/).waitFor();
  await noA11yProblems(page, 'paused banner');
  await f.page.goto(base + '/founder');
  await f.page
    .getByRole('link', { name: /Rose PG/ })
    .first()
    .click();
  await f.page.getByRole('button', { name: 'Paying' }).click();
  await f.page.getByText('Plan: Paying').waitFor();

  // Subscription: price, a payment moves "paid until" forward; the owner sees it.
  await f.page.getByLabel('Price per month').fill('999');
  await f.page.getByRole('button', { name: 'Save price' }).click();
  await f.page.getByText('Price saved').waitFor();
  await f.page.getByLabel('Amount').fill('2997');
  await f.page.getByLabel('For').selectOption('3');
  await f.page.getByLabel('Reference').fill('UTR998877');
  await f.page.getByRole('button', { name: 'Save payment' }).click();
  await f.page.getByText(/Payment saved\. Paid until/).waitFor();
  await f.page.getByText(/₹2,997 · UPI · 3 months · UTR998877/).waitFor();
  await noA11yProblems(f.page, 'founder subscription');
  await shot(f.page, 'laptop-founder-subscription.png');

  // Notices: one message shows at the top of every customer's app; each person can hide it.
  await f.page.getByRole('link', { name: 'Notices' }).click();
  await heading(f.page, 'Notices').waitFor();
  await f.page.getByLabel('Title').fill('Sunday maintenance');
  await f.page.getByLabel('Message').fill('The app is down 2–3 am on Sunday. Your data is safe.');
  await f.page.getByRole('button', { name: 'Show to every customer' }).click();
  await f.page.getByText('Notice is showing to every customer').waitFor();
  await noA11yProblems(f.page, 'founder notices');
  await page.goto(base + '/');
  await page.getByText('Sunday maintenance').waitFor();
  await noA11yProblems(page, 'announcement banner');
  await f.page.getByRole('button', { name: 'Take down now' }).first().click();
  await f.page.getByText('Taken down').waitFor();

  // People: everyone who signs in, across all customers.
  await f.page.getByRole('link', { name: 'People' }).click();
  await heading(f.page, 'People').waitFor();
  await f.page.getByLabel('Find a person').fill(ownerMobile.slice(-6));
  await f.page.getByRole('button', { name: 'Search' }).click();
  // Rose PG has two people: the owner and the staff member invited above.
  await f.page.getByRole('cell', { name: 'Asha Owner' }).waitFor();
  await f.page
    .getByRole('cell', { name: /Rose PG/ })
    .first()
    .waitFor();
  await noA11yProblems(f.page, 'founder people');
  await shot(f.page, 'laptop-founder-people.png');

  // A forgotten password: the founder sets a new one; the owner is signed out and uses it.
  await f.page
    .getByRole('link', { name: /Rose PG/ })
    .first()
    .click();
  await heading(f.page, 'Rose PG').waitFor();
  await f.page.getByRole('button', { name: 'Set a new password' }).first().click();
  await f.page.getByLabel(/New password for/).fill('Reset#Pass2026');
  await f.page.getByRole('button', { name: 'Set password' }).click();
  await f.page.getByText(/they are signed out everywhere/).waitFor();
  await f.page.getByText('New password set for Asha Owner', { exact: true }).waitFor(); // in Changes
  await page.goto(base + '/');
  await heading(page, 'Sign in').waitFor();
  await signIn(page, ownerMobile, 'Reset#Pass2026');
  await page.getByRole('heading', { name: /^(Rose|Lily) PG$/ }).waitFor(); // signed in with the new one

  for (const p of [problems, f.problems]) assert.deepEqual(p, [], 'no console errors');
  await Promise.all([context.close(), f.context.close()]);
});

test('services: set once at sign-up (no amounts), rates with a preview, exceptions, tenant choices, on the bill', async () => {
  const { context, page, problems } = await open(PHONE);
  await page.goto(base + '/signup');
  await heading(page, 'Create your account').waitFor();
  await page.getByLabel('Your name').fill('Kiran Owner');
  await page.getByLabel('Mobile number').fill(newMobile());
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Your PG’s name').fill('Tulsi PG');
  await page.getByRole('button', { name: 'Create account' }).click();

  // "What does your PG offer?" (5.2a): food charged to everyone, laundry only for those who want
  // it, Wi-Fi free. No amounts asked.
  await heading(page, 'What does your PG offer?').waitFor();
  const card = (name) => page.getByRole('group', { name, exact: true });
  await card('Food').getByRole('group', { name: 'How Food works' }).getByText('Charged').click();
  await card('Food').getByRole('group', { name: 'Who pays' }).getByText('Everyone').click();
  await card('Laundry').getByRole('group', { name: 'How Laundry works' }).getByText('Charged').click();
  await card('Laundry').getByRole('group', { name: 'Who pays' }).getByText('Only those who want it').click();
  await card('Wi-Fi').getByRole('group', { name: 'How Wi-Fi works' }).getByText('Free (in rent)').click();
  assert.equal(await page.getByLabel('Food a month').count(), 0, 'no amounts at sign-up');
  await noSidewaysScroll(page, 'welcome services');
  await noA11yProblems(page, 'welcome services');
  await shot(page, 'phone-welcome-services.png');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await heading(page, 'Tulsi PG').waitFor();

  const me = await (await page.request.get(base + '/api/auth/me')).json();
  const pid = me.properties[0].id;
  const call = (method, p, data) => page.request[method](`${base}/api/properties/${pid}${p}`, { data });
  const api = async (method, p, data) => {
    const r = await call(method, p, data);
    assert.ok(r.ok(), `${p}: ${r.status()} ${await r.text()}`);
    return r.json();
  };
  const month = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7); // India
  await api('patch', '', { first_bill_month: month });
  const floor = await api('post', '/floors', { name: 'Ground' });
  await page.goto(base + '/settings/rooms/new');
  await page.getByText('Same as the PG').waitFor();
  assert.ok(await page.getByRole('radio', { name: /Same as the PG/ }).isChecked(), 'new rooms follow the PG');
  const room = await api('post', '/rooms', {
    floor_id: floor.id,
    room_nos: ['11'],
    sharing: 2,
    ac: false,
    balcony: false,
    attached_bath: true,
    rent_per_bed: 700000,
  });
  const services = (await api('get', '/services')).services;
  const laundryId = services.find((x) => x.key === 'laundry').id;
  const add = (name, bed, extra = {}) =>
    api('post', '/tenants', { name, mobile: newMobile(), move_in: `${month}-01`, bed_id: bed, ...extra });
  const ravi = await add('Ravi Das', room.rooms[0].beds[0].id); // laundry: the PG default (ticked)
  const sita = await add('Sita Rao', room.rooms[0].beds[1].id, {
    services: [{ service_id: laundryId, take: false }],
  });

  // Charged without a rate: bills wait, with a clear message.
  const blocked = await (await call('post', `/billing/${month}/generate`, { dry_run: true })).json();
  assert.equal(blocked.ok, false);
  assert.match(blocked.message, /Set the Food and Laundry rates in Settings → Services/);

  // Settings → Services: the rates, then a preview before anything is saved.
  await page.goto(base + '/settings/services');
  await heading(page, 'Services').waitFor();
  assert.equal(await page.getByText('Rate not set').count(), 2);
  await page.getByLabel('Food a month').fill('3000');
  await page.getByLabel('Laundry a month').fill('500');
  await page.getByRole('button', { name: 'Review and save' }).click();
  await page.getByRole('heading', { name: 'Before you save' }).waitFor();
  await page.getByText(/Food: From .*: adds ₹3,000 a month for 2 tenants/).waitFor();
  await page.getByText(/Laundry: From .*: adds ₹500 a month for 1 tenant/).waitFor();
  await noSidewaysScroll(page, 'services review');
  await noA11yProblems(page, 'services review');
  await shot(page, 'phone-settings-services.png');
  await page.getByRole('button', { name: 'Save these changes' }).click();
  await page.getByText('Services saved').waitFor();
  assert.equal(await page.getByText('Rate not set').count(), 0);

  // Sita eats lunch only: an exception, with a reason, from her page.
  await page.goto(`${base}/tenants/${sita.id}`);
  await heading(page, 'Sita Rao').waitFor();
  const region = page.getByRole('region', { name: 'Services' });
  await region.getByText('₹3,000 a month', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Make an exception for Food' }).click();
  await page.getByRole('group', { name: 'Food for Sita Rao' }).getByText('A different amount').click();
  await page.getByLabel('Amount a month').fill('2500');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('Give a reason, like “eats outside”').waitFor();
  await page.getByLabel('Reason').fill('Lunch only');
  await noA11yProblems(page, 'tenant service exception');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('Food saved for Sita Rao').waitFor();
  await region.getByText('Exception', { exact: true }).waitFor();
  await region.getByText(/₹2,500 a month · Lunch only/).waitFor();
  await region.getByText('Not taken').waitFor();
  await shot(page, 'phone-tenant-services.png');

  // Tenants list: select Sita and turn laundry on for her (5.2a bulk select).
  await page.goto(base + '/tenants');
  await heading(page, 'Tenants').waitFor();
  await page.getByRole('button', { name: 'Select' }).click();
  await page.getByRole('checkbox', { name: /Sita Rao/ }).check();
  await noSidewaysScroll(page, 'tenants select');
  await noA11yProblems(page, 'tenants select');
  await shot(page, 'phone-tenants-select.png');
  await page.getByRole('button', { name: 'Turn Laundry on' }).click();
  await page.getByText(/Laundry on from .* for 1 tenant/).waitFor();

  // Settings → Services → tenants with exceptions.
  await page.goto(base + '/settings/services');
  await page.getByText('1 tenant has an exception; they keep it.').waitFor();
  await page.getByRole('region', { name: 'Tenants with exceptions' }).getByText('Sita Rao').waitFor();

  // The bills: Ravi follows the PG, Sita pays her own food amount; Wi-Fi shows as included (₹0).
  await api('post', `/billing/${month}/generate`, {});
  const bills = (await api('get', `/billing/${month}`)).bills;
  const lines = async (t) => {
    const b = bills.find((x) => x.tenant_id === t.id);
    return (await api('get', `/invoices/${b.id}`)).lines.map((l) => [l.kind, l.label, l.amount]);
  };
  assert.deepEqual(await lines(ravi), [
    ['rent', 'Rent', 700000],
    ['food', 'Food', 300000],
    ['laundry', 'Laundry', 50000],
    ['wifi', 'Wi-Fi — included in rent', 0],
  ]);
  assert.deepEqual(await lines(sita), [
    ['rent', 'Rent', 700000],
    ['food', 'Food', 250000],
    ['laundry', 'Laundry', 50000],
    ['wifi', 'Wi-Fi — included in rent', 0],
  ]);

  assert.deepEqual(problems, [], 'no console errors');
  await context.close();
});

test('phones & problems: foreign tenant number with its country, second number, problems page', async () => {
  const { context, page, problems } = await open(PHONE);
  const ownerMobile = await signUp(page, { name: 'Meera Owner', pg: 'Lotus PG' });

  // A tenant's number from another country: the country shows while typing.
  const pid = (await (await page.request.get(`${base}/api/auth/me`)).json()).properties[0].id;
  const add = (p, data) => page.request.post(`${base}/api/properties/${pid}${p}`, { data });
  const floor = await (await add('/floors', { name: 'Ground' })).json();
  await add('/rooms', {
    floor_id: floor.id,
    room_nos: ['1'],
    sharing: 2,
    ac: false,
    balcony: false,
    attached_bath: false,
    rent_per_bed: 600000,
    elec_mode: 'none',
  });
  await page.goto(base + '/tenants/new');
  await heading(page, 'Add tenant').waitFor();
  const mobile = page.getByLabel('Mobile number');
  await mobile.fill('98450 12345');
  assert.equal(
    await page.locator('.country-note').filter({ visible: true }).count(),
    0,
    'Indian: nothing extra',
  );
  await mobile.fill('+971 50 123 4567');
  await page.getByText('United Arab Emirates number').waitFor();
  await page.getByLabel('Guardian’s mobile').fill('+44 7400 123456');
  await page.getByText('United Kingdom number').waitFor();
  await noSidewaysScroll(page, 'foreign tenant number');
  await noA11yProblems(page, 'foreign tenant number');
  await shot(page, 'phone-foreign-number.png');

  // Your own second number.
  await page.goto(base + '/account');
  await heading(page, 'Your account').waitFor();
  await page.getByRole('button', { name: 'Add a second number' }).click();
  await page.getByRole('textbox', { name: /Second number/ }).fill('+1 415 555 2671');
  await page.getByText('United States, Canada or the Caribbean number').waitFor();
  await noA11yProblems(page, 'second number');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Second number saved').waitFor();
  await page.getByText('+1 415 555 2671').waitFor();
  await page.getByRole('button', { name: 'Change second number' }).waitFor();

  // A screen error in someone's browser reaches the founder's Problems page.
  const other = await open(PHONE);
  await other.page.goto(base + '/login');
  await other.page.evaluate(() => {
    setTimeout(() => {
      throw new Error('Test problem from a phone');
    });
  });
  const f = await open(LAPTOP);
  await f.page.goto(base + '/founder');
  await f.page.getByLabel('Mobile number').fill(FOUNDER_MOBILE);
  await f.page.getByLabel('Password', { exact: true }).fill(PASSWORD + 'F');
  await f.page.getByRole('button', { name: 'Sign in' }).click();
  await heading(f.page, 'Customers').waitFor();
  await f.page.getByRole('link', { name: /problems? to look at/ }).click();
  await heading(f.page, 'Problems').waitFor();
  await f.page.getByText('Error: Test problem from a phone').waitFor();
  await f.page.getByText(/Alerts to your phone are off/).waitFor();
  await noA11yProblems(f.page, 'founder problems');
  await shot(f.page, 'laptop-founder-problems.png');
  const card = f.page.locator('li', { hasText: 'Test problem from a phone' });
  await card.getByRole('button', { name: 'Details for the developer' }).click();
  await card.locator('pre').waitFor();
  await card.getByRole('button', { name: 'Mark fixed' }).click();
  await card.getByText('Fixed', { exact: true }).waitFor();
  // The owner's second number shows on their account page in the founder panel.
  await f.page.goto(base + '/founder');
  await f.page.getByLabel('Search').fill(ownerMobile.slice(-6));
  await f.page.getByRole('link', { name: /Lotus PG/ }).click();
  await f.page
    .getByText(/also \+1 415 555 2671/)
    .first()
    .waitFor();

  for (const p of [problems, f.problems]) assert.deepEqual(p, [], 'no console errors');
  await Promise.all([context.close(), other.context.close(), f.context.close()]);
});
