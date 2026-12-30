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
  // Months are translated; a colour or a name that starts like one is not.
  assert.equal(await show('<b>Dec 2026</b>'), `${HINDI['@months'].Dec} 2026`);
  for (const word of ['Maroon', 'Marigold', 'Mayank', 'Junaid 26'])
    assert.equal(await show(`<b>${word}</b>`), word);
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

// The messages as the app writes them (see the WhatsApp buttons).
const MESSAGES = [
  'Hi Ravi, this is Sunrise PG. Your pending amount is ₹8,000 for bed 101-2. Please pay by UPI to sunrise@okaxis and share the screenshot. Thank you.',
  'Hi Ravi, this is Sunrise PG. Your pending amount is ₹8,000. Please pay by UPI to sunrise@okaxis and share the screenshot. Thank you.',
  'Hi Ravi, this is Sunrise PG. Your pending amount is ₹8,000 for bed 101-2. Please pay and share the screenshot. Thank you.',
  'Hi Ravi, this is Sunrise PG. Your pending amount is ₹8,000. Please pay and share the screenshot. Thank you.',
  'Receipt RCP-0012 — Sunrise PG\nReceived ₹8,000 from Ravi Kumar on 1 Dec 2026 (UPI 412345678901) towards rent and charges.\nView or download: https://pg.example/r/abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz0123456789\nThank you!',
  'Receipt RCP-0013 — Sunrise PG\nReceived ₹8,000 from Ravi Kumar on 1 Dec 2026 (Cash) towards security deposit.\nThank you!',
  'Receipt RCP-0014 — Sunrise PG\nReceived ₹8,000 from Ravi Kumar on 1 Dec 2026 (Cheque 001234) towards rent and charges.\nThank you!',
  'December 2026 bill INV-0012 — Sunrise PG\nHi Ravi Kumar, your bill for 1 Dec 2026 – 31 Dec 2026 is ₹8,000, due by 5 Dec 2026.\nPay by UPI to sunrise@okaxis\nThank you!',
  'December 2026 bill INV-0012 — Sunrise PG\nHi Ravi Kumar, your bill for 1 Dec 2026 – 31 Dec 2026 is ₹8,000 (₹3,000 still to pay), due by 5 Dec 2026.\nView or download: https://pg.example/r/abc\nThank you!',
  'Move-out settlement — Sunrise PG\nHi Ravi Kumar, your stay ended on 1 Dec 2026.\nRefund: ₹2,000.\nThank you for staying with us!',
  'Move-out settlement — Sunrise PG\nHi Ravi Kumar, your stay ended on 1 Dec 2026.\nStill to pay: ₹2,000 (UPI sunrise@okaxis).\nThank you for staying with us!',
  'Hi Ravi, this is Sunrise PG.\nSee your bills, payments and notices, and send us requests, in your tenant app:\nhttps://t.example/a/abc\nOpen it on your phone and type the last 4 digits of your mobile number. Please don’t share this link.',
  'Hi Ravi, you’re invited to Sunrise PG on Apka PG. Open this link to set your password (it works once, for 48 hours): https://pg.example/invite/abc',
];
const KEEP = [];
const NAMED =
  'Hi Cash, this is Cash Rent. Your pending amount is ₹8,000. Please pay and share the screenshot. Thank you.';
const SENTENCES = [
  'Agreement start must be between 2000 and one year from today',
  'ID number: 3 to 30 letters or digits',
];

test('language: a ready WhatsApp message goes out whole in the chosen language, or whole in English', async () => {
  const context = await browser.newContext();
  const { page, faults } = await open(context);
  const say = (text, keep = []) => page.evaluate(([t, k]) => window.I.message(t, k), [text, keep]);
  assert.equal(await say(MESSAGES[0]), MESSAGES[0], 'English app: untouched');
  for (const lang of ['hi', 'mr', 'gu', 'ta', 'te']) {
    await page.evaluate((l) => window.I.setLanguage(l), lang);
    for (const m of MESSAGES) {
      const out = await say(m, KEEP);
      assert.notEqual(out, m, `${lang}: ${m}`);
      assert.equal(out.split('\n').length, m.split('\n').length);
      let rest = out;
      for (const k of KEEP) rest = rest.split(k).join('');
      rest = rest.replace(/https?:\/\/\S+|\S+@\S+|"Staff: [^"]*"|^— .*$/gm, '');
      assert.doesNotMatch(rest, /\b(?!pm\b)[a-z]{2,}\b/, `${lang}: English left in "${out}"`);
      // Every amount, date, code and link is still there.
      for (const n of m.match(/https?:\/\/\S+|₹[\d,.]*\d|\d{2}\/\d{2}\/\d{4}/g) ?? [])
        assert.ok(out.includes(n), `${lang}: ${n} is lost`);
    }
    const odd = `${MESSAGES[0]}\nA line nobody has translated yet.`;
    assert.equal(await say(odd, KEEP), odd, 'one unknown line: the whole message stays in English');
  }
  await page.evaluate(() => window.I.setLanguage('hi'));
  // A name that is also a word on the screen is still a name.
  assert.match(await say(NAMED), /Cash Rent/);
  assert.deepEqual(faults, []);
  await context.close();
});

test('language: several sentences together are translated only when every one is known', async () => {
  const context = await browser.newContext();
  const { page } = await open(context);
  await page.evaluate(() => window.I.setLanguage('hi'));
  const [a, b] = SENTENCES;
  const out = await page.evaluate((s) => window.I.translate(s), `${a}. ${b}.`);
  assert.equal(out, `${hi(a)}। ${hi(b)}।`);
  const half = `${a}. Nobody translated this one.`;
  assert.equal(await page.evaluate((s) => window.I.translate(s), half), half);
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

test('a long link in the WhatsApp preview wraps, so the page never scrolls sideways', async () => {
  const css = await readFile(new URL('../apps/web/src/styles.css', import.meta.url), 'utf8');
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.setContent(
    `<style>${css}</style><pre class="wa-preview">https://t.example/t/${'x'.repeat(90)}</pre>`,
  );
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0);
  await page.close();
});
