// Money screens: payments list, collect a payment or deposit, receipt (print / WhatsApp), the
// receipt behind a shared link, deposit register, and the account on each tenant's page.
import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../api.js';
import { FormError, RupeeField, Segmented, SelectField, Submit, TextField, useForm } from '../forms.jsx';
import { Icon } from '../icons.jsx';
import { formatRupees, parseRupees, rupeesInput } from '../money.js';
import {
  duesText,
  MODES,
  moneyPath,
  NEEDS_REFERENCE,
  newKey,
  receiptMessage,
  referenceLabel,
  whatsappUrl,
} from '../payments.js';
import { Link, navigate } from '../router.jsx';
import { can, currentProperty, useSession } from '../session.js';
import { addDays, formatDate, STATE, tenantsPath, todayIndia } from '../tenants.js';
import { toast } from '../toast.jsx';
import { useLoad } from '../useLoad.js';
import { InvoiceCard, TenantBills } from './billing.jsx';
import { SettlementCard } from './moveout.jsx';
import { BackLink, LoadError, Loading, NotFoundInline } from './settings.jsx';

const invalid = (fields) => Promise.resolve({ ok: false, status: 400, error: null, fields, data: null });

/** Earliest date this person may enter: caretakers yesterday, owner and manager 60 days back. */
const earliest = (s) => addDays(todayIndia(), s.profile.user.role === 'caretaker' ? -1 : -60);

function useMoneyPg() {
  const s = useSession();
  return {
    s,
    pg: currentProperty(s),
    canAdjust: can(s, 'money.adjust'),
    canReverse: can(s, 'money.reverse'),
  };
}

