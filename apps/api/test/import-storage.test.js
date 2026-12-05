// Excel / CSV import of existing tenants (all-or-nothing), and ID photos kept in Cloudflare R2.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { addDays, todayIndia } from '../src/dates.js';
import { createStorage } from '../src/storage.js';
import { loadConfig } from '../src/config.js';
import { signUpOwner, startTestApp, testConfig } from './helpers.js';

let s;
before(async () => {
  s = await startTestApp();
});
after(async () => s.stop());

const today = todayIndia();
const HEADERS = [
  'Name',
  'Mobile',
  'Room',
  'Bed',
  'Move-in date',
  'Rent',
  'Deposit',
  'Agreement',
  'Guardian mobile',
  'ID type',
  'ID number',
];

/** Owner with rooms 101 (3 beds) and 102 (2 beds), both ₹8,000. */
async function setup() {
  const o = await signUpOwner(s.base);
  const base = `/properties/${o.propertyId}`;
  const floor = (await o.a.post(`${base}/floors`, { name: 'Ground' })).body.id;
  for (const [no, sharing] of [
    ['101', 3],
    ['102', 2],
  ])
    await o.a.post(`${base}/rooms`, {
      floor_id: floor,
      room_nos: [no],
      sharing,
      ac: false,
      balcony: false,
      attached_bath: true,
      rent_per_bed: 800000,
      elec_mode: 'meter',
    });
  return { ...o, base };
}

test('import: preview first, then all rows saved; amounts, dates and IDs read like the add form', async () => {
  const { a, base } = await setup();
  const rows = [
    [
      'Priya Nair',
      '98450 11111',
      '101',
      '1',
      '01-11-2026',
      '₹7,500',
      '15000',
      'Monthly',
      '',
      'Aadhaar',
      '1234 5678 9012',
    ],
    ['Rahul Verma', '+91 9845022222', '101', 2, '2026-10-15', '', '', 'yearly', '9845099999', '', ''],
    ['', '', '', '', '', '', '', '', '', '', ''], // blank line in the sheet: skipped
    [
      'Kiran Rao',
      '9845033333',
      ' 102 ',
      '1',
      addDays(today, 7).split('-').reverse().join('/'),
      '9000.50',
      '',
      '',
      '',
      'PAN',
      'abcde1234f',
    ],
  ];
  const dry = await a.post(`${base}/tenants/import`, { headers: [...HEADERS, 'Notes'], rows, dry_run: true });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal(dry.body.ok, true, JSON.stringify(dry.body.errors));
  assert.equal(dry.body.count, 3);
  assert.deepEqual(dry.body.unknown_columns, ['Notes']);
  assert.deepEqual(
    dry.body.preview.map((p) => [p.row, p.name, p.bed, p.rent, p.booked]),
    [
      [2, 'Priya Nair', '101-1', 750000, false],
      [3, 'Rahul Verma', '101-2', 800000, false],
      [5, 'Kiran Rao', '102-1', 900050, true],
    ],
  );
  assert.equal((await a.get(`${base}/tenants?tab=all`)).body.length, 0, 'preview saves nothing');

  const go = await a.post(`${base}/tenants/import`, { headers: HEADERS, rows, dry_run: false });
  assert.equal(go.status, 201, JSON.stringify(go.body));
  assert.equal(go.body.count, 3);
  const all = (await a.get(`${base}/tenants?tab=all`)).body;
  assert.deepEqual(
    all.map((t) => [t.name, t.bed_label, t.state]),
    [
      ['Kiran Rao', '102-1', 'booked'],
      ['Priya Nair', '101-1', 'staying'],
      ['Rahul Verma', '101-2', 'staying'],
    ],
  );
  const rahul = (await a.get(`${base}/tenants/${all[2].id}`)).body;
  assert.deepEqual([rahul.agreement_start, rahul.agreement_end], ['2026-10-15', '2027-09-14']);
  const priya = (await a.get(`${base}/tenants/${all[1].id}`)).body;
  assert.equal(priya.id_number_display, 'XXXX XXXX 9012');
  assert.equal(priya.deposit_agreed, 1500000);

  // Importing the same file again: every row clashes, nothing is added.
  const again = await a.post(`${base}/tenants/import`, { headers: HEADERS, rows, dry_run: false });
  assert.equal(again.status, 400);
  assert.equal((await a.get(`${base}/tenants?tab=all`)).body.length, 3);
});

