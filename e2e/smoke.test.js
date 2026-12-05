// End-to-end: the real server (production mode, built web app, fresh database) in a real browser.
// Phone (390 px) and laptop: navigation, Back button, deep links, theme, offline banner,
// no sideways scroll, no console errors, and an automatic accessibility scan (axe).
/* global document, window */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { AxeBuilder } from '@axe-core/playwright';
import { createTestDatabase, TEST_SECRET } from '../apps/api/test/helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, 'e2e', 'screenshots');
const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1280, height: 800 };

let db;
let server;
let browser;
let base;
let output = '';

before(async () => {
  db = await createTestDatabase();
  const port = 40000 + Math.floor(Math.random() * 20000);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['apps/api/src/server.js'], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      DATABASE_URL: db.url,
      JWT_SECRET: TEST_SECRET,
      PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => (output += d));
  server.stderr.on('data', (d) => (output += d));
  for (let i = 0; i < 100; i++) {
    const r = await fetch(base + '/api/health').catch(() => null);
    if (r && r.ok) break;
    await new Promise((res) => setTimeout(res, 100));
  }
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
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(e.message));
  return { context, page, problems };
}

async function noSidewaysScroll(page, where) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 0, `${where}: page scrolls sideways by ${overflow}px`);
}

async function noA11yProblems(page, where) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  const bad = r.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.length})`);
  assert.deepEqual(bad, [], `${where}: accessibility problems`);
}

const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });
const menu = (page) => page.getByRole('navigation', { name: 'Main menu' }).filter({ visible: true });

test('phone: bottom bar, every screen, Back button, deep links, accessibility', async () => {
  const { context, page, problems } = await open(PHONE);
  await page.goto(base + '/');
  await heading(page, 'Welcome to Apka PG').waitFor();
  await page.getByTestId('status').getByText('All systems working').waitFor();
  const bar = menu(page);
  assert.equal(await bar.count(), 1, 'exactly one menu visible on a phone');
  assert.equal(await bar.getByRole('link').count(), 5, 'bottom bar has 5 items');
  await noSidewaysScroll(page, 'home');
  await noA11yProblems(page, 'home');
  await page.screenshot({ path: path.join(SHOTS, 'phone-home.png') });

  // Bottom bar → Tenants; Back returns to Home.
  await bar.getByRole('link', { name: 'Tenants' }).click();
  await heading(page, 'Tenants').waitFor();
  assert.equal(new URL(page.url()).pathname, '/tenants');
  assert.equal(await page.title(), 'Tenants · Apka PG');
  assert.equal(await bar.getByRole('link', { name: 'Tenants' }).getAttribute('aria-current'), 'page');
  await page.goBack();
  await heading(page, 'Welcome to Apka PG').waitFor();

  // More → Billing; More stays highlighted for screens that live under it.
  await bar.getByRole('link', { name: 'More' }).click();
  await heading(page, 'More').waitFor();
  await noA11yProblems(page, 'more');
  await page.screenshot({ path: path.join(SHOTS, 'phone-more.png') });
  await page.getByRole('main').getByRole('link', { name: 'Monthly billing' }).click();
  await heading(page, 'Monthly billing').waitFor();
  assert.equal(await bar.getByRole('link', { name: 'More' }).getAttribute('aria-current'), 'page');

  // Every screen opens by its own address (reload-safe) and fits the phone.
  for (const [p, h] of [
    ['/beds', 'Bed map'],
    ['/payments', 'Payments'],
    ['/dues', 'Dues & reminders'],
    ['/move-out', 'Notice & move-out'],
    ['/desk', 'Front desk'],
    ['/expenses', 'Expenses'],
    ['/reports', 'Reports'],
    ['/settings', 'PG, staff & settings'],
  ]) {
    await page.goto(base + p);
    await heading(page, h).waitFor();
    await noSidewaysScroll(page, p);
  }
  await noA11yProblems(page, '/settings');
  await page.goto(base + '/beds');
  await heading(page, 'Bed map').waitFor();
  await page.screenshot({ path: path.join(SHOTS, 'phone-beds.png') });

  await page.goto(base + '/no-such-page');
  await heading(page, 'Page not found').waitFor();
  await page.getByRole('link', { name: 'Go to Home' }).click();
  await heading(page, 'Welcome to Apka PG').waitFor();

  assert.deepEqual(problems, [], 'no console errors');
  await context.close();
});

test('laptop: side menu with all screens, focus follows navigation, skip link', async () => {
  const { context, page, problems } = await open(LAPTOP);
  await page.goto(base + '/');
  await heading(page, 'Welcome to Apka PG').waitFor();
  const side = menu(page);
  assert.equal(await side.count(), 1, 'exactly one menu visible on a laptop');
  assert.equal(await side.getByRole('link').count(), 11, 'side menu lists every screen');
  await page.getByTestId('status').getByText('All systems working').waitFor();
  await noSidewaysScroll(page, 'laptop home');
  await noA11yProblems(page, 'laptop home');
  await page.screenshot({ path: path.join(SHOTS, 'laptop-home.png') });

  await side.getByRole('link', { name: 'Bed map' }).click();
  await heading(page, 'Bed map').waitFor();
  assert.equal(await side.getByRole('link', { name: 'Bed map' }).getAttribute('aria-current'), 'page');
  assert.equal(
    await page.evaluate(() => document.activeElement?.textContent),
    'Bed map',
    'focus moves to the new screen’s heading',
  );
  await page.screenshot({ path: path.join(SHOTS, 'laptop-beds.png') });

  await page.goto(base + '/');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Skip to content');

  assert.deepEqual(problems, [], 'no console errors');
  await context.close();
});

test('theme: light → dark, remembered after reload, still accessible', async () => {
  const { context, page, problems } = await open(PHONE, { colorScheme: 'light' });
  await page.goto(base + '/');
  await heading(page, 'Welcome to Apka PG').waitFor();
  const btn = page.getByRole('button', { name: /^Theme:/ });
  await btn.click(); // same as phone → light
  await btn.click(); // light → dark
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.reload();
  await heading(page, 'Welcome to Apka PG').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.equal(await page.getByRole('button', { name: 'Theme: dark' }).count(), 1);
  await page.getByTestId('status').getByText('All systems working').waitFor();
  await noA11yProblems(page, 'dark home');
  await page.screenshot({ path: path.join(SHOTS, 'phone-home-dark.png') });
  await btn.click(); // dark → same as phone
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), undefined);
  assert.deepEqual(problems, []);
  await context.close();
});

test('offline: a clear banner appears and clears by itself when the connection is back', async () => {
  const { context, page } = await open(PHONE);
  await page.goto(base + '/');
  await page.getByTestId('status').getByText('All systems working').waitFor();

  await page.route('**/api/health', (route) => route.abort('connectionrefused'));
  await context.setOffline(true);
  await page
    .getByRole('alert')
    .getByText(/You’re offline/)
    .waitFor();
  assert.equal(await page.getByText(/You’re offline/).count(), 1, 'the warning is shown once, not twice');
  await noSidewaysScroll(page, 'offline banner');
  await page.screenshot({ path: path.join(SHOTS, 'phone-offline.png') });

  await page.unroute('**/api/health');
  await context.setOffline(false); // fires 'online' → the app re-checks by itself
  await page.getByTestId('status').getByText('All systems working').waitFor();
  assert.equal(await page.getByRole('alert').count(), 0, 'banner gone');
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
});
