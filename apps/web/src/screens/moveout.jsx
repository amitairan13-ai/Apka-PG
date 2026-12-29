// Notice, move-out settlement and agreements: the Move-out page, the notice / renew forms on a
// tenant's page, the settlement screen with its live preview, and the settlement statement.
import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../api.js';
import { FormError, RupeeField, Segmented, Submit, TextField, useForm } from '../forms.jsx';
import { Icon } from '../icons.jsx';
import { formatRupees, parseRupees } from '../money.js';
import { MODES, NEEDS_REFERENCE, referenceLabel, whatsappUrl } from '../payments.js';
import { Link, navigate } from '../router.jsx';
import { can, currentProperty, useSession } from '../session.js';
import { addDays, formatDate, tenantsPath, todayIndia } from '../tenants.js';
import { toast } from '../toast.jsx';
import { useLoad } from '../useLoad.js';
import { BackLink, LoadError, Loading, NotFoundInline } from './settings.jsx';

const pgPath = (pid) => `/properties/${pid}`;
const bad = (fields) => Promise.resolve({ ok: false, status: 400, error: null, fields, data: null });
const ISO = /^\d{4}-\d{2}-\d{2}$/;

function useMoveOutPg() {
  const s = useSession();
  return {
    s,
    pg: currentProperty(s),
    canSettle: can(s, 'tenant.settle'),
    canUndo: can(s, 'tenant.unsettle'),
    canAgreement: can(s, 'tenant.agreement'),
    canAdjust: can(s, 'money.adjust'),
  };
}