// ── Payments ─────────────────────────────────────────────────────────────
export function Payments() {
  const { pg } = useMoneyPg();
  const today = todayIndia();
  const [range, setRange] = useState({ from: addDays(today, -29), to: today });
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const d = useLoad(
    pg
      ? `${moneyPath(pg.id)}/payments?from=${range.from}&to=${range.to}${query ? `&q=${encodeURIComponent(query)}` : ''}`
      : null,
  );
  if (!pg) return null;
  const setDate = (k) => (e) => {
    const v = e.currentTarget.value;
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) setRange((r) => ({ ...r, [k]: v }));
  };
  return (
    <>
      <div class="title-row">
        <h1 class="page-title" tabIndex={-1}>
          Payments
        </h1>
        <Link href="/payments/new" class="btn btn-small">
          Collect payment
        </Link>
      </div>
      <p class="lead" translate="no">
        {pg.name}
      </p>
      {d.data && (
        <dl class="kpis">
          <div class="kpi">
            <dt>Today</dt>
            <dd>{formatRupees(d.data.today_total)}</dd>
          </div>
          <div class="kpi">
            <dt>
              {d.data.from === addDays(d.data.to, -29) && d.data.to === today
                ? 'Last 30 days'
                : 'In these dates'}
            </dt>
            <dd>{formatRupees(d.data.totals.all)}</dd>
          </div>
          <div class="kpi">
            <dt>Rent &amp; dues</dt>
            <dd>{formatRupees(d.data.totals.rent)}</dd>
          </div>
          <div class="kpi">
            <dt>Deposits</dt>
            <dd>{formatRupees(d.data.totals.deposit)}</dd>
          </div>
        </dl>
      )}
      {d.data && d.data.totals.count > 0 && (
        <ul class="mode-totals" aria-label="By payment mode">
          {MODES.filter(([m]) => d.data.totals.by_mode[m]).map(([m, label]) => (
            <li key={m}>
              <span>{label}</span> <b>{formatRupees(d.data.totals.by_mode[m])}</b>
            </li>
          ))}
        </ul>
      )}
      <form class="filters" aria-label="Choose payments" onSubmit={(e) => e.preventDefault()}>
        <div class="flt">
          <label for="pay-from">From</label>
          <input
            id="pay-from"
            class="input"
            type="date"
            value={range.from}
            max={range.to}
            onChange={setDate('from')}
          />
        </div>
        <div class="flt">
          <label for="pay-to">To</label>
          <input
            id="pay-to"
            class="input"
            type="date"
            value={range.to}
            max={today}
            onChange={setDate('to')}
          />
        </div>
        <div class="flt flt-grow">
          <label for="pay-q">Search</label>
          <input
            id="pay-q"
            class="input"
            type="search"
            value={q}
            onInput={(e) => setQ(e.currentTarget.value)}
            placeholder="Name, receipt or UTR"
            autoComplete="off"
            maxLength={60}
          />
        </div>
      </form>
      {d.loading && !d.data ? (
        <Loading />
      ) : d.error ? (
        <LoadError error={d.error} onRetry={d.reload} />
      ) : d.data.entries.length === 0 ? (
        <p class="empty">
          {query ? 'No payments match this search.' : 'No payments in these dates yet.'}{' '}
          <Link href="/payments/new">Collect a payment</Link>
        </p>
      ) : (
        <ul class="menu-list pay-list">
          {d.data.entries.map((e) => (
            <li key={e.id}>
              <Link href={`/receipts/${e.id}`}>
                <span class="two-line">
                  <b>
                    {e.tenant.name} {e.bucket === 'deposit' && <span class="tag">Deposit</span>}
                    {e.reversed && <span class="tag tag-bad">Reversed</span>}
                  </b>
                  <small class="mut">
                    {formatDate(e.date)} · {e.mode_label}
                    {e.reference ? ` ${e.reference}` : ''} · {e.receipt_no}
                  </small>
                </span>
                <span class={`amt${e.reversed ? ' struck' : ''}`}>{formatRupees(e.amount)}</span>
                <Icon name="chevron" size={18} class="chev" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      <p class="mut">
        <Link href="/deposits">Deposit register</Link> — every tenant’s deposit agreed, received and held.
      </p>
    </>
  );
}

// ── Collect a payment or deposit ─────────────────────────────────────────
export function CollectPayment() {
  const { s, pg } = useMoneyPg();
  const params = new URLSearchParams(window.location.search);
  const [tenantId, setTenantId] = useState(params.get('tenant'));
  if (!pg) return null;
  return tenantId ? (
    <CollectFor
      key={tenantId}
      s={s}
      pg={pg}
      tenantId={tenantId}
      type={params.get('type')}
      onChange={() => setTenantId(null)}
    />
  ) : (
    <PickTenant pg={pg} onPick={setTenantId} />
  );
}

function PickTenant({ pg, onPick }) {
  const d = useLoad(`${tenantsPath(pg.id)}?tab=all`);
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase().replace(/\s+/g, '');
  const list = (d.data || [])
    .filter((t) => t.state !== 'cancelled' && (t.state !== 'left' || t.dues > 0))
    .filter(
      (t) =>
        !needle ||
        t.name.toLowerCase().replace(/\s+/g, '').includes(needle) ||
        t.mobile.includes(needle) ||
        (t.bed_label || '').toLowerCase().includes(needle),
    )
    .sort((a, b) => b.dues - a.dues || a.name.localeCompare(b.name));
  return (
    <>
      <BackLink href="/payments" />
      <h1 class="page-title" tabIndex={-1}>
        Collect payment
      </h1>
      <p class="lead">Who is paying?</p>
      <div class="search">
        <TextField
          label="Find tenant"
          type="search"
          value={q}
          onInput={(e) => setQ(e.currentTarget.value)}
          placeholder="Name, mobile or room"
          autoComplete="off"
        />
      </div>
      {d.loading && !d.data ? (
        <Loading />
      ) : d.error ? (
        <LoadError error={d.error} onRetry={d.reload} />
      ) : list.length === 0 ? (
        <p class="empty">
          {q ? 'Nobody matches this search.' : 'No tenants yet.'}{' '}
          <Link href="/tenants/new">Add a tenant</Link>
        </p>
      ) : (
        <ul class="menu-list">
          {list.slice(0, 200).map((t) => (
            <li key={t.id}>
              <button type="button" class="menu-btn" onClick={() => onPick(t.id)}>
                <span class="room-no">{t.bed_label || '—'}</span>
                <span class="two-line">
                  <b>{t.name}</b>
                  <small class={t.dues > 0 ? 'due-text' : 'mut'}>{duesText(t.dues)}</small>
                </span>
                <Icon name="chevron" size={18} class="chev" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function CollectFor({ s, pg, tenantId, type, onChange }) {
  const t = useLoad(`${tenantsPath(pg.id)}/${tenantId}`, { fresh: true });
  const acc = useLoad(`${tenantsPath(pg.id)}/${tenantId}/account`, { fresh: true });
  if ((t.loading && !t.data) || (acc.loading && !acc.data)) return <Loading />;
  if (t.status === 404) return <NotFoundInline what="Tenant" back="/payments" />;
  if (t.error || acc.error)
    return (
      <LoadError
        error={t.error || acc.error}
        onRetry={() => {
          t.reload();
          acc.reload();
        }}
      />
    );
  return <CollectForm s={s} pg={pg} t={t.data} a={acc.data} startType={type} onChange={onChange} />;
}

function CollectForm({ s, pg, t, a, startType, onChange }) {
  const deposit = startType === 'deposit';
  const suggested = deposit ? a.deposit_due : Math.max(a.dues, 0);
  const f = useForm({
    type: deposit ? 'deposit' : 'payment',
    amount: suggested ? rupeesInput(suggested) : '',
    mode: 'cash',
    reference: '',
    date: todayIndia(),
    note: '',
  });
  const key = useRef(newKey()); // same key for every retry of this one payment
  const min = earliest(s);
  const v = f.values;
  const setType = (x) => {
    f.setValues((o) => ({
      ...o,
      type: x,
      amount: rupeesInput((x === 'deposit' ? a.deposit_due : Math.max(a.dues, 0)) || null),
    }));
    f.clearErrors('amount', 'type');
  };
  const save = (vals) => {
    const amount = parseRupees(vals.amount);
    const errors = {};
    if (amount === null || amount === 0) errors.amount = 'Enter the amount';
    else if (Number.isNaN(amount)) errors.amount = 'Enter an amount like 8000 or 8000.50';
    if (NEEDS_REFERENCE.has(vals.mode) && !vals.reference.trim())
      errors.reference =
        vals.mode === 'cheque' ? 'Enter the cheque number' : 'Enter the UTR / transaction number';
    if (Object.keys(errors).length) return invalid(errors);
    return api('POST', `${tenantsPath(pg.id)}/${t.id}/entries`, {
      type: vals.type,
      amount,
      mode: vals.mode,
      reference: vals.reference,
      date: vals.date,
      note: vals.note,
      idempotency_key: key.current,
    });
  };
  return (
    <>
      <BackLink href="/payments" />
      <h1 class="page-title" tabIndex={-1}>
        {v.type === 'deposit' ? 'Collect deposit' : 'Collect payment'}
      </h1>
      <div class="payer">
        <p>
          <b>{t.name}</b> {t.bed ? `· Bed ${t.bed.label}` : ''}{' '}
          <button type="button" class="link-btn" onClick={onChange}>
            Change
          </button>
        </p>
        <p class={a.dues > 0 ? 'due-text' : 'mut'}>{duesText(a.dues)}</p>
        {a.deposit_agreed > 0 && (
          <p class="mut small">
            Deposit: {formatRupees(a.deposit_held)} held of {formatRupees(a.deposit_agreed)} agreed
            {a.deposit_due > 0 ? ` · ${formatRupees(a.deposit_due)} still to collect` : ''}
          </p>
        )}
      </div>
      <form
        ref={f.formRef}
        class="form"
        noValidate
        onSubmit={f.submit(save, (data) => {
          toast(data.repeat ? 'Already saved — here is the receipt' : `Saved. Receipt ${data.receipt_no}`);
          navigate(`/receipts/${data.id}`, { replace: true });
        })}
      >
        <FormError error={f.formError} />
        <Segmented
          legend="For"
          name="type"
          value={v.type}
          onChange={setType}
          error={f.errors.type}
          options={[
            ['payment', 'Rent & dues'],
            ['deposit', 'Deposit'],
          ]}
        />
        <RupeeField
          label="Amount"
          value={v.amount}
          onInput={f.set('amount')}
          error={f.errors.amount}
          hint={
            v.type === 'deposit'
              ? a.deposit_due > 0
                ? `${formatRupees(a.deposit_due)} of the deposit is still to collect`
                : 'The agreed deposit is fully received'
              : null
          }
        />
        <Segmented
          legend="Paid by"
          name="mode"
          value={v.mode}
          onChange={(m) => {
            f.setValues((o) => ({ ...o, mode: m }));
            f.clearErrors('mode', 'reference');
          }}
          error={f.errors.mode}
          options={MODES}
        />
        {v.mode !== 'cash' && (
          <TextField
            label={referenceLabel(v.mode)}
            optional={!NEEDS_REFERENCE.has(v.mode)}
            value={v.reference}
            onInput={f.set('reference')}
            error={f.errors.reference}
            autoCapitalize="characters"
            autoComplete="off"
            spellcheck={false}
            maxLength={60}
            hint={
              v.mode === 'upi'
                ? 'The 12-digit UTR from the UPI app. The same number can’t be entered twice.'
                : null
            }
          />
        )}
        <TextField
          label="Date received"
          type="date"
          value={v.date}
          min={min}
          max={todayIndia()}
          onInput={f.set('date')}
          error={f.errors.date}
          hint={s.profile.user.role === 'caretaker' ? 'Today or yesterday' : null}
        />
        <TextField
          label="Note"
          optional
          value={v.note}
          onInput={f.set('note')}
          error={f.errors.note}
          maxLength={300}
          placeholder={v.type === 'deposit' ? 'First half of the deposit' : 'December rent'}
        />
        <Submit busy={f.busy}>
          Save {parseRupees(v.amount) > 0 ? formatRupees(parseRupees(v.amount)) : ''} and make receipt
        </Submit>
      </form>
    </>
  );
}

// ── Receipt ──────────────────────────────────────────────────────────────
export function ReceiptCard({ r }) {
  const pg = r.pg;
  return (
    <article
      translate="no"
      class={`receipt${r.reversed ? ' is-reversed' : ''}`}
      aria-label={`Receipt ${r.receipt_no}`}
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
        <span>Receipt</span>
        <b>{r.receipt_no}</b>
      </p>
      {r.reversed && (
        <p class="stamp" role="note">
          Reversed on {formatDate(r.reversed.date)}
          {r.reversed.reason ? ` — ${r.reversed.reason}` : ''}. This receipt is no longer valid.
        </p>
      )}
      <dl class="receipt-rows">
        <div>
          <dt>Date</dt>
          <dd>{formatDate(r.date)}</dd>
        </div>
        <div>
          <dt>Received from</dt>
          <dd>
            {r.tenant.name}
            {r.bed ? `, bed ${r.bed}` : ''}
          </dd>
        </div>
        <div>
          <dt>Towards</dt>
          <dd>{r.for}</dd>
        </div>
        <div>
          <dt>Paid by</dt>
          <dd>
            {r.mode_label}
            {r.reference ? ` · ${r.reference}` : ''}
          </dd>
        </div>
        {r.note && (
          <div>
            <dt>Note</dt>
            <dd>{r.note}</dd>
          </div>
        )}
      </dl>
      <p class="receipt-amount">{formatRupees(r.amount)}</p>
      <p class="receipt-words">{r.amount_words}</p>
      <p class="receipt-foot">Received by {r.received_by}. Computer-made receipt; no signature needed.</p>
    </article>
  );
}

export function ReceiptPage({ id }) {
  const { pg } = useMoneyPg();
  const d = useLoad(pg ? `${moneyPath(pg.id)}/entries/${id}/receipt` : null);
  if (!pg) return null;
  if (d.loading && !d.data) return <Loading />;
  if (d.status === 404) return <NotFoundInline what="Receipt" back="/payments" />;
  if (d.error) return <LoadError error={d.error} onRetry={d.reload} />;
  return <ReceiptView key={d.data.id} pg={pg} r={d.data} reload={d.reload} />;
}

function ReceiptView({ pg, r, reload }) {
  const { canAdjust, canReverse } = useMoneyPg();
  const [busy, setBusy] = useState(false);
  const [reversing, setReversing] = useState(false);
  const base = `${moneyPath(pg.id)}/entries/${r.id}`;
  const linkUrl = (token) => `${window.location.origin}/r/${token}`;
  const share = async () => {
    // Open the WhatsApp window at once (phones block pop-ups opened after a wait), then fill it in.
    // ("noopener" here would hide the new tab from us; cut its link back to this page instead.)
    const win = window.open('', '_blank');
    if (win) win.opener = null;
    setBusy(true);
    const res = await api('POST', `${base}/link`);
    setBusy(false);
    const text = receiptMessage(r, res.ok ? linkUrl(res.data.token) : null);
    if (!res.ok) toast('Couldn’t make the link — sending the receipt as text', { tone: 'bad' });
    const url = whatsappUrl(r.tenant.mobile, text);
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
        <BackLink href={`/tenants/${r.tenant.id}`} label={`Back to ${r.tenant.name}`} />
        <h1 class="page-title" tabIndex={-1}>
          Receipt {r.receipt_no}
        </h1>
      </div>
      <ReceiptCard r={r} />
      <div class="row actions no-print">
        {!r.reversed && (
          <button type="button" class="btn" onClick={share} disabled={busy}>
            Share on WhatsApp
          </button>
        )}
        <button type="button" class="btn btn-outline" onClick={() => window.print()}>
          Print / Save as PDF
        </button>
      </div>
      {r.link?.active && (
        <div class="no-print link-box">
          <p class="mut small">
            Shared link: <a href={`/r/${r.link.token}`}>{linkUrl(r.link.token)}</a>
          </p>
          {canAdjust && (
            <button type="button" class="link-btn" onClick={linkOff} disabled={busy}>
              Switch off this link
            </button>
          )}
        </div>
      )}
      {canReverse && !r.reversed && (
        <div class="no-print">
          {reversing ? (
            <ReverseForm
              pg={pg}
              entryId={r.id}
              what={`receipt ${r.receipt_no}`}
              onDone={() => {
                setReversing(false);
                reload();
              }}
              onCancel={() => setReversing(false)}
            />
          ) : (
            <button type="button" class="btn btn-danger-outline" onClick={() => setReversing(true)}>
              Reverse this payment
            </button>
          )}
        </div>
      )}
    </>
  );
}

export function ReverseForm({ pg, entryId, what, onDone, onCancel }) {
  const f = useForm({ reason: '' });
  return (
    <form
      ref={f.formRef}
      class="form confirm"
      noValidate
      onSubmit={f.submit(
        (v) => api('POST', `${moneyPath(pg.id)}/entries/${entryId}/reverse`, v),
        () => {
          toast('Reversed. Both entries stay on the statement.');
          onDone();
        },
      )}
    >
      <p>
        <b>Reverse {what}?</b> A reversal entry cancels it out. Nothing is deleted.
      </p>
      <FormError error={f.formError} />
      <TextField
        label="Reason"
        value={f.values.reason}
        onInput={f.set('reason')}
        error={f.errors.reason}
        maxLength={300}
        placeholder="Cheque bounced / entered for the wrong tenant"
      />
      <div class="row">
        <Submit busy={f.busy}>Yes, reverse</Submit>
        <button type="button" class="btn btn-ghost" onClick={onCancel}>
          Keep it
        </button>
      </div>
    </form>
  );
}

/** The receipt behind a WhatsApp link: no sign-in, no app menus. */
export function PublicReceipt({ token }) {
  const d = useLoad(`/r/${encodeURIComponent(token)}`);
  useEffect(() => {
    document.title = !d.data
      ? 'Receipt'
      : d.data.type === 'invoice'
        ? `Bill ${d.data.invoice_no}`
        : d.data.type === 'settlement'
          ? 'Move-out settlement'
          : `Receipt ${d.data.receipt_no}`;
  }, [d.data]);
  return (
    <main id="main" class="public-receipt">
      {d.loading && !d.data ? (
        <Loading />
      ) : d.error ? (
        <div class="empty-big">
          <h1 class="page-title">Link not available</h1>
          <p>{d.status === 404 ? d.error : 'Couldn’t load it. Check your internet and try again.'}</p>
          {d.status !== 404 && (
            <button type="button" class="btn" onClick={d.reload}>
              Try again
            </button>
          )}
        </div>
      ) : (
        <>
          <h1 class="sr-only">
            {d.data.type === 'invoice'
              ? `Bill ${d.data.invoice_no}`
              : d.data.type === 'settlement'
                ? 'Move-out settlement'
                : `Receipt ${d.data.receipt_no}`}
          </h1>
          {d.data.type === 'invoice' ? (
            <InvoiceCard inv={d.data} />
          ) : d.data.type === 'settlement' ? (
            <SettlementCard st={d.data} />
          ) : (
            <ReceiptCard r={d.data} />
          )}
          <p class="no-print center">
            <button type="button" class="btn btn-outline" onClick={() => window.print()}>
              Print / Save as PDF
            </button>
          </p>
          <p class="mut small center no-print">Made with Apka PG</p>
        </>
      )}
    </main>
  );
}

// ── Deposit register ─────────────────────────────────────────────────────
export function DepositRegister() {
  const { pg } = useMoneyPg();
  const d = useLoad(pg ? `${moneyPath(pg.id)}/deposits` : null);
  const [dueOnly, setDueOnly] = useState(false);
  if (!pg) return null;
  const list = (d.data?.tenants || []).filter((t) => !dueOnly || t.due > 0);
  return (
    <>
      <BackLink href="/payments" label="Payments" />
      <h1 class="page-title" tabIndex={-1}>
        Deposit register
      </h1>
      <p class="lead" translate="no">
        {pg.name}
      </p>
      {d.loading && !d.data ? (
        <Loading />
      ) : d.error ? (
        <LoadError error={d.error} onRetry={d.reload} />
      ) : (
        <>
          <dl class="kpis">
            <div class="kpi">
              <dt>Held now</dt>
              <dd>{formatRupees(d.data.totals.held)}</dd>
            </div>
            <div class="kpi">
              <dt>Agreed</dt>
              <dd>{formatRupees(d.data.totals.agreed)}</dd>
            </div>
            <div class="kpi">
              <dt>Received</dt>
              <dd>{formatRupees(d.data.totals.received)}</dd>
            </div>
            <div class="kpi">
              <dt>Still to collect</dt>
              <dd>{formatRupees(d.data.totals.due)}</dd>
            </div>
          </dl>
          <label class="check">
            <input type="checkbox" checked={dueOnly} onChange={(e) => setDueOnly(e.currentTarget.checked)} />
            <span>Only deposits still to collect</span>
          </label>
          {list.length === 0 ? (
            <p class="empty">{dueOnly ? 'Every agreed deposit is collected.' : 'No deposits agreed yet.'}</p>
          ) : (
            <div class="table-wrap">
              <table class="tbl">
                <thead>
                  <tr>
                    <th scope="col">Tenant</th>
                    <th scope="col" class="num">
                      Agreed
                    </th>
                    <th scope="col" class="num">
                      Received
                    </th>
                    <th scope="col" class="num">
                      Held
                    </th>
                    <th scope="col" class="num">
                      To collect
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((t) => (
                    <tr key={t.id}>
                      <td>
                        <Link href={`/tenants/${t.id}`}>{t.name}</Link>
                        <small class="mut">
                          {' '}
                          {t.bed_label || ''}{' '}
                          {t.state !== 'staying' ? `· ${STATE[t.state]?.[0] || t.state}` : ''}
                        </small>
                      </td>
                      <td class="num">{formatRupees(t.agreed)}</td>
                      <td class="num">{formatRupees(t.received)}</td>
                      <td class="num">{formatRupees(t.held)}</td>
                      <td class="num">
                        {t.due > 0 ? (
                          <Link href={`/payments/new?tenant=${t.id}&type=deposit`}>
                            {formatRupees(t.due)}
                          </Link>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </>
  );
}

// ── Account on the tenant's page ─────────────────────────────────────────
const ADJUST = {
  charge: ['Add a charge', 'What is it for?', 'Broken chair, extra key'],
  credit: ['Give a credit', 'Why?', 'Goodwill, wrong charge'],
  opening_dues: ['Opening dues', 'Note', 'Unpaid before Apka PG'],
  opening_deposit: ['Deposit already held', 'Note', 'Collected before Apka PG'],
  refund: ['Refund advance', 'Note', 'Advance returned'],
};

export function TenantAccount({ pg, t }) {
  const { s, canAdjust, canReverse } = useMoneyPg();
  const d = useLoad(`${tenantsPath(pg.id)}/${t.id}/account`, { fresh: true });
  const [form, setForm] = useState(null);
  const [reverse, setReverse] = useState(null);
  const [all, setAll] = useState(false);
  if (d.loading && !d.data) return <Loading />;
  if (d.error) return <LoadError error={d.error} onRetry={d.reload} />;
  const a = d.data;
  const open = t.status !== 'cancelled';
  const shown = all ? a.entries : a.entries.slice(0, 20);
  return (
    <section aria-labelledby="acct">
      <h2 id="acct">Account</h2>
      <dl class="kpis">
        <div class={`kpi${a.dues > 0 ? ' kpi-due' : ''}`}>
          <dt>{a.dues < 0 ? 'Paid in advance' : 'Dues'}</dt>
          <dd>{formatRupees(Math.abs(a.dues))}</dd>
        </div>
        <div class="kpi">
          <dt>Deposit held</dt>
          <dd>{formatRupees(a.deposit_held)}</dd>
        </div>
        {a.overdue > 0 && (
          <div class="kpi kpi-due">
            <dt>Overdue</dt>
            <dd>{formatRupees(a.overdue)}</dd>
          </div>
        )}
        {a.deposit_due > 0 && (
          <div class="kpi">
            <dt>Deposit to collect</dt>
            <dd>{formatRupees(a.deposit_due)}</dd>
          </div>
        )}
      </dl>
      {open && (
        <div class="row actions">
          <Link href={`/payments/new?tenant=${t.id}`} class="btn btn-small">
            Collect payment
          </Link>
          {a.deposit_due > 0 && (
            <Link href={`/payments/new?tenant=${t.id}&type=deposit`} class="btn btn-small btn-outline">
              Collect deposit
            </Link>
          )}
          {canAdjust && (
            <SelectField
              label="More actions"
              value=""
              onChange={(v) => {
                setForm(v || null);
                setReverse(null);
              }}
            >
              <option value="">Choose…</option>
              <option value="charge">Add a charge</option>
              <option value="credit">Give a credit</option>
              {a.dues < 0 && <option value="refund">Refund advance</option>}
              <option value="opening_dues">Opening dues (from before)</option>
              {a.deposit_due > 0 && (
                <option value="opening_deposit">Deposit already held (from before)</option>
              )}
            </SelectField>
          )}
        </div>
      )}
      {form && (
        <AdjustForm
          key={form}
          s={s}
          pg={pg}
          t={t}
          a={a}
          type={form}
          onDone={() => {
            setForm(null);
            d.reload();
          }}
          onCancel={() => setForm(null)}
        />
      )}
      {reverse && (
        <ReverseForm
          pg={pg}
          entryId={reverse.id}
          what={`“${reverse.label}” of ${formatRupees(Math.abs(reverse.amount))}`}
          onDone={() => {
            setReverse(null);
            d.reload();
          }}
          onCancel={() => setReverse(null)}
        />
      )}
      <TenantBills bills={a.bills} />
      <h3>Statement</h3>
      {a.entries.length === 0 ? (
        <p class="mut">No money entries yet.</p>
      ) : (
        <>
          <ul class="statement">
            {shown.map((e) => (
              <li key={e.id} class={e.reversed ? 'is-reversed' : ''}>
                <div class="st-main">
                  <b>
                    {e.label}
                    {e.bucket === 'deposit' && e.kind === 'reversal' ? ' (deposit)' : ''}
                  </b>
                  <small class="mut">
                    {formatDate(e.date)}
                    {e.mode_label ? ` · ${e.mode_label}` : ''}
                    {e.reference ? ` ${e.reference}` : ''}
                    {e.note ? ` · ${e.note}` : ''}
                  </small>
                  {e.reversed && <small class="due-text">Reversed: {e.reversed.reason}</small>}
                  <span class="st-links">
                    {e.receipt_no && <Link href={`/receipts/${e.id}`}>{e.receipt_no}</Link>}
                    {e.invoice_id && e.kind === 'invoice' && (
                      <Link href={`/invoices/${e.invoice_id}`}>View bill</Link>
                    )}
                    {canReverse && !e.reversed && e.kind !== 'reversal' && (
                      <button
                        type="button"
                        class="link-btn"
                        onClick={() => {
                          setReverse(e);
                          setForm(null);
                        }}
                      >
                        Reverse
                      </button>
                    )}
                  </span>
                </div>
                <div class="st-amt">
                  <span class={e.amount < 0 ? 'credit' : ''}>
                    {e.amount < 0 ? '−' : '+'}
                    {formatRupees(Math.abs(e.amount))}
                  </span>
                  <small class="mut">
                    {e.bucket === 'deposit' ? 'Deposit ' : 'Balance '}
                    {formatRupees(e.balance)}
                  </small>
                </div>
              </li>
            ))}
          </ul>
          {a.entries.length > 20 && !all && (
            <button type="button" class="link-btn" onClick={() => setAll(true)}>
              Show all {a.entries.length} entries
            </button>
          )}
        </>
      )}
    </section>
  );
}

function AdjustForm({ s, pg, t, a, type, onDone, onCancel }) {
  const [title, noteLabel, placeholder] = ADJUST[type];
  const opening = type.startsWith('opening');
  const f = useForm({
    amount:
      type === 'refund' ? rupeesInput(-a.dues) : type === 'opening_deposit' ? rupeesInput(a.deposit_due) : '',
    date: todayIndia(),
    note: '',
    mode: 'cash',
    reference: '',
  });
  const key = useRef(newKey());
  const v = f.values;
  const save = (vals) => {
    const amount = parseRupees(vals.amount);
    const errors = {};
    if (!amount) errors.amount = 'Enter the amount';
    else if (Number.isNaN(amount)) errors.amount = 'Enter an amount like 8000 or 8000.50';
    if ((type === 'charge' || type === 'credit') && !vals.note.trim()) errors.note = 'Say what this is for';
    if (Object.keys(errors).length) return invalid(errors);
    return api('POST', `${tenantsPath(pg.id)}/${t.id}/entries`, {
      type,
      amount,
      date: vals.date,
      note: vals.note,
      ...(type === 'refund' ? { mode: vals.mode, reference: vals.reference } : {}),
      idempotency_key: key.current,
    });
  };
  return (
    <form
      ref={f.formRef}
      class="form confirm"
      noValidate
      onSubmit={f.submit(save, () => {
        toast(`${title}: saved`);
        onDone();
      })}
    >
      <h3>{title}</h3>
      {opening && (
        <p class="mut small">
          For money from before you started using Apka PG. It goes on the statement as an opening entry.
        </p>
      )}
      <FormError error={f.formError} />
      <RupeeField label="Amount" value={v.amount} onInput={f.set('amount')} error={f.errors.amount} />
      {type === 'refund' && (
        <>
          <Segmented
            legend="Paid back by"
            name="refund-mode"
            value={v.mode}
            onChange={(m) => f.setValues((o) => ({ ...o, mode: m }))}
            error={f.errors.mode}
            options={MODES}
          />
          {v.mode !== 'cash' && (
            <TextField
              label={referenceLabel(v.mode)}
              optional={!NEEDS_REFERENCE.has(v.mode)}
              value={v.reference}
              onInput={f.set('reference')}
              error={f.errors.reference}
              maxLength={60}
            />
          )}
        </>
      )}
      <TextField
        label={opening ? 'As on date' : 'Date'}
        type="date"
        value={v.date}
        min={opening ? '2000-01-01' : earliest(s)}
        max={todayIndia()}
        onInput={f.set('date')}
        error={f.errors.date}
      />
      <TextField
        label={noteLabel}
        optional={type !== 'charge' && type !== 'credit'}
        value={v.note}
        onInput={f.set('note')}
        error={f.errors.note}
        maxLength={300}
        placeholder={placeholder}
      />
      <div class="row">
        <Submit busy={f.busy}>Save</Submit>
        <button type="button" class="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Deposit choices when cancelling a booking that has a deposit held. */
export function DepositOnCancel({ held, f }) {
  const refund = parseRupees(f.values.deposit_refund);
  const keep = Number.isFinite(refund) && refund !== null ? held - refund : null;
  return (
    <fieldset class="field">
      <legend>Deposit held: {formatRupees(held)}</legend>
      <RupeeField
        label="Refund to tenant"
        value={f.values.deposit_refund}
        onInput={f.set('deposit_refund')}
        error={f.errors.deposit_refund}
        hint={
          keep !== null && keep >= 0
            ? keep > 0
              ? `${formatRupees(keep)} is kept as a cancellation charge`
              : 'The full deposit goes back'
            : 'Enter 0 to keep it all as a cancellation charge'
        }
      />
      {refund > 0 && (
        <>
          <Segmented
            legend="Refunded by"
            name="refund_mode"
            value={f.values.refund_mode}
            onChange={(m) => f.setValues((o) => ({ ...o, refund_mode: m }))}
            error={f.errors.refund_mode}
            options={MODES}
          />
          {f.values.refund_mode !== 'cash' && (
            <TextField
              label={referenceLabel(f.values.refund_mode)}
              optional={!NEEDS_REFERENCE.has(f.values.refund_mode)}
              value={f.values.refund_reference}
              onInput={f.set('refund_reference')}
              error={f.errors.refund_reference}
              maxLength={60}
            />
          )}
        </>
      )}
    </fieldset>
  );
}