test('import: one bad row → nothing saved, and every problem listed by spreadsheet row', async () => {
  const { a, base } = await setup();
  const ok = ['Good Person', '9845044444', '101', '1', '01-11-2026', '', '', '', '', '', ''];
  const rows = [
    ok,
    ['', '9845055555', '101', '2', '01-11-2026', '', '', '', '', '', ''], // 3: no name
    ['Bad Mobile', '12345', '101', '3', '01-11-2026', '', '', '', '', '', ''], // 4
    ['No Room', '9845066666', '909', '1', '01-11-2026', '', '', '', '', '', ''], // 5
    ['No Bed', '9845077777', '102', '9', '01-11-2026', '', '', '', '', '', ''], // 6
    ['Bad Date', '9845088888', '102', '1', '31-02-2026', '', '', '', '', '', ''], // 7
    ['Bad Rent', '9845099990', '102', '2', '01-11-2026', 'eight thousand', '', '', '', '', ''], // 8
    ['Same Bed', '9845099991', '101', '1', '01-12-2026', '', '', '', '', '', ''], // 9: bed of row 2
    ['Same Mobile', '9845044444', '102', '2', '01-11-2026', '', '', '', '', '', ''], // 10
    ['Bad Agreement', '9845099992', '102', '2', '01-11-2026', '', '', 'weekly', '', '', ''], // 11
    ['Bad Aadhaar', '9845099993', '102', '2', '01-11-2026', '', '', '', '', 'Aadhaar', '123'], // 12
    ['Far Future', '9845099994', '102', '2', '01-01-2030', '', '', '', '', '', ''], // 13
    ['Bad ID type', '9845099995', '102', '2', '01-11-2026', '', '', '', '', 'Ration', 'X123'], // 14
    ['Bad guardian', '9845099996', '102', '2', '01-11-2026', '', '', '', '777', '', ''], // 15
  ];
  const r = await a.post(`${base}/tenants/import`, { headers: HEADERS, rows, dry_run: true });
  assert.equal(r.body.ok, false);
  const byRow = Object.groupBy(r.body.errors, (e) => e.row);
  assert.deepEqual(Object.keys(byRow).map(Number), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  const msg = (row) => byRow[row].map((e) => e.message).join(' | ');
  assert.match(msg(3), /Name/);
  assert.match(msg(4), /Mobile/);
  assert.match(msg(5), /Room 909 doesn’t exist/);
  assert.match(msg(6), /Room 102 has no bed 9/);
  assert.match(msg(7), /Move-in date: use a date like/);
  assert.match(msg(8), /Rent: enter an amount/);
  assert.match(msg(9), /also given in row 2/);
  assert.match(msg(10), /Same mobile number as row 2/);
  assert.match(msg(11), /monthly or yearly/);
  assert.match(msg(12), /Aadhaar/);
  assert.match(msg(13), /one year from today/);
  assert.match(msg(14), /ID type/);
  assert.match(msg(15), /Guardian/i);
  assert.equal(r.body.count, 1, 'only row 2 is fine');

  const go = await a.post(`${base}/tenants/import`, { headers: HEADERS, rows, dry_run: false });
  assert.equal(go.status, 400);
  assert.equal(go.body.details.rows.length, r.body.errors.length);
  assert.equal((await a.get(`${base}/tenants?tab=all`)).body.length, 0, 'nothing saved, not even row 2');

  const noCols = await a.post(`${base}/tenants/import`, {
    headers: ['Name', 'Phone'],
    rows: [['A', '9845011111']],
  });
  assert.match(noCols.body.errors[0].message, /Missing columns: Room, Bed, Move-in date/);
  const tooMany = await a.post(`${base}/tenants/import`, {
    headers: HEADERS,
    rows: Array.from({ length: 1001 }, () => ok),
  });
  assert.equal(tooMany.status, 400);
});

test('import: 500 tenants in one go', async () => {
  const { a, base, propertyId } = await setup();
  const floor = (await a.post(`${base}/floors`, { name: 'Big block' })).body.id;
  for (let start = 1; start <= 100; start += 50)
    await a.post(`${base}/rooms`, {
      floor_id: floor,
      room_nos: Array.from({ length: 50 }, (_, i) => `B${start + i}`),
      sharing: 5,
      ac: true,
      balcony: false,
      attached_bath: true,
      rent_per_bed: 600000,
      elec_mode: 'none',
    });
  const rows = [];
  for (let room = 1; room <= 100; room++)
    for (let bed = 1; bed <= 5; bed++)
      rows.push([
        `Tenant ${room}-${bed}`,
        `9${100000000 + room * 10 + bed}`,
        `B${room}`,
        String(bed),
        '01-10-2026',
        '',
        '',
        '',
        '',
        '',
        '',
      ]);
  const started = Date.now();
  const r = await a.post(`${base}/tenants/import`, { headers: HEADERS, rows, dry_run: false });
  assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 500));
  assert.equal(r.body.count, 500);
  assert.ok(Date.now() - started < 60_000, 'finishes within a minute');
  const { rows: n } = await s.pool.query('SELECT count(*)::int AS n FROM tenants WHERE property_id = $1', [
    propertyId,
  ]);
  assert.equal(n[0].n, 500);
});

test('no server errors during the import tests', () => {
  assert.ok(!s.logs.some((l) => /"level":"error"/.test(l)), 'no server errors:\n' + s.logs.join('\n'));
});

test('R2: settings all-or-nothing; photos go to the bucket with signed requests', async () => {
  assert.throws(() => testConfig('postgres://x/y', { R2_BUCKET: 'b' }), /R2_ACCOUNT_ID/);
  const store = new Map();
  const seen = [];
  const fake = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || '' });
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.method === 'PUT') {
        store.set(req.url, Buffer.concat(chunks));
        res.end();
      } else if (store.has(req.url)) res.end(store.get(req.url));
      else {
        res.statusCode = 404;
        res.end();
      }
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://x/y',
    JWT_SECRET: 'x'.repeat(40),
    R2_ACCOUNT_ID: 'acc',
    R2_ACCESS_KEY_ID: 'key',
    R2_SECRET_ACCESS_KEY: 'secret',
    R2_BUCKET: 'apka-ids',
    R2_ENDPOINT: `http://127.0.0.1:${fake.address().port}`,
  });
  const r2 = createStorage(config);
  assert.equal(r2.kind, 'r2');
  const put = await r2.put('acc/pg/t1/id_front-1', Buffer.from('photo-bytes'), 'image/jpeg');
  assert.deepEqual(put, { storage: 'r2', storage_key: 'acc/pg/t1/id_front-1', data: null });
  assert.equal(String(await r2.get(put)), 'photo-bytes');
  assert.equal(seen[0].url, '/apka-ids/acc/pg/t1/id_front-1');
  assert.match(seen[0].auth, /^AWS4-HMAC-SHA256 Credential=key\//, 'signed request');
  await assert.rejects(r2.get({ storage_key: 'missing' }), /404/);
  await new Promise((r) => fake.close(r));
  assert.equal(createStorage(testConfig('postgres://x/y')).kind, 'db');
});
