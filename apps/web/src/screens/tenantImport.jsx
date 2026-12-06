// Import tenants from Excel or CSV (owner only). The file is read on this device; the server
// checks every row and saves all or nothing.
import { useState } from 'preact/hooks';
import { api } from '../api.js';
import { parseCsv, toCsv } from '../csv.js';
import { formatRupees } from '../money.js';
import { navigate } from '../router.jsx';
import { can, currentProperty, useSession } from '../session.js';
import { formatDate, tenantsPath } from '../tenants.js';
import { toast } from '../toast.jsx';
import { BackLink, OwnerOnly } from './settings.jsx';

const TEMPLATE = [
  [
    'Name',
    'Mobile',
    'Room',
    'Bed',
    'Move-in date',
    'Rent',
    'Deposit',
    'Agreement',
    'Agreement start',
    'Lock-in months',
    'Notice days',
    'Guardian name',
    'Guardian mobile',
    'Occupation',
    'College or company',
    'Permanent address',
    'ID type',
    'ID number',
    'Food',
    'Laundry',
    'Parking',
  ],
  [
    'Priya Nair',
    '9845011111',
    '101',
    '1',
    '01-11-2026',
    '8000',
    '16000',
    'Monthly',
    '',
    '',
    '30',
    'Mohan Nair',
    '9845099999',
    'Student',
    'COEP',
    'Kochi',
    'Aadhaar',
    '1234 5678 9012',
    '',
    '',
    '',
  ],
];

/** Excel cell → text the server reads (dates as DD-MM-YYYY). */
function cellText(c) {
  if (c === null || c === undefined) return '';
  if (c instanceof Date) {
    const p = (n) => String(n).padStart(2, '0');
    return `${p(c.getUTCDate())}-${p(c.getUTCMonth() + 1)}-${c.getUTCFullYear()}`;
  }
  return String(c).slice(0, 300);
}

async function readFile(file) {
  if (file.size > 5 * 1024 * 1024)
    throw new Error('The file is bigger than 5 MB. Split it into smaller files.');
  if (/\.xlsx$/i.test(file.name)) {
    const { readSheet } = await import('read-excel-file/universal-single-thread');
    return (await readSheet(await file.arrayBuffer())).map((r) => r.map(cellText));
  }
  if (/\.(csv|txt)$/i.test(file.name)) return parseCsv(await file.text());
  throw new Error('Choose an Excel (.xlsx) or CSV file');
}

export function TenantImport() {
  const s = useSession();
  const pg = currentProperty(s);
  if (!can(s, 'tenant.import')) return <OwnerOnly title="Import tenants" />;
  if (!pg) return null;
  return <ImportInner key={pg.id} pg={pg} />;
}

function ImportInner({ pg }) {
  const [file, setFile] = useState(null);
  const [sheet, setSheet] = useState(null); // { headers, rows }
  const [check, setCheck] = useState(null); // server's dry-run answer
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const download = () => {
    const blob = new Blob([`\uFEFF${toCsv(TEMPLATE)}`], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'apka-pg-tenants-template.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const choose = async (f) => {
    setFile(f);
    setSheet(null);
    setCheck(null);
    setError(null);
    setBusy(true);
    try {
      const all = await readFile(f);
      if (all.length < 2) throw new Error('The file needs a header row and at least one tenant.');
      const data = { headers: all[0].map(String), rows: all.slice(1) };
      setSheet(data);
      const r = await api('POST', `${tenantsPath(pg.id)}/import`, { ...data, dry_run: true });
      if (r.ok) setCheck(r.data);
      else setError(r.error);
    } catch (err) {
      setError(err.message || 'This file can’t be read.');
    }
    setBusy(false);
  };

  const commit = async () => {
    setBusy(true);
    const r = await api('POST', `${tenantsPath(pg.id)}/import`, { ...sheet, dry_run: false });
    setBusy(false);
    if (r.ok) {
      toast(`${r.data.count} tenants imported`);
      navigate('/tenants');
    } else if (r.data?.details?.rows)
      setCheck({ ok: false, errors: r.data.details.rows, count: 0, preview: [] });
    else setError(r.error);
  };

  return (
    <>
      <BackLink href="/tenants" />
      <h1 class="page-title" tabIndex={-1}>
        Import tenants
      </h1>
      <p class="lead">
        Into {pg.name}. Add rooms first. If any row has a problem, nothing is imported and you see the list to
        fix.
      </p>
      <ol class="points numbered">
        <li>
          <span>
            Download the template and fill one row per tenant.{' '}
            <button type="button" class="link-btn" onClick={download}>
              Download template (CSV)
            </button>
          </span>
        </li>
        <li>
          <span>Save it as Excel (.xlsx) or CSV, then choose the file below.</span>
        </li>
        <li>
          <span>
            Food, Laundry and Parking: leave empty, and the tenant follows the PG (Settings → Services). Fill
            one in only for a tenant who pays differently (0 = doesn’t take it).
          </span>
        </li>
        <li>
          <span>Check the preview, then import.</span>
        </li>
      </ol>
      <label class="btn btn-outline file-btn">
        {busy && !check ? 'Reading…' : file ? 'Choose another file' : 'Choose file'}
        <input
          type="file"
          accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          class="sr-only"
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (f) choose(f);
          }}
        />
      </label>
      {file && <p class="mut small">{file.name}</p>}
      {error && (
        <p class="notice-bad" role="alert">
          {error}
        </p>
      )}

      {check && !check.ok && (
        <section aria-labelledby="problems">
          <h2 id="problems">Fix these rows</h2>
          <p class="notice-bad" role="alert">
            {check.errors.length === 1 ? '1 problem' : `${check.errors.length} problems`} — nothing was
            imported. Correct the file and choose it again.
          </p>
          <div class="table-wrap">
            <table class="tbl">
              <thead>
                <tr>
                  <th scope="col">Row</th>
                  <th scope="col">Problem</th>
                </tr>
              </thead>
              <tbody>
                {check.errors.slice(0, 300).map((e, i) => (
                  <tr key={i}>
                    <td>{e.row ?? '—'}</td>
                    <td>{e.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {check && check.ok && (
        <section aria-labelledby="ready">
          <h2 id="ready">{check.count === 1 ? '1 tenant ready' : `${check.count} tenants ready`}</h2>
          {check.unknown_columns?.length > 0 && (
            <p class="mut small">Columns not used: {check.unknown_columns.join(', ')}</p>
          )}
          <div class="table-wrap">
            <table class="tbl">
              <thead>
                <tr>
                  <th scope="col">Row</th>
                  <th scope="col">Name</th>
                  <th scope="col">Bed</th>
                  <th scope="col">Move-in</th>
                  <th scope="col" class="num">
                    Rent
                  </th>
                </tr>
              </thead>
              <tbody>
                {check.preview.slice(0, 500).map((p) => (
                  <tr key={p.row}>
                    <td>{p.row}</td>
                    <td>
                      {p.name} {p.booked && <span class="tag">Booked</span>}
                    </td>
                    <td>{p.bed}</td>
                    <td>{formatDate(p.move_in)}</td>
                    <td class="num">{formatRupees(p.rent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button type="button" class="btn btn-block" disabled={busy} onClick={commit}>
            {busy ? 'Importing…' : `Import ${check.count} tenants`}
          </button>
        </section>
      )}
    </>
  );
}