/** Short-notice and lock-in warnings, in words. */
function Warnings({ w }) {
  if (!w) return null;
  const items = [];
  if (w.short > 0)
    items.push(
      `Notice is ${w.notice_days} days; this gives ${w.served}, so ${w.short} days short: ${formatRupees(w.charge)} short-notice charge (can be waived at move-out).`,
    );
  if (w.lock_in_broken)
    items.push(`Lock-in until ${formatDate(w.lock_in_until)}: leaving before then breaks the lock-in.`);
  if (!items.length) return <p class="ok-text">Full notice given. No short-notice charge.</p>;
  return (
    <div role="status">
      <ul class="warn-list">
        {items.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
    </div>
  );
}

// ── On the tenant's page ─────────────────────────────────────────────────
export function NoticeActions({ pg, t, reload }) {
  const { canSettle, canAgreement } = useMoveOutPg();
  const [form, setForm] = useState(null);
  if (t.status === 'left')
    return (
      t.settlement_id && (
        <p>
          Moved out on {formatDate(t.move_out)}.{' '}
          <Link href={`/settlements/${t.settlement_id}`}>Settlement statement</Link>
        </p>
      )
    );
  if (t.status !== 'active' || t.state === 'booked') return null;
  const done = () => {
    setForm(null);
    reload();
  };
  return (
    <section aria-labelledby="notice-h">
      <h2 id="notice-h">Notice &amp; move-out</h2>
      {t.notice_date ? (
        <p>
          Gave notice on <b>{formatDate(t.notice_date)}</b>, moving out on <b>{formatDate(t.expected_out)}</b>
          .
        </p>
      ) : (
        <p class="mut">
          {t.notice_days} days’ notice
          {t.lock_in_until ? ` · lock-in until ${formatDate(t.lock_in_until)}` : ''}
          {t.agreement_type === 'yearly' ? ` · agreement ends ${formatDate(t.agreement_end)}` : ''}
        </p>
      )}
      {!form && (
        <div class="row actions">
          {canSettle && (
            <Link href={`/tenants/${t.id}/move-out`} class="btn btn-small">
              Move out &amp; settle
            </Link>
          )}
          <button type="button" class="btn btn-small btn-outline" onClick={() => setForm('notice')}>
            {t.notice_date ? 'Change notice' : 'Give notice'}
          </button>
          {t.notice_date && (
            <button type="button" class="btn btn-small btn-outline" onClick={() => setForm('withdraw')}>
              Withdraw notice
            </button>
          )}
          {canAgreement && (
            <button type="button" class="btn btn-small btn-outline" onClick={() => setForm('agreement')}>
              {t.agreement_type === 'yearly' ? 'Renew agreement' : 'Change agreement'}
            </button>
          )}
        </div>
      )}
      {form === 'notice' && <GiveNotice pg={pg} t={t} onDone={done} onCancel={() => setForm(null)} />}
      {form === 'withdraw' && <WithdrawNotice pg={pg} t={t} onDone={done} onCancel={() => setForm(null)} />}
      {form === 'agreement' && <RenewAgreement pg={pg} t={t} onDone={done} onCancel={() => setForm(null)} />}
    </section>
  );
}

function GiveNotice({ pg, t, onDone, onCancel }) {
  const today = todayIndia();
  const f = useForm({
    notice_date: t.notice_date || today,
    last_day: t.expected_out || addDays(today, t.notice_days || 30),
  });
  const [warn, setWarn] = useState(null);
  const path = `${tenantsPath(pg.id)}/${t.id}/notice`;
  const { notice_date: nd, last_day: ld } = f.values;
  useEffect(() => {
    if (!ISO.test(nd) || !ISO.test(ld) || ld < nd) return setWarn(null);
    let live = true;
    const timer = setTimeout(async () => {
      const r = await api('POST', path, { version: t.version, notice_date: nd, last_day: ld, dry_run: true });
      if (live) setWarn(r.ok ? r.data.warnings : null);
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [nd, ld, path, t.version]);
  return (
    <form
      ref={f.formRef}
      class="form confirm"
      noValidate
      aria-label="Give notice"
      onSubmit={f.submit(
        (v) => api('POST', path, { version: t.version, notice_date: v.notice_date, last_day: v.last_day }),
        () => {
          toast('Notice saved. The bed shows “On notice”.');
          onDone();
        },
      )}
    >
      <FormError error={f.formError} />
      <div class="grid2">
        <TextField
          label="Notice given on"
          type="date"
          value={nd}
          max={today}
          onInput={f.set('notice_date')}
          error={f.errors.notice_date}
        />
        <TextField
          label="Moving out on"
          type="date"
          value={ld}
          min={nd}
          onInput={f.set('last_day')}
          error={f.errors.last_day}
          hint="The day they leave"
        />
      </div>
      <Warnings w={warn} />
      <div class="row">
        <Submit busy={f.busy}>Save notice</Submit>
        <button type="button" class="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function WithdrawNotice({ pg, t, onDone, onCancel }) {
  const f = useForm({ reason: '' });
  return (
    <form
      ref={f.formRef}
      class="form confirm"
      noValidate
      aria-label="Withdraw notice"
      onSubmit={f.submit(
        (v) =>
          api('POST', `${tenantsPath(pg.id)}/${t.id}/notice/withdraw`, {
            version: t.version,
            reason: v.reason,
          }),
        () => {
          toast('Notice withdrawn');
          onDone();
        },
      )}
    >
      <FormError error={f.formError} />
      <TextField
        label="Why is the notice withdrawn?"
        value={f.values.reason}
        onInput={f.set('reason')}
        error={f.errors.reason}
        maxLength={300}
        placeholder="Decided to stay"
      />
      <div class="row">
        <Submit busy={f.busy}>Withdraw notice</Submit>
        <button type="button" class="btn btn-ghost" onClick={onCancel}>
          Keep it
        </button>
      </div>
    </form>
  );
}

function RenewAgreement({ pg, t, onDone, onCancel }) {
  const nextStart = t.agreement_end ? addDays(t.agreement_end, 1) : todayIndia();
  const f = useForm({
    type: 'yearly',
    start: nextStart,
    months: String(pg.default_agreement_months || 11),
    signed: false,
  });
  const send = (v) => {
    if (v.type === 'monthly')
      return api('POST', `${tenantsPath(pg.id)}/${t.id}/agreement`, { version: t.version, type: 'monthly' });
    if (!/^\d{1,2}$/.test(String(v.months).trim())) return bad({ months: 'Enter the number of months' });
    return api('POST', `${tenantsPath(pg.id)}/${t.id}/agreement`, {
      version: t.version,
      type: 'yearly',
      start: v.start,
      months: Number(v.months),
      signed: Boolean(v.signed),
    });
  };
  return (
    <form
      ref={f.formRef}
      class="form confirm"
      noValidate
      aria-label="Agreement"
      onSubmit={f.submit(send, () => {
        toast('Agreement saved');
        onDone();
      })}
    >
      <FormError error={f.formError} />
      <Segmented
        legend="New agreement"
        name="agreement_type"
        value={f.values.type}
        options={[
          ['yearly', 'Fixed term'],
          ['monthly', 'Month to month'],
        ]}
        onChange={(x) => f.setValues((o) => ({ ...o, type: x }))}
        error={f.errors.type}
      />
      {f.values.type === 'yearly' && (
        <>
          <div class="grid2">
            <TextField
              label="Starts on"
              type="date"
              value={f.values.start}
              onInput={f.set('start')}
              error={f.errors.start}
            />
            <TextField
              label="Months"
              inputMode="numeric"
              value={f.values.months}
              onInput={f.set('months')}
              error={f.errors.months}
              maxLength={2}
            />
          </div>
          <label class="check">
            <input type="checkbox" checked={f.values.signed} onChange={f.set('signed')} />
            <span>Signed by the tenant</span>
          </label>
        </>
      )}
      <p class="mut small">A new rent goes in with “Change rent”, from a month not yet billed.</p>
      <div class="row">
        <Submit busy={f.busy}>Save agreement</Submit>
        <button type="button" class="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// ── Move out & settle (live preview) ─────────────────────────────────────
export function SettlePage({ id }) {
  const { pg, canSettle } = useMoveOutPg();
  const d = useLoad(pg ? `${tenantsPath(pg.id)}/${id}` : null, { fresh: true });
  if (!pg) return null;
  if (d.loading && !d.data) return <Loading />;
  if (d.status === 404) return <NotFoundInline what="Tenant" back="/tenants" />;
  if (d.error) return <LoadError error={d.error} onRetry={d.reload} />;
  const t = d.data;
  if (!canSettle) return <NotFoundInline what="This screen" back={`/tenants/${t.id}`} />;
  if (t.status !== 'active')
    return (
      <p class="empty">
        {t.name} is not a current tenant.{' '}
        {t.settlement_id && (
          <Link href={`/settlements/${t.settlement_id}`}>See the settlement statement</Link>
        )}
      </p>
    );
  return <SettleForm key={t.version} pg={pg} t={t} />;
}

const CHECKS = [
  ['inspected', 'Room inspected'],
  ['keys', 'Keys returned'],
  ['belongings', 'Belongings removed'],
];

function SettleForm({ pg, t }) {
  const today = todayIndia();
  const f = useForm({
    move_out: t.expected_out && t.expected_out <= today ? t.expected_out : today,
    waive: false,
    waive_reason: '',
    readings: {},
    charges: [],
    inspected: false,
    keys: false,
    belongings: false,
    refund_mode: 'cash',
    refund_reference: '',
  });
  const v = f.values;
  const [w, setW] = useState(null);
  const [werr, setWerr] = useState(null);
  const ticket = useRef(0);
  const path = `${tenantsPath(pg.id)}/${t.id}/settlement`;

  const meterBody = () =>
    Object.entries(v.readings)
      .map(([room_id, r]) => {
        const o = { room_id };
        if (/^\d{1,8}$/.test(String(r.opening ?? '').trim())) o.opening = Number(r.opening);
        if (/^\d{1,8}$/.test(String(r.reading ?? '').trim())) o.reading = Number(r.reading);
        return o;
      })
      .filter((o) => o.opening !== undefined || o.reading !== undefined);
  const chargesBody = () =>
    v.charges
      .map((c) => ({ label: c.label.trim(), amount: parseRupees(c.amount) }))
      .filter((c) => c.label && Number.isInteger(c.amount) && c.amount > 0);
  const body = () => ({
    version: t.version,
    move_out: v.move_out,
    waive_short_notice: v.waive,
    waive_reason: v.waive ? v.waive_reason.trim() || 'Waived' : undefined,
    meter: meterBody(),
    charges: chargesBody(),
  });
  const key = JSON.stringify([v.move_out, v.waive, v.readings, v.charges]);
  useEffect(() => {
    if (!ISO.test(v.move_out)) return;
    const my = ++ticket.current;
    const timer = setTimeout(async () => {
      const r = await api('POST', path, { ...body(), dry_run: true });
      if (my !== ticket.current) return;
      if (r.ok) {
        setW(r.data);
        setWerr(null);
      } else setWerr(r.fields?.move_out || r.error);
    }, 300);
    return () => clearTimeout(timer);
  }, [key]);

  const setReading = (roomId, k) => (e) => {
    const val = e.currentTarget.value;
    f.setValues((o) => ({
      ...o,
      readings: { ...o.readings, [roomId]: { ...o.readings[roomId], [k]: val } },
    }));
  };
  const setCharge = (i, k) => (e) => {
    const val = e.currentTarget.value;
    f.setValues((o) => ({ ...o, charges: o.charges.map((c, j) => (j === i ? { ...c, [k]: val } : c)) }));
  };
  const submit = (vals) => {
    const fields = {};
    if (vals.waive && !vals.waive_reason.trim()) fields.waive_reason = 'Say why it is waived';
    vals.charges.forEach((c, i) => {
      if (!c.label.trim() && !String(c.amount).trim()) return;
      const a = parseRupees(c.amount);
      if (!c.label.trim()) fields.charges = `Charge ${i + 1}: say what it is for`;
      else if (a === null || Number.isNaN(a) || a <= 0)
        fields.charges = `Charge ${i + 1}: enter an amount like 500`;
    });
    if (!vals.inspected || !vals.keys || !vals.belongings)
      fields.checklist = 'Tick all three before settling';
    if (Object.keys(fields).length) return bad(fields);
    return api('POST', path, {
      ...body(),
      waive_reason: vals.waive ? vals.waive_reason.trim() : undefined,
      checklist: { inspected: vals.inspected, keys: vals.keys, belongings: vals.belongings },
      ...(w?.refund > 0 ? { refund_mode: vals.refund_mode, refund_reference: vals.refund_reference } : {}),
    });
  };
  const shortItem = w?.items.find((x) => x.kind === 'short_notice');
  return (
    <>
      <BackLink href={`/tenants/${t.id}`} label={`Back to ${t.name}`} />
      <h1 class="page-title" tabIndex={-1}>
        Move out: {t.name}
      </h1>
      <p class="lead">
        {t.bed ? `Bed ${t.bed.label} · ` : ''}moved in {formatDate(t.move_in)}
      </p>
      <form
        ref={f.formRef}
        class="form"
        noValidate
        onSubmit={f.submit(submit, (st) => {
          toast('Settled. The bed is free.');
          navigate(`/settlements/${st.id}`);
        })}
      >
        <FormError error={f.formError} />
        <TextField
          label="Move-out date"
          type="date"
          value={v.move_out}
          max={today}
          min={addDays(today, -60)}
          onInput={f.set('move_out')}
          error={f.errors.move_out || werr}
          hint="The day they leave. Days from this day on are not charged."
        />
        {w?.notice?.lock_in_broken && (
          <p class="notice-bad" role="note">
            Lock-in until {formatDate(w.notice.lock_in_until)}: leaving before then breaks the lock-in.
          </p>
        )}
        {w?.needs?.length > 0 && (
          <fieldset class="field">
            <legend>Electricity: meter reading today</legend>
            {w.needs.map((n) => (
              <div key={n.room_id} class="grid2">
                {!n.opening_known && (
                  <TextField
                    label={`Room ${n.room_no}: reading on the 1st`}
                    inputMode="numeric"
                    value={v.readings[n.room_id]?.opening ?? ''}
                    onInput={setReading(n.room_id, 'opening')}
                    maxLength={8}
                  />
                )}
                <TextField
                  label={`Room ${n.room_no}: reading on the move-out day`}
                  inputMode="numeric"
                  value={n.fixed ? String(n.reading) : (v.readings[n.room_id]?.reading ?? '')}
                  onInput={setReading(n.room_id, 'reading')}
                  disabled={n.fixed}
                  maxLength={8}
                  error={f.errors.meter}
                  hint={
                    n.fixed
                      ? 'Read at another move-out the same day'
                      : n.min !== null
                        ? `At least ${n.min}. Units so far are shared by the days each person stayed.`
                        : undefined
                  }
                />
              </div>
            ))}
          </fieldset>
        )}
        <fieldset class="field">
          <legend>Damages and other charges</legend>
          {v.charges.map((c, i) => (
            <div key={i} class="grid2 charge-row">
              <TextField
                label={`Charge ${i + 1}: what for`}
                value={c.label}
                onInput={setCharge(i, 'label')}
                maxLength={120}
                placeholder="Broken chair"
              />
              <RupeeField label="Amount" value={c.amount} onInput={setCharge(i, 'amount')} />
            </div>
          ))}
          {f.errors.charges && <p class="err">{f.errors.charges}</p>}
          {v.charges.length < 20 && (
            <button
              type="button"
              class="link-btn"
              onClick={() =>
                f.setValues((o) => ({ ...o, charges: [...o.charges, { label: '', amount: '' }] }))
              }
            >
              + Add a charge
            </button>
          )}
        </fieldset>
        {shortItem && (
          <fieldset class="field">
            <legend>Short notice</legend>
            <label class="check">
              <input type="checkbox" checked={v.waive} onChange={f.set('waive')} />
              <span>Waive the {formatRupees(shortItem.waived ?? shortItem.amount)} short-notice charge</span>
            </label>
            {v.waive && (
              <TextField
                label="Why is it waived?"
                value={v.waive_reason}
                onInput={f.set('waive_reason')}
                error={f.errors.waive_reason}
                maxLength={300}
              />
            )}
          </fieldset>
        )}

        <section class="settle-preview" aria-labelledby="sum-h" aria-live="polite">
          <h2 id="sum-h">Settlement</h2>
          {!w ? <Loading /> : <SettlementTable s={w} />}
          {w?.blocking?.map((b) => (
            <p class="notice-bad" key={b} role="alert">
              {b}
            </p>
          ))}
        </section>

        {w?.refund > 0 && (
          <fieldset class="field">
            <legend>Refund {formatRupees(w.refund)} by</legend>
            <Segmented
              legend="How"
              name="refund_mode"
              value={v.refund_mode}
              options={MODES}
              onChange={(m) => f.setValues((o) => ({ ...o, refund_mode: m }))}
              error={f.errors.refund_mode}
            />
            {NEEDS_REFERENCE.has(v.refund_mode) && (
              <TextField
                label={referenceLabel(v.refund_mode)}
                value={v.refund_reference}
                onInput={f.set('refund_reference')}
                error={f.errors.refund_reference}
                maxLength={40}
              />
            )}
          </fieldset>
        )}
        <fieldset class={`field${f.errors.checklist ? ' has-error' : ''}`}>
          <legend>Before they go</legend>
          {CHECKS.map(([k, label]) => (
            <label class="check" key={k}>
              <input type="checkbox" checked={v[k]} onChange={f.set(k, 'checklist')} />
              <span>{label}</span>
            </label>
          ))}
          {f.errors.checklist && <p class="err">{f.errors.checklist}</p>}
        </fieldset>
        <Submit busy={f.busy} busyText="Settling…">
          {w?.refund > 0
            ? `Settle and refund ${formatRupees(w.refund)}`
            : w?.still_owed > 0
              ? `Settle (${formatRupees(w.still_owed)} still owed)`
              : 'Settle and free the bed'}
        </Submit>
        <p class="mut small">Everything is saved together. Only the owner can undo a settlement.</p>
      </form>
    </>
  );
}

/** The figures of a settlement (preview or saved). */
function SettlementTable({ s }) {
  return (
    <table class="bill-lines settle-lines">
      <tbody>
        <tr>
          <th scope="row">{s.balance_before < 0 ? 'Paid in advance' : 'Dues before move-out'}</th>
          <td>{formatRupees(s.balance_before)}</td>
        </tr>
        {s.items.map((x, i) => (
          <tr key={i}>
            <th scope="row">
              {x.label}
              {x.lines?.length > 0 && (
                <small class="mut block">
                  {x.lines.map((l) => `${l.label} ${formatRupees(l.amount)}`).join(' · ')}
                </small>
              )}
            </th>
            <td>
              {x.amount > 0 ? '+' : ''}
              {formatRupees(x.amount)}
            </td>
          </tr>
        ))}
        <tr class="sub">
          <th scope="row">Final dues</th>
          <td>{formatRupees(s.final_dues)}</td>
        </tr>
        <tr>
          <th scope="row">Deposit held</th>
          <td>{formatRupees(s.deposit_held)}</td>
        </tr>
        {s.adjusted > 0 && (
          <tr>
            <th scope="row">Deposit used against dues</th>
            <td>−{formatRupees(s.adjusted)}</td>
          </tr>
        )}
      </tbody>
      <tfoot>
        {s.still_owed > 0 && (
          <tr>
            <th scope="row">Still owed by tenant</th>
            <td class="due-text">{formatRupees(s.still_owed)}</td>
          </tr>
        )}
        <tr>
          <th scope="row">Refund to tenant</th>
          <td>{formatRupees(s.refund)}</td>
        </tr>
      </tfoot>
    </table>
  );
}

// ── The settlement statement ─────────────────────────────────────────────
export function SettlementCard({ st }) {
  const pg = st.pg;
  return (
    <article
      translate="no"
      class={`receipt bill${st.undone ? ' is-reversed' : ''}`}
      aria-label={`Settlement of ${st.tenant.name}`}
    >
      <header class="receipt-head">
        <h2>{pg.name}</h2>
        {(pg.address || pg.city) && <p>{[pg.address, pg.city].filter(Boolean).join(', ')}</p>}
        {pg.phone && <p>Phone {pg.phone.replace(/^\+91/, '')}</p>}
      </header>
      <p class="receipt-title">
        <span>Move-out settlement</span>
        <b>{formatDate(st.move_out)}</b>
      </p>
      {st.undone && (
        <p class="stamp" role="note">
          This settlement was undone on {formatDate(String(st.undone.at).slice(0, 10))}. It no longer applies.
        </p>
      )}
      <dl class="receipt-rows">
        <div>
          <dt>Tenant</dt>
          <dd>
            {st.tenant.name}
            {st.bed ? `, bed ${st.bed}` : ''}
          </dd>
        </div>
        <div>
          <dt>Stayed</dt>
          <dd>
            {formatDate(st.move_in)} – {formatDate(st.move_out)}
          </dd>
        </div>
        {st.notice_date && (
          <div>
            <dt>Notice given</dt>
            <dd>{formatDate(st.notice_date)}</dd>
          </div>
        )}
      </dl>
      <SettlementTable s={st} />
      {st.refund > 0 && (
        <p class="receipt-words">
          {st.refund_words}
          {st.refund_mode
            ? `, refunded by ${MODES.find(([m]) => m === st.refund_mode)?.[1] || st.refund_mode}`
            : ''}
        </p>
      )}
      <p class="receipt-foot">
        Settled by {st.settled_by} on {formatDate(String(st.date).slice(0, 10))}. Computer-made statement; no
        signature needed.
      </p>
    </article>
  );
}

export function SettlementPage({ id }) {
  const { pg } = useMoveOutPg();
  const d = useLoad(pg ? `${pgPath(pg.id)}/settlements/${id}` : null, { fresh: true });
  if (!pg) return null;
  if (d.loading && !d.data) return <Loading />;
  if (d.status === 404) return <NotFoundInline what="Settlement" back="/move-out" />;
  if (d.error) return <LoadError error={d.error} onRetry={d.reload} />;
  return <SettlementView key={d.data.id + String(d.data.undone?.at)} pg={pg} st={d.data} reload={d.reload} />;
}

function SettlementView({ pg, st, reload }) {
  const { canUndo, canAdjust } = useMoveOutPg();
  const [busy, setBusy] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const base = `${pgPath(pg.id)}/settlements/${st.id}`;
  const linkUrl = (token) => `${window.location.origin}/r/${token}`;
  const share = async () => {
    const win = window.open('', '_blank');
    if (win) win.opener = null;
    setBusy(true);
    const res = await api('POST', `${base}/link`);
    setBusy(false);
    if (!res.ok) toast('Couldn’t make the link — sending it as text', { tone: 'bad' });
    const text = [
      `Move-out settlement — ${st.pg.name}`,
      `Hi ${st.tenant.name}, your stay ended on ${formatDate(st.move_out)}.`,
      st.refund > 0 ? `Refund: ${formatRupees(st.refund)}.` : '',
      st.still_owed > 0
        ? `Still to pay: ${formatRupees(st.still_owed)}${st.pg.upi_id ? ` (UPI ${st.pg.upi_id})` : ''}.`
        : '',
      res.ok ? `View or download: ${linkUrl(res.data.token)}` : '',
      'Thank you for staying with us!',
    ]
      .filter(Boolean)
      .join('\n');
    const url = whatsappUrl(st.tenant.mobile, text);
    if (win) win.location.href = url;
    else window.location.href = url;
    reload();
  };
  const linkOff = async () => {
    setBusy(true);
    const res = await api('POST', `${base}/link/off`);
    setBusy(false);
    if (res.ok) {
      toast('Link switched off');
      reload();
    } else toast(res.error, { tone: 'bad' });
  };
  return (
    <>
      <div class="no-print">
        <BackLink href={`/tenants/${st.tenant.id}`} label={`Back to ${st.tenant.name}`} />
        <h1 class="page-title" tabIndex={-1}>
          Settlement: {st.tenant.name}
        </h1>
      </div>
      <SettlementCard st={st} />
      <div class="row actions no-print">
        {!st.undone && st.still_owed > 0 && (
          <Link href={`/payments/new?tenant=${st.tenant.id}`} class="btn">
            Collect {formatRupees(st.still_owed)}
          </Link>
        )}
        {!st.undone && (
          <button type="button" class="btn btn-outline" onClick={share} disabled={busy}>
            Share on WhatsApp
          </button>
        )}
        <button type="button" class="btn btn-outline" onClick={() => window.print()}>
          Print / Save as PDF
        </button>
      </div>
      {st.link?.active && (
        <div class="no-print link-box">
          <p class="mut small">
            Shared link: <a href={`/r/${st.link.token}`}>{linkUrl(st.link.token)}</a>
          </p>
          {canAdjust && (
            <button type="button" class="link-btn" onClick={linkOff} disabled={busy}>
              Switch off this link
            </button>
          )}
        </div>
      )}
      {st.undone?.reason && <p class="mut no-print">Undone: {st.undone.reason}</p>}
      {canUndo && !st.undone && (
        <div class="no-print">
          {undoing ? (
            <UndoForm pg={pg} st={st} onDone={reload} onCancel={() => setUndoing(false)} />
          ) : (
            <>
              <p class="mut small">
                Settled by mistake? Undo puts the tenant, their bed and every amount back as it was. Both the
                settlement and its undo stay on record.
              </p>
              <button type="button" class="btn btn-danger-outline" onClick={() => setUndoing(true)}>
                Undo this settlement
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}

function UndoForm({ pg, st, onDone, onCancel }) {
  const f = useForm({ reason: '' });
  return (
    <form
      ref={f.formRef}
      class="form confirm"
      noValidate
      onSubmit={f.submit(
        (v) => api('POST', `${pgPath(pg.id)}/settlements/${st.id}/undo`, v),
        () => {
          toast(`${st.tenant.name} is back as a current tenant`);
          onDone();
        },
      )}
    >
      <p>
        <b>Undo this settlement?</b> Every entry is reversed and {st.tenant.name} goes back into their bed.
      </p>
      <FormError error={f.formError} />
      <TextField
        label="Reason"
        value={f.values.reason}
        onInput={f.set('reason')}
        error={f.errors.reason}
        maxLength={300}
      />
      <div class="row">
        <Submit busy={f.busy}>Yes, undo</Submit>
        <button type="button" class="btn btn-ghost" onClick={onCancel}>
          Keep it
        </button>
      </div>
    </form>
  );
}

// ── The Move-out page ────────────────────────────────────────────────────
export function MoveOutHome() {
  const { pg } = useMoveOutPg();
  const d = useLoad(pg ? `${pgPath(pg.id)}/move-out` : null);
  if (!pg) return null;
  const x = d.data;
  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        Notice &amp; move-out
      </h1>
      <p class="lead" translate="no">
        {pg.name}
      </p>
      {d.loading && !x ? (
        <Loading />
      ) : d.error ? (
        <LoadError error={d.error} onRetry={d.reload} />
      ) : (
        <>
          <dl class="kpis">
            <div class="kpi">
              <dt>On notice</dt>
              <dd>{x.on_notice.length}</dd>
            </div>
            <div class={`kpi${x.agreements_ending.length ? ' kpi-due' : ''}`}>
              <dt>Agreements ending</dt>
              <dd>{x.agreements_ending.length}</dd>
            </div>
            <div class="kpi">
              <dt>Monthly · Fixed term</dt>
              <dd>
                {x.counts.monthly} · {x.counts.yearly}
              </dd>
            </div>
            <div class={`kpi${x.left_with_dues.length ? ' kpi-due' : ''}`}>
              <dt>Left with dues</dt>
              <dd>{x.left_with_dues.length}</dd>
            </div>
          </dl>

          <section aria-labelledby="on-notice">
            <h2 id="on-notice">On notice</h2>
            {x.on_notice.length === 0 ? (
              <p class="mut">Nobody is on notice. Give notice from a tenant’s page.</p>
            ) : (
              <PeopleList
                items={x.on_notice.map((n) => ({
                  key: n.id,
                  href: `/tenants/${n.id}`,
                  name: n.name,
                  tag: n.last_day <= x.today ? ['Leaving', 'tag tag-bad'] : null,
                  sub: [
                    `Leaves ${formatDate(n.last_day)}`,
                    n.short ? `${n.short} days short (${formatRupees(n.short_charge)})` : 'full notice',
                    n.lock_in_broken ? 'breaks lock-in' : '',
                  ],
                }))}
              />
            )}
          </section>

          <section aria-labelledby="agr">
            <h2 id="agr">Agreements ending in 45 days</h2>
            {x.agreements_ending.length === 0 ? (
              <p class="mut">
                No fixed-term agreement ends soon.
                {x.counts.unsigned ? ` ${x.counts.unsigned} fixed-term agreements are not signed yet.` : ''}
              </p>
            ) : (
              <PeopleList
                items={x.agreements_ending.map((a) => ({
                  key: a.id,
                  href: `/tenants/${a.id}`,
                  name: a.name,
                  tag: a.ended ? ['Ended', 'tag tag-bad'] : null,
                  sub: [
                    `${a.ended ? 'Ended' : 'Ends'} ${formatDate(a.agreement_end)}`,
                    a.agreement_signed ? 'signed' : 'not signed',
                  ],
                }))}
              />
            )}
          </section>

          {x.left_with_dues.length > 0 && (
            <section aria-labelledby="lwd">
              <h2 id="lwd">Left with dues</h2>
              <PeopleList
                items={x.left_with_dues.map((l) => ({
                  key: l.id,
                  href: `/settlements/${l.id}`,
                  name: l.name,
                  amount: l.dues_now,
                  sub: [`Left ${formatDate(l.move_out)}`],
                }))}
              />
            </section>
          )}

          <section aria-labelledby="left">
            <h2 id="left">Moved out in the last 90 days</h2>
            {x.left.length === 0 ? (
              <p class="mut">Nobody yet.</p>
            ) : (
              <PeopleList
                items={x.left.map((l) => ({
                  key: l.id,
                  href: `/settlements/${l.id}`,
                  name: l.name,
                  sub: [
                    `Left ${formatDate(l.move_out)}`,
                    Number(l.refund_deposit) + Number(l.refund_advance) > 0
                      ? `refunded ${formatRupees(Number(l.refund_deposit) + Number(l.refund_advance))}`
                      : '',
                  ],
                }))}
              />
            )}
          </section>
        </>
      )}
    </>
  );
}

function PeopleList({ items }) {
  return (
    <ul class="menu-list pay-list">
      {items.map((i) => (
        <li key={i.key}>
          <Link href={i.href}>
            <span class="two-line">
              <b>
                {i.name} {i.tag && <span class={i.tag[1]}>{i.tag[0]}</span>}
              </b>
              <small class="mut">{i.sub.filter(Boolean).join(' · ')}</small>
            </span>
            {i.amount !== undefined && <span class="amt due-text">{formatRupees(i.amount)}</span>}
            <Icon name="chevron" size={18} class="chev" />
          </Link>
        </li>
      ))}
    </ul>
  );
}
