// The language switch, in a real browser with the real language files (no server or database needed).
/* global document, window */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const WORDS = new URL('../apps/web/public/i18n/', import.meta.url);
const ENGINE = await readFile(new URL('../apps/web/src/i18n.js', import.meta.url), 'utf8');
const HINDI = JSON.parse(await readFile(new URL('hi.json', WORDS), 'utf8'));
let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser?.close());

const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><body>
  <h1 id="h">Payments</h1><button id="b" title="Close"><span>✅</span> Save</button>
  <p id="p">Room 101</p><p id="name">Payments wala</p><p id="due"></p>
  <input id="i" placeholder="Name"><textarea id="t" placeholder="Note">Cash</textarea>
  <select id="s"><option>Cash</option><option value="upi">Card</option></select>
  <article id="bill" translate="no">Total</article><div id="app"></div>
  <script type="module">import * as I from '/i18n.js'; window.I = I; I.init();</script></body></html>`;

/** A page that has only the language code and the real language files. */
async function open(context, { offline = false } = {}) {
  await context.route('http://app.test/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/i18n.js') return route.fulfill({ contentType: 'text/javascript', body: ENGINE });
    if (pathname.startsWith('/i18n/'))
      return offline
        ? route.abort()
        : route.fulfill({
            contentType: 'application/json',
            body: await readFile(new URL(pathname.slice(6), WORDS), 'utf8'),
          });
    return route.fulfill({ contentType: 'text/html', body: PAGE });
  });
  const page = await context.newPage();
  const faults = [];
  page.on('pageerror', (e) => faults.push(e.message));
  page.on('console', (m) => m.text().includes('[language]') && faults.push(m.text()));
  await page.goto('http://app.test/');
  await page.waitForFunction(() => window.I);
  return { page, faults };
}
const hi = (en) => HINDI[en];

test('language: words change, what people type and save does not, and English comes back exactly', async () => {
  const context = await browser.newContext();
  const { page, faults } = await open(context);
  const before = await page.evaluate(() => document.body.innerHTML);
  assert.equal(await page.evaluate(() => window.I.setLanguage('hi')), true);
  assert.equal(await page.textContent('#h'), hi('Payments'));
  assert.equal(await page.textContent('#b'), `✅ ${hi('Save')}`);
  assert.equal(await page.getAttribute('#b', 'title'), hi('Close'));
  assert.equal(await page.textContent('#p'), hi('Room {0@}').replace('{0}', '101'));
  assert.equal(await page.textContent('#name'), 'Payments wala', 'a name is never half-translated');
  assert.equal(await page.textContent('#bill'), 'Total', 'bills stay in English');
  assert.equal(await page.getAttribute('#i', 'placeholder'), hi('Name'));
  assert.equal(await page.inputValue('#t'), 'Cash', 'typed words stay');
  assert.equal(await page.textContent('#s option'), hi('Cash'));
  assert.equal(await page.inputValue('#s'), 'Cash', 'the saved value stays in English');
  // Straight from one language to another, then home again.
  await page.evaluate(() => window.I.setLanguage('ta'));
  assert.notEqual(await page.textContent('#h'), hi('Payments'));
  await page.evaluate(() => window.I.setLanguage('en'));
  assert.equal(
    (await page.evaluate(() => document.body.innerHTML)).replace('<option value="Cash">', '<option>'),
    before,
  );
  assert.deepEqual(faults, []);
  await context.close();
});

test('language: new and changed words on the screen are translated, amounts untouched', async () => {
  const context = await browser.newContext();
  const { page, faults } = await open(context);
  await page.evaluate(() => window.I.setLanguage('hi'));
  const show = (html) =>
    page.evaluate(async (h) => {
      document.querySelector('#app').innerHTML = h;
      await new Promise((r) => setTimeout(r));
      return document.querySelector('#app').textContent;
    }, html);
  assert.equal(await show('<b>Cash</b>'), hi('Cash'));
  assert.equal(await show('<b>5 days</b>'), hi('{0#} days').replace('{0}', '5'));
  assert.equal(await show('<b>₹1,23,456.50</b>'), '₹1,23,456.50');
  assert.equal(await show('<b>&lt;img src=x onerror=alert(1)&gt;</b>'), '<img src=x onerror=alert(1)>');
  // A framework that edits one piece of a sentence keeps working.
  const steps = await page.evaluate(async () => {
    const due = document.querySelector('#due');
    const n = document.createTextNode('5');
    due.append(n, document.createTextNode(' days'));
    const seen = [];
    for (const v of ['6', '17']) {
      n.data = v;
      await new Promise((r) => setTimeout(r));
      seen.push(due.textContent);
    }
    return seen;
  });
  assert.deepEqual(
    steps,
    ['6', '17'].map((n) => hi('{0#} days').replace('{0}', n)),
  );
  // A label that is read and written back is still known.
  await page.evaluate(() => {
    const b = document.querySelector('#h');
    const old = b.textContent;
    b.textContent = 'Total';
    b.textContent = old;
  });
  await page.evaluate(() => window.I.setLanguage('en'));
  assert.equal(await page.textContent('#h'), 'Payments');
  assert.deepEqual(faults, []);
  await context.close();
});

test('language: remembered after a reload; no internet or a bad choice leaves English', async () => {
  const context = await browser.newContext();
  const { page } = await open(context);
  await page.evaluate(() => window.I.setLanguage('gu'));
  await page.reload();
  await page.waitForFunction(() => document.documentElement.lang === 'gu');
  await page.evaluate(() => localStorage.setItem('app_lang', '../../secret'));
  await page.reload();
  await page.waitForFunction(() => window.I);
  assert.equal(await page.textContent('#h'), 'Payments');
  await context.close();

  const offline = await browser.newContext();
  const { page: p2 } = await open(offline, { offline: true });
  assert.equal(await p2.evaluate(() => window.I.setLanguage('hi')), false);
  assert.equal(await p2.textContent('#h'), 'Payments');
  assert.equal(await p2.evaluate(() => window.I.saved()), 'en');
  await offline.close();
});
