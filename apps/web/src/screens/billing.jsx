// Monthly billing screens: the month's page (meter readings → preview → make bills → late fees),
// one bill (print / WhatsApp / cancel), a tenant's bills, and "Change rent" from a month not billed.
import { useState } from 'preact/hooks';
import { api } from '../api.js';
import { FormError, RupeeField, Submit, TextField, useForm } from '../forms.jsx';
import { Icon } from '../icons.jsx';
import { formatRupees, parseRupees } from '../money.js';
import { moneyPath, whatsappUrl } from '../payments.js';
import { Link } from '../router.jsx';
import { can, currentProperty, useSession } from '../session.js';
import { formatDate, todayIndia } from '../tenants.js';
import { toast } from '../toast.jsx';
import { useLoad } from '../useLoad.js';
import { ReverseForm } from './money.jsx';
import { BackLink, LoadError, Loading, NotFoundInline } from './settings.jsx';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const monthName = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const longMonth = (ym) => `${LONG[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
export function addMonthsYm(ym, n) {
  const i = Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1 + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
}

export const BILL_STATUS = {
  paid: ['Paid', 'tag tag-ok'],
  partly_paid: ['Part paid', 'tag'],
  unpaid: ['Unpaid', 'tag'],
  overdue: ['Overdue', 'tag tag-bad'],
  cancelled: ['Cancelled', 'tag'],
};
export function BillStatus({ status }) {
  const [label, cls] = BILL_STATUS[status] || BILL_STATUS.unpaid;
  return <span class={cls}>{label}</span>;
}

function useBillingPg() {
  const s = useSession();
  return {
    s,
    pg: currentProperty(s),
    canGenerate: can(s, 'billing.generate'),
    canMeter: can(s, 'billing.meter'),
    canReverse: can(s, 'money.reverse'),
    canAdjust: can(s, 'money.adjust'),
  };
}

// ── The month's billing page ─────────────────────────────────────────────
export function Billing() {
  const { pg, canGenerate, canMeter } = useBillingPg();
  const thisMonth = todayIndia().slice(0, 7);
  const fromUrl = new URLSearchParams(window.location.search).get('m');
  const [ym, setYm] = useState(fromUrl && MONTH_RE.test(fromUrl) ? fromUrl : thisMonth);
  const d = useLoad(pg ? `${moneyPath(pg.id)}/billing/${ym}` : null, { fresh: true });
  if (!pg) return null;
  const go = (n) => {
    const next = addMonthsYm(ym, n);
    setYm(next);
    window.history.replaceState(null, '', `/billing?m=${next}`);
  };
  const latest = addMonthsYm(thisMonth, 1);
  const b = d.data?.month === ym ? d.data : null;
  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        Monthly billing
      </h1>
      <p class="lead" translate="no">
        {pg.name}
      </p>
      <nav class="month-nav" aria-label="Choose month">
        <button
          type="button"
          class="btn btn-outline btn-small"
          onClick={() => go(-1)}
          disabled={b && ym <= b.first_bill_month}
          aria-label={`Previous month, ${longMonth(addMonthsYm(ym, -1))}`}
        >
          ‹
        </button>
        <h2 class="month-name" aria-live="polite">
          {longMonth(ym)}
        </h2>
        <button
          type="button"
          class="btn btn-outline btn-small"
          onClick={() => go(1)}
          disabled={ym >= latest}
          aria-label={`Next month, ${longMonth(addMonthsYm(ym, 1))}`}
        >
          ›
        </button>
      </nav>
      {!b && d.loading ? (
        <Loading />
      ) : d.error ? (
        <LoadError error={d.error} onRetry={d.reload} />
      ) : !b ? (
        <Loading />
      ) : (
        <MonthView key={ym} pg={pg} b={b} reload={d.reload} canGenerate={canGenerate} canMeter={canMeter} />
      )}
    </>
  );
}

function MonthView({ pg, b, reload, canGenerate, canMeter }) {
  const before = !b.can_bill && b.month < b.first_bill_month;
  return (
    <>
      {b.bills.length > 0 && (
        <dl class="kpis">
          <div class="kpi">
            <dt>Bills</dt>
            <dd>{b.totals.count}</dd>
          </div>
          <div class="kpi">
            <dt>Billed</dt>
            <dd>{formatRupees(b.totals.billed)}</dd>
          </div>
          <div class="kpi">
            <dt>Collected</dt>
            <dd>{formatRupees(b.totals.paid)}</dd>
          </div>
          <div class={`kpi${b.totals.due > 0 ? ' kpi-due' : ''}`}>
            <dt>Still due</dt>
            <dd>{formatRupees(b.totals.due)}</dd>
          </div>
        </dl>
      )}
      {before ? (
        <p class="empty">
          Billing in Apka PG starts from {longMonth(b.first_bill_month)}. Older dues go in as “Opening dues”
          on each tenant’s page.
        </p>
      ) : (
        <>
          <Meters pg={pg} b={b} reload={reload} canMeter={canMeter} />
          {canGenerate && b.can_bill && <MakeBills pg={pg} b={b} reload={reload} />}
        </>
      )}
      <section aria-labelledby="bills-h">
        <h2 id="bills-h">Bills of {longMonth(b.month)}</h2>
        {b.bills.length === 0 ? (
          <p class="mut">No bills made for this month yet.</p>
        ) : (
          <ul class="menu-list pay-list">
            {b.bills.map((x) => (
              <li key={x.id}>
                <Link href={`/invoices/${x.id}`}>
                  <span class="two-line">
                    <b>
                      {x.tenant_name} <BillStatus status={x.status} />
                    </b>
                    <small class="mut">
                      {x.bed_label ? `Bed ${x.bed_label} · ` : ''}
                      {x.invoice_no}
                      {x.days < x.period_days ? ` · ${x.days} of ${x.period_days} days` : ''}
                      {x.due > 0 && x.status !== 'cancelled' ? ` · ${formatRupees(x.due)} due` : ''}
                    </small>
                  </span>
                  <span class={`amt${x.status === 'cancelled' ? ' struck' : ''}`}>
                    {formatRupees(x.total)}
                  </span>
                  <Icon name="chevron" size={18} class="chev" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      {canGenerate && b.totals.overdue > 0 && b.settings.late_fee > 0 && (
        <LateFees pg={pg} b={b} reload={reload} />
      )}
      <p class="mut small">
        {b.settings.billing_cycle === 'calendar' ? 'Calendar month' : 'From each move-in date'} · due on
        {b.settings.billing_cycle === 'calendar'
          ? ` the ${ordinal(b.settings.due_day)}`
          : ' the first day'} · {b.settings.grace_days} grace days · late fee{' '}
        {formatRupees(b.settings.late_fee)} · electricity {formatRupees(b.settings.unit_rate)} a unit
        {b.settings.gst_pct ? ` · GST ${b.settings.gst_pct}%` : ''}. Change these in PG settings.
      </p>
    </>
  );
}

const ordinal = (n) => {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th';
  return `${n}${s}`;
};

// ── Step 1: meter readings ───────────────────────────────────────────────
function Meters({ pg, b, reload, canMeter }) {
  if (!b.readings.length) return null;
  if (!b.electricity_billed)
    return (
      <p class="mut">
        Meter electricity is billed a month later: {longMonth(b.first_bill_month)}’s readings go on{' '}
        {longMonth(addMonthsYm(b.first_bill_month, 1))}’s bills.
      </p>
    );
  const done = b.readings.filter((r) => r.saved).length;
  return (
    <section aria-labelledby="meter-h">
      <h2 id="meter-h">
        1. Meter readings for {longMonth(b.electricity_month)}{' '}
        <small class="mut">
          ({done} of {b.readings.length})
        </small>
      </h2>
      <p class="mut small">
        Read each meter at the end of {longMonth(b.electricity_month)}. Its units go on {longMonth(b.month)}’s
        bills, shared by the days each person stayed.
      </p>
      <ul class="meter-list">
        {b.readings.map((r) => (
          <MeterRow
            key={r.room_id}
            pg={pg}
            em={b.electricity_month}
            r={r}
            rate={b.settings.unit_rate}
            reload={reload}
            canMeter={canMeter}
          />
        ))}
      </ul>
    </section>
  );
}

function MeterRow({ pg, em, r, rate, reload, canMeter }) {
  const f = useForm({ opening: r.opening ?? '', closing: r.closing ?? '' });
  const [editing, setEditing] = useState(!r.saved);
  const num = (v) => (String(v).trim() === '' ? NaN : Number(String(v).replace(/[,\s]/g, '')));
  const o = num(f.values.opening);
  const c = num(f.values.closing);
  const units = Number.isInteger(o) && Number.isInteger(c) && c >= o ? c - o : null;
  if (r.billed || !editing || !canMeter)
    return (
      <li class="meter-row">
        <b>Room {r.room_no}</b>
        <span class="mut">
          {r.saved
            ? `${r.opening} → ${r.closing} = ${r.units} units · ${formatRupees(r.amount)}`
            : 'Not read yet'}
        </span>
        {r.billed ? (
          <span class="tag">Billed</span>
        ) : (
          canMeter && (
            <button type="button" class="link-btn" onClick={() => setEditing(true)}>
              {r.saved ? 'Change' : 'Enter'}
            </button>
          )
        )}
      </li>
    );
  const send = (v) => {
    const fields = {};
    const op = num(v.opening);
    const cl = num(v.closing);
    if (!Number.isInteger(op) || op < 0) fields.opening = 'Enter the reading in whole units';
    if (!Number.isInteger(cl) || cl < 0) fields.closing = 'Enter the reading in whole units';
    else if (Number.isInteger(op) && cl < op) fields.closing = 'Can’t be less than the opening reading';
    if (Object.keys(fields).length)
      return Promise.resolve({ ok: false, status: 400, error: null, fields, data: null });
    return api('PUT', `${moneyPath(pg.id)}/meter-readings/${em}/${r.room_id}`, { opening: op, closing: cl });
  };
  return (
    <li class="meter-row is-editing">
      <form
        ref={f.formRef}
        class="meter-form"
        noValidate
        aria-label={`Room ${r.room_no} meter`}
        onSubmit={f.submit(send, () => {
          toast(`Room ${r.room_no} saved`);
          setEditing(false);
          reload();
        })}
      >
        <b>Room {r.room_no}</b>
        <TextField
          label="Opening"
          inputMode="numeric"
          value={f.values.opening}
          onInput={f.set('opening')}
          error={f.errors.opening}
          maxLength={9}
        />
        <TextField
          label="Closing"
          inputMode="numeric"
          value={f.values.closing}
          onInput={f.set('closing')}
          error={f.errors.closing}
          maxLength={9}
        />
        <p class="mut small meter-calc" aria-live="polite">
          {units !== null ? `${units} units × ${formatRupees(rate)} = ${formatRupees(units * rate)}` : ' '}
        </p>
        <FormError error={f.formError} />
        <div class="row">
          <Submit busy={f.busy}>Save</Submit>
          {r.saved && (
            <button type="button" class="btn btn-ghost" onClick={() => setEditing(false)}>
              Cancel
            </button>
          )}
        </div>
      </form>
    </li>
  );
}

// ── Step 2: preview, then make the bills ─────────────────────────────────
function MakeBills({ pg, b, reload }) {
  const s = useSession();
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const path = `${moneyPath(pg.id)}/billing/${b.month}/generate`;
  const look = async () => {
    setBusy(true);
    setError(null);
    const r = await api('POST', path, { dry_run: true });
    setBusy(false);
    if (r.ok) setPreview(r.data);
    else setError(r.error);
  };
  const make = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await api('POST', path, {});
    setBusy(false);
    if (r.ok) {
      toast(r.data.message);
      setPreview(null);
      reload();
    } else setError(r.error);
  };
  const step = b.readings.length && b.electricity_billed ? '2.' : '';
  return (
    <section aria-labelledby="make-h">
      <h2 id="make-h">{step} Make bills</h2>
      <FormError error={error} />
      {!preview ? (
        <>
          <p class="mut small">
            See every bill before anything is saved. Pressing it again later only adds bills for tenants who
            don’t have one yet — never a double bill.
          </p>
          <button type="button" class="btn" onClick={look} disabled={busy}>
            {busy ? 'Working it out…' : `Preview ${monthName(b.month)} bills`}
          </button>
        </>
      ) : !preview.ok ? (
        <div class="notice-bad" role="alert">
          {preview.unpriced?.length ? (
            <p>
              {preview.message}{' '}
              {can(s, 'property.edit') && <Link href="/settings/services">Open Services</Link>}
            </p>
          ) : (
            <p>
              Enter {preview.electricity_month_name} meter readings first for room{' '}
              {preview.missing.join(', ')}. No bills can be made until every meter room is read.
            </p>
          )}
          <button type="button" class="btn btn-ghost" onClick={() => setPreview(null)}>
            OK
          </button>
        </div>
      ) : preview.count === 0 ? (
        <p class="mut">
          {preview.skipped
            ? `All ${preview.skipped} bills for ${preview.month_name} already exist.`
            : `Nobody stays in ${preview.month_name}, so there is nothing to bill.`}{' '}
          <button type="button" class="link-btn" onClick={() => setPreview(null)}>
            Close
          </button>
        </p>
      ) : (
        <div class="preview">
          <p>
            <b>
              {preview.count} {preview.count === 1 ? 'bill' : 'bills'}, {formatRupees(preview.total)} in all
            </b>
            {preview.skipped ? ` · ${preview.skipped} already made, left as they are` : ''}
          </p>
          <ul class="preview-list">
            {preview.bills.map((x) => (
              <li key={x.tenant.id}>
                <details>
                  <summary>
                    <span>
                      {x.tenant.name}
                      {x.bed ? <small class="mut"> · {x.bed}</small> : null}
                    </span>
                    <b>{formatRupees(x.total)}</b>
                  </summary>
                  <BillLines lines={x.lines} total={x.total} />
                  <p class="mut small">Due {formatDate(x.due_date)}</p>
                </details>
              </li>
            ))}
          </ul>
          <div class="row">
            <button type="button" class="btn" onClick={make} disabled={busy}>
              {busy ? 'Making bills…' : `Make ${preview.count} ${preview.count === 1 ? 'bill' : 'bills'}`}
            </button>
            <button type="button" class="btn btn-ghost" onClick={() => setPreview(null)} disabled={busy}>
              Not now
            </button>
          </div>
          <p class="mut small">Once made, a bill can’t be edited — only cancelled, with a reason.</p>
        </div>
      )}
    </section>
  );
}

function BillLines({ lines, total }) {
  return (
    <table class="bill-lines">
      <tbody>
        {lines.map((l, i) => (
          <tr key={i}>
            <th scope="row">{l.label}</th>
            <td>{formatRupees(l.amount)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">Total</th>
          <td>{formatRupees(total)}</td>
        </tr>
      </tfoot>
    </table>
  );
}

// ── Late fees ────────────────────────────────────────────────────────────
function LateFees({ pg, b, reload }) {
  const [check, setCheck] = useState(null);
  const [busy, setBusy] = useState(false);
  const path = `${moneyPath(pg.id)}/billing/${b.month}/late-fees`;
  const run = async (dry) => {
    if (busy) return;
    setBusy(true);
    const r = await api('POST', path, { dry_run: dry });
    setBusy(false);
    if (!r.ok) return toast(r.error, { tone: 'bad' });
    if (dry) return setCheck(r.data);
    toast(r.data.message || 'Done');
    setCheck(null);
    reload();
  };
  return (
    <section aria-labelledby="late-h">
      <h2 id="late-h">Late fees</h2>
      {!check ? (
        <>
          <p class="mut small">
            {formatRupees(b.settings.late_fee)} once per bill, only when it is still unpaid{' '}
            {b.settings.grace_days} days after its due date. A waived late fee is never added again.
          </p>
          <button type="button" class="btn btn-outline" onClick={() => run(true)} disabled={busy}>
            Check late fees
          </button>
        </>
      ) : check.count === 0 ? (
        <p class="mut">
          {check.message}{' '}
          <button type="button" class="link-btn" onClick={() => setCheck(null)}>
            Close
          </button>
        </p>
      ) : (
        <div class="preview">
          <ul class="preview-list">
            {check.fees.map((f) => (
              <li key={f.invoice_id}>
                <span>
                  {f.tenant.name}{' '}
                  <small class="mut">
                    · {formatRupees(f.unpaid)} unpaid since {formatDate(f.due_date)}
                  </small>
                </span>
                <b>{formatRupees(f.fee)}</b>
              </li>
            ))}
          </ul>
          <div class="row">
            <button type="button" class="btn" onClick={() => run(false)} disabled={busy}>
              Add {check.count} late {check.count === 1 ? 'fee' : 'fees'}
            </button>
            <button type="button" class="btn btn-ghost" onClick={() => setCheck(null)} disabled={busy}>
              Not now
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

// ── One bill ─────────────────────────────────────────────────────────────
export function InvoiceCard({ inv }) {
  const pg = inv.pg;
  const cancelled = inv.status === 'cancelled';
  return (
    <article
      translate="no"
      class={`receipt bill${cancelled ? ' is-reversed' : ''}`}
      aria-label={`Bill ${inv.invoice_no}`}
    >
      <header class="receipt-head">
        <h2>{pg.name}</h2>
        {(pg.address || pg.city) && <p>{[pg.address, pg.city].filter(Boolean).join(', ')}</p>}
        {(pg.phone || pg.gstin) && (
          <p>
            {[pg.phone && `Phone ${pg.phone.replace(/^\+91/, '')}`, pg.gstin && `GSTIN ${pg.gstin}`]
              .filter(Boolean)
              .join(' · ')}
          </p>
        )}
      </header>
      <p class="receipt-title">
        <span>{inv.month_name} bill</span>
        <b>{inv.invoice_no}</b>
      </p>
      {cancelled && (
        <p class="stamp" role="note">
          This bill was cancelled. Nothing is owed on it.
        </p>
      )}
      <dl class="receipt-rows">
        <div>
          <dt>Bill to</dt>
          <dd>
            {inv.tenant.name}
            {inv.bed ? `, bed ${inv.bed}` : ''}
          </dd>
        </div>
        <div>
          <dt>Period</dt>
          <dd>
            {formatDate(inv.period_start)} – {formatDate(inv.period_end)}
          </dd>
        </div>
        <div>
          <dt>Bill date</dt>
          <dd>{formatDate(inv.bill_date)}</dd>
        </div>
        <div>
          <dt>Due by</dt>
          <dd>{formatDate(inv.due_date)}</dd>
        </div>
      </dl>
      <BillLines lines={inv.lines} total={inv.total} />
      <p class="receipt-words">{inv.total_words}</p>
      {!cancelled && (
        <p class="bill-state">
          <BillStatus status={inv.status} />{' '}
          {inv.status === 'paid'
            ? 'Paid in full. Thank you!'
            : inv.paid > 0
              ? `${formatRupees(inv.paid)} paid · ${formatRupees(inv.due)} to pay`
              : `${formatRupees(inv.due)} to pay`}
        </p>
      )}
      {!cancelled && inv.due > 0 && pg.upi_id && (
        <p class="bill-upi">
          Pay by UPI to <b>{pg.upi_id}</b>
        </p>
      )}
      <p class="receipt-foot">Computer-made bill; no signature needed.</p>
    </article>
  );
}

const billMessage = (inv, url) =>
  [
    `${inv.month_name} bill ${inv.invoice_no} — ${inv.pg.name}`,
    `Hi ${inv.tenant.name}, your bill for ${formatDate(inv.period_start)} – ${formatDate(inv.period_end)} is ${formatRupees(inv.total)}${inv.due > 0 && inv.due !== inv.total ? ` (${formatRupees(inv.due)} still to pay)` : ''}, due by ${formatDate(inv.due_date)}.`,
    inv.pg.upi_id && inv.due > 0 ? `Pay by UPI to ${inv.pg.upi_id}` : '',
    url ? `View or download: ${url}` : '',
    'Thank you!',
  ]
    .filter(Boolean)
    .join('\n');

export function InvoicePage({ id }) {
  const { pg } = useBillingPg();
  const d = useLoad(pg ? `${moneyPath(pg.id)}/invoices/${id}` : null, { fresh: true });
  if (!pg) return null;
  if (d.loading && !d.data) return <Loading />;
  if (d.status === 404) return <NotFoundInline what="Bill" back="/billing" />;
  if (d.error) return <LoadError error={d.error} onRetry={d.reload} />;
  return <InvoiceView key={d.data.id} pg={pg} inv={d.data} reload={d.reload} />;
}

function InvoiceView({ pg, inv, reload }) {
  const { canAdjust, canReverse } = useBillingPg();
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const base = `${moneyPath(pg.id)}/invoices/${inv.id}`;
  const linkUrl = (token) => `${window.location.origin}/r/${token}`;
  const cancelled = inv.status === 'cancelled';
  const share = async () => {
    const win = window.open('', '_blank'); // at once: phones block pop-ups opened after a wait
    if (win) win.opener = null;
    setBusy(true);
    const res = await api('POST', `${base}/link`);
    setBusy(false);
    if (!res.ok) toast('Couldn’t make the link — sending the bill as text', { tone: 'bad' });
    const url = whatsappUrl(inv.tenant.mobile, billMessage(inv, res.ok ? linkUrl(res.data.token) : null));
    if (win) win.location.href = url;
    else window.location.href = url;
    reload();
  };
  const linkOff = async () => {
    setBusy(true);
    const res = await api('POST', `${base}/link/off`);
    setBusy(false);
    if (res.ok) {
      toast('Link switched off. Anyone opening it now sees “not active”.');
      reload();
    } else toast(res.error, { tone: 'bad' });
  };
  return (
    <>
      <div class="no-print">
        <BackLink href={`/tenants/${inv.tenant.id}`} label={`Back to ${inv.tenant.name}`} />
        <h1 class="page-title" tabIndex={-1}>
          Bill <span class="nowrap">{inv.invoice_no}</span>
        </h1>
      </div>
      <InvoiceCard inv={inv} />
      <div class="row actions no-print">
        {!cancelled && inv.due > 0 && (
          <Link href={`/payments/new?tenant=${inv.tenant.id}`} class="btn">
            Collect payment
          </Link>
        )}
        {!cancelled && (
          <button type="button" class="btn btn-outline" onClick={share} disabled={busy}>
            Share on WhatsApp
          </button>
        )}
        <button type="button" class="btn btn-outline" onClick={() => window.print()}>
          Print / Save as PDF
        </button>
      </div>
      {inv.link?.active && (
        <div class="no-print link-box">
          <p class="mut small">
            Shared link: <a href={`/r/${inv.link.token}`}>{linkUrl(inv.link.token)}</a>
          </p>
          {canAdjust && (
            <button type="button" class="link-btn" onClick={linkOff} disabled={busy}>
              Switch off this link
            </button>
          )}
        </div>
      )}
      <p class="no-print">
        <Link href={`/billing?m=${inv.month}`}>All {inv.month_name} bills</Link>
      </p>
      {canReverse && !cancelled && inv.ledger_id && (
        <div class="no-print">
          {cancelling ? (
            <ReverseForm
              pg={pg}
              entryId={inv.ledger_id}
              what={`bill ${inv.invoice_no}`}
              onDone={() => {
                setCancelling(false);
                reload();
              }}
              onCancel={() => setCancelling(false)}
            />
          ) : (
            <>
              <p class="mut small">
                A wrong bill can’t be edited. Cancel it with a reason, then add the right amount as a charge
                on the tenant’s page.
              </p>
              <button type="button" class="btn btn-danger-outline" onClick={() => setCancelling(true)}>
                Cancel this bill
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}

// ── On the tenant's page ─────────────────────────────────────────────────
export function TenantBills({ bills }) {
  const [all, setAll] = useState(false);
  if (!bills?.length) return null;
  const shown = all ? bills : bills.slice(0, 6);
  return (
    <>
      <h3>Bills</h3>
      <ul class="menu-list pay-list">
        {shown.map((x) => (
          <li key={x.id}>
            <Link href={`/invoices/${x.id}`}>
              <span class="two-line">
                <b>
                  {monthName(x.month)} <BillStatus status={x.status} />
                </b>
                <small class="mut">
                  {x.invoice_no} · due {formatDate(x.due_date)}
                  {x.due > 0 && x.status !== 'cancelled' && x.due !== x.total
                    ? ` · ${formatRupees(x.due)} left`
                    : ''}
                </small>
              </span>
              <span class={`amt${x.status === 'cancelled' ? ' struck' : ''}`}>{formatRupees(x.total)}</span>
              <Icon name="chevron" size={18} class="chev" />
            </Link>
          </li>
        ))}
      </ul>
      {bills.length > 6 && !all && (
        <button type="button" class="link-btn" onClick={() => setAll(true)}>
          Show all {bills.length} bills
        </button>
      )}
    </>
  );
}

/** "Change rent" from a month not yet billed (owner and manager). */
export function ChangeRent({ pg, t, onDone }) {
  const [open, setOpen] = useState(false);
  const thisMonth = todayIndia().slice(0, 7);
  const f = useForm({ from_month: addMonthsYm(thisMonth, 1), rent: '' });
  if (!open)
    return (
      <button type="button" class="btn btn-small btn-outline" onClick={() => setOpen(true)}>
        Change rent
      </button>
    );
  const send = (v) => {
    const rent = parseRupees(v.rent);
    const fields = {};
    if (!MONTH_RE.test(v.from_month)) fields.from_month = 'Choose a month';
    if (rent === null) fields.rent = 'Enter the new rent';
    else if (Number.isNaN(rent)) fields.rent = 'Enter an amount like 8500';
    if (Object.keys(fields).length)
      return Promise.resolve({ ok: false, status: 400, error: null, fields, data: null });
    return api('POST', `/properties/${pg.id}/tenants/${t.id}/rent`, { from_month: v.from_month, rent });
  };
  return (
    <form
      ref={f.formRef}
      class="form confirm"
      noValidate
      aria-label="Change rent"
      onSubmit={f.submit(send, () => {
        toast(`New rent saved from ${monthName(f.values.from_month)}`);
        setOpen(false);
        onDone();
      })}
    >
      <p>
        <b>Change rent</b> — bills already made keep their rent. The new rent starts from the month you
        choose.
      </p>
      <FormError error={f.formError} />
      <TextField
        label="From month"
        type="month"
        value={f.values.from_month}
        onInput={f.set('from_month')}
        error={f.errors.from_month}
        min={t.move_in.slice(0, 7)}
        max={addMonthsYm(thisMonth, 12)}
      />
      <RupeeField
        label="New rent a month"
        value={f.values.rent}
        onInput={f.set('rent')}
        error={f.errors.rent}
      />
      <div class="row">
        <Submit busy={f.busy}>Save new rent</Submit>
        <button type="button" class="btn btn-ghost" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}
