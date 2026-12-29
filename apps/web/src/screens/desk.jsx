// Milestone 7 screens: Dues & reminders, Front desk (complaints, visitors, notice board),
// Expenses, Reports and the Activity log.
import { useState } from 'preact/hooks';
import { ComplaintThread, TenantRequests } from './tenantApp.jsx';
import { api } from '../api.js';
import { FormError, PhoneField, RupeeField, SelectField, Submit, TextField, useForm } from '../forms.jsx';
import { Icon } from '../icons.jsx';
import { formatRupees, parseRupees } from '../money.js';
import { MODES, newKey, whatsappUrl } from '../payments.js';
import { Link } from '../router.jsx';
import { can, currentProperty, useSession } from '../session.js';
import { formatDate, KYC, POLICE, todayIndia } from '../tenants.js';
import { toast } from '../toast.jsx';
import { useLoad } from '../useLoad.js';
import { LoadError, Loading } from './settings.jsx';

const pgPath = (pid) => `/properties/${pid}`;
const bad = (fields) => Promise.resolve({ ok: false, status: 400, error: null, fields, data: null });

export const COMPLAINT_CATEGORIES = {
  plumbing: 'Plumbing',
  electrical: 'Electrical',
  wifi: 'Wi-Fi',
  cleaning: 'Cleaning',
  furniture: 'Furniture',
  food: 'Food',
  ac: 'AC',
  other: 'Other',
};
export const EXPENSE_CATEGORIES = {
  food: 'Groceries & food',
  salary: 'Staff salary',
  electricity: 'Electricity board bill',
  water: 'Water',
  tanker: 'Water tanker',
  internet: 'Internet',
  repairs: 'Repairs & maintenance',
  cleaning: 'Cleaning supplies',
  building_rent: 'Building rent',
  gas: 'Gas cylinder',
  other: 'Other',
};
const STATUS = { open: 'Open', in_progress: 'In progress', resolved: 'Resolved' };

function usePg() {
  const s = useSession();
  return { s, pg: currentProperty(s) };
}

const LONG = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
export const longMonth = (ym) => LONG.format(new Date(`${ym}-01T00:00:00Z`));
export function addMonthsYm(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const i = y * 12 + (m - 1) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
}
const TIME = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
});
/** "5 Dec, 4:10 pm" in India time. */
export const formatWhen = (ts) => (ts ? TIME.format(new Date(ts)) : '');

function MonthNav({ ym, setYm, path, min }) {
  const latest = todayIndia().slice(0, 7);
  const go = (n) => {
    const next = addMonthsYm(ym, n);
    setYm(next);
    window.history.replaceState(null, '', `${path}?m=${next}`);
  };
  return (
    <nav class="month-nav" aria-label="Choose month">
      <button
        type="button"
        class="btn btn-outline btn-small"
        onClick={() => go(-1)}
        disabled={min && ym <= min}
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
  );
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
function useMonth() {
  const fromUrl = new URLSearchParams(window.location.search).get('m');
  const thisMonth = todayIndia().slice(0, 7);
  return useState(fromUrl && MONTH_RE.test(fromUrl) && fromUrl <= thisMonth ? fromUrl : thisMonth);
}

function Kpi({ label, value, due }) {
  return (
    <div class={`kpi${due ? ' kpi-due' : ''}`}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function Page({ title, pg, children }) {
  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        {title}
      </h1>
      <p class="lead" translate="no">
        {pg.name}
      </p>
      {children}
    </>
  );
}

function Loaded({ d, children }) {
  if (d.loading && !d.data) return <Loading />;
  if (d.error) return <LoadError error={d.error} onRetry={d.reload} />;
  if (!d.data) return <Loading />;
  return children(d.data);
}

// ── Dues & reminders ─────────────────────────────────────────────────────
export function Dues() {
  const { s, pg } = usePg();
  const d = useLoad(pg ? `${pgPath(pg.id)}/dues` : null);
  if (!pg) return null;
  return (
    <Page title="Dues & reminders" pg={pg}>
      <Loaded d={d}>
        {(x) => (
          <>
            <dl class="kpis">
              <Kpi
                label="Total outstanding"
                value={formatRupees(x.totals.outstanding)}
                due={x.totals.outstanding > 0}
              />
              <Kpi label="Tenants with dues" value={x.totals.count} />
              <Kpi label="Past grace period" value={x.totals.past_grace} due={x.totals.past_grace > 0} />
            </dl>
            {!x.upi_id && can(s, 'property.edit') && (
              <p class="note">
                Add your UPI ID in <Link href={`/settings/pgs/${pg.id}`}>PG settings</Link> so reminders tell
                tenants where to pay.
              </p>
            )}
            <section aria-labelledby="owes">
              <h2 id="owes">Who owes money</h2>
              {x.tenants.length === 0 ? (
                <p class="ok-text">No dues. Everyone has paid.</p>
              ) : (
                <ul class="card-list">
                  {x.tenants.map((t) => (
                    <DuesRow
                      key={t.id}
                      pg={pg}
                      t={t}
                      reload={d.reload}
                      canCollect={can(s, 'money.collect')}
                    />
                  ))}
                </ul>
              )}
            </section>
            <section aria-labelledby="paper">
              <h2 id="paper">Paperwork pending</h2>
              {x.paperwork.length === 0 ? (
                <p class="ok-text">All KYC, police verification and agreements are complete.</p>
              ) : (
                <ul class="menu-list pay-list">
                  {x.paperwork.map((t) => (
                    <li key={t.id}>
                      <Link href={`/tenants/${t.id}`}>
                        <span class="two-line">
                          <b>{t.name}</b>
                          <small class="mut">
                            {[
                              t.bed_label && `Bed ${t.bed_label}`,
                              t.kyc_status !== 'verified' && `KYC ${KYC[t.kyc_status].toLowerCase()}`,
                              t.police_status !== 'verified' &&
                                `Police verification ${POLICE[t.police_status].toLowerCase()}`,
                              !t.agreement_signed && 'Agreement not signed',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </small>
                        </span>
                        <Icon name="chevron" size={18} class="chev" />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </Loaded>
    </Page>
  );
}

function DuesRow({ pg, t, reload, canCollect }) {
  const [busy, setBusy] = useState(false);
  const remind = async () => {
    if (busy) return;
    setBusy(true);
    // Open WhatsApp first (a pop-up must open straight from the tap), then record the reminder.
    if (t.mobile) window.open(whatsappUrl(t.mobile, t.reminder_text), '_blank', 'noopener');
    const r = await api('POST', `${pgPath(pg.id)}/tenants/${t.id}/reminded`, {});
    setBusy(false);
    if (r.ok) {
      toast(`Marked ${t.name.split(' ')[0]} as reminded`);
      reload();
    } else toast(r.error || 'Couldn’t save the reminder. Try again.', { tone: 'bad' });
  };
  return (
    <li class="card dues-row">
      <div class="dues-head">
        <Link href={`/tenants/${t.id}`} class="dues-name">
          <b>{t.name}</b>
        </Link>
        {t.state === 'left' && <span class="tag">Left</span>}
        <span class="amt due-text">{formatRupees(t.dues)}</span>
      </div>
      <p class="mut small">
        {[
          t.bed_label && `Bed ${t.bed_label}`,
          t.oldest_due && `Oldest due ${formatDate(t.oldest_due)}`,
          t.days_late ? `${t.days_late} days late` : 'not late yet',
        ]
          .filter(Boolean)
          .join(' · ')}
        {t.past_grace && (
          <>
            {' '}
            <span class="tag tag-bad">Overdue</span>
          </>
        )}
      </p>
      <p class="mut small">
        {t.last_reminded_at ? `Reminded ${formatWhen(t.last_reminded_at)}` : 'Not reminded yet'}
      </p>
      <div class="row">
        {canCollect && (
          <Link href={`/payments/new?tenant=${t.id}`} class="btn btn-small">
            Collect
          </Link>
        )}
        <button
          type="button"
          class="btn btn-small btn-outline"
          onClick={remind}
          disabled={busy}
          aria-label={`Remind ${t.name} on WhatsApp`}
        >
          {busy ? 'Saving…' : 'Remind on WhatsApp'}
        </button>
      </div>
    </li>
  );
}

// ── Front desk ───────────────────────────────────────────────────────────
export function Desk() {
  const { pg } = usePg();
  const d = useLoad(pg ? `${pgPath(pg.id)}/desk` : null);
  const [open, setOpen] = useState(null); // 'complaint' | 'visitor' | 'notice'
  if (!pg) return null;
  const done = () => {
    setOpen(null);
    d.reload();
  };
  return (
    <Page title="Front desk" pg={pg}>
      <Loaded d={d}>
        {(x) => (
          <>
            <div class="row">
              <button type="button" class="btn btn-small" onClick={() => setOpen('complaint')}>
                + Complaint
              </button>
              <button type="button" class="btn btn-small btn-outline" onClick={() => setOpen('visitor')}>
                + Visitor
              </button>
              <button type="button" class="btn btn-small btn-outline" onClick={() => setOpen('notice')}>
                + Notice
              </button>
            </div>
            {open === 'complaint' && (
              <ComplaintForm pg={pg} x={x} onDone={done} onCancel={() => setOpen(null)} />
            )}
            {open === 'visitor' && <VisitorForm pg={pg} x={x} onDone={done} onCancel={() => setOpen(null)} />}
            {open === 'notice' && <NoticeForm pg={pg} onDone={done} onCancel={() => setOpen(null)} />}

            <section aria-labelledby="cmp">
              <h2 id="cmp">Complaints</h2>
              {x.complaints.length === 0 ? (
                <p class="mut">No complaints.</p>
              ) : (
                <ul class="card-list">
                  {x.complaints.map((c) => (
                    <ComplaintRow key={c.id + c.version} pg={pg} c={c} staff={x.staff} reload={d.reload} />
                  ))}
                </ul>
              )}
            </section>

            <TenantRequests pg={pg} />

            <section aria-labelledby="vis">
              <h2 id="vis">Visitor log</h2>
              {x.visitors.length === 0 ? (
                <p class="mut">No visitors in the last 7 days.</p>
              ) : (
                <ul class="menu-list pay-list">
                  {x.visitors.map((v) => (
                    <VisitorRow key={v.id} pg={pg} v={v} reload={d.reload} />
                  ))}
                </ul>
              )}
            </section>

            <section aria-labelledby="nb">
              <h2 id="nb">Notice board</h2>
              {x.notices.length === 0 ? (
                <p class="mut">No notices.</p>
              ) : (
                <ul class="card-list">
                  {x.notices.map((n) => (
                    <NoticeRow key={n.id} pg={pg} n={n} reload={d.reload} />
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </Loaded>
    </Page>
  );
}

function ComplaintForm({ pg, x, onDone, onCancel }) {
  const f = useForm({ category: 'plumbing', description: '', room_id: '', tenant_id: '', assignee_id: '' });
  const v = f.values;
  const pick = (k) => (val) => f.setValues((o) => ({ ...o, [k]: val }));
  return (
    <form
      class="panel"
      aria-label="New complaint"
      ref={f.formRef}
      noValidate
      onSubmit={f.submit(
        (b) =>
          b.description.trim().length < 3
            ? bad({ description: 'Describe the problem' })
            : api('POST', `${pgPath(pg.id)}/complaints`, b),
        () => {
          toast('Complaint logged');
          onDone();
        },
      )}
    >
      <h2>New complaint</h2>
      <FormError error={f.formError} />
      <div class="grid2">
        <SelectField
          label="Category"
          value={v.category}
          onChange={pick('category')}
          error={f.errors.category}
        >
          {Object.entries(COMPLAINT_CATEGORIES).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Room"
          optional
          value={v.room_id}
          onChange={pick('room_id')}
          error={f.errors.room_id}
        >
          <option value="">—</option>
          {x.rooms.map((r) => (
            <option key={r.id} value={r.id}>
              {r.room_no}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Raised by"
          optional
          value={v.tenant_id}
          onChange={pick('tenant_id')}
          error={f.errors.tenant_id}
        >
          <option value="">—</option>
          {x.tenants.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
              {t.bed_label ? ` · ${t.bed_label}` : ''}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Assign to"
          optional
          value={v.assignee_id}
          onChange={pick('assignee_id')}
          error={f.errors.assignee_id}
        >
          <option value="">Unassigned</option>
          {x.staff.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name} · {u.role}
            </option>
          ))}
        </SelectField>
      </div>
      <TextField
        label="What is wrong"
        value={v.description}
        onInput={f.set('description')}
        error={f.errors.description}
        maxLength={500}
        placeholder="Bathroom tap leaking"
      />
      <Submit busy={f.busy}>Log complaint</Submit>
      <button type="button" class="btn btn-ghost btn-block" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}

function ComplaintRow({ pg, c, staff, reload }) {
  const s = useSession();
  const [busy, setBusy] = useState(false);
  const [thread, setThread] = useState(false);
  const send = async (path, body, ok) => {
    if (busy) return;
    setBusy(true);
    const r = await api('POST', `${pgPath(pg.id)}/complaints/${c.id}/${path}`, {
      version: c.version,
      ...body,
    });
    setBusy(false);
    if (r.ok) toast(ok);
    else toast(r.error || 'Couldn’t save. Try again.', { tone: 'bad' });
    reload();
  };
  const next =
    c.status === 'open'
      ? ['in_progress', 'Start']
      : c.status === 'in_progress'
        ? ['resolved', 'Resolve']
        : null;
  return (
    <li class="card">
      <div class="dues-head">
        <b>
          {COMPLAINT_CATEGORIES[c.category]}
          {c.kind === 'request' ? ' request' : ''}
          {c.urgent && <span class="tag tag-bad tag-gap">Urgent</span>}
          {c.by_tenant && !c.seen && <span class="tag tag-gap">New</span>}
        </b>
        <span class={`tag${c.status === 'open' ? ' tag-bad' : c.status === 'resolved' ? ' tag-ok' : ''}`}>
          {STATUS[c.status]}
        </span>
      </div>
      <p>{c.description}</p>
      <p class="mut small">
        {[
          formatWhen(c.created_at),
          c.room && `Room ${c.room.room_no}`,
          c.by_tenant ? `from ${c.tenant?.name} in the tenant app` : c.tenant && `by ${c.tenant.name}`,
          c.resolved_at && `resolved ${formatWhen(c.resolved_at)}`,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <button type="button" class="link-btn small" aria-expanded={thread} onClick={() => setThread(!thread)}>
        {thread
          ? 'Hide messages'
          : c.message_count || c.photo_count
            ? `Messages (${c.message_count})${c.photo_count ? ` · ${c.photo_count} photo${c.photo_count > 1 ? 's' : ''}` : ''}`
            : c.by_tenant
              ? 'Reply'
              : 'Messages'}
      </button>
      {thread && <ComplaintThread pg={pg} c={c} canReply={can(s, 'desk.manage')} />}
      {c.status !== 'resolved' ? (
        <div class="row">
          <label class="inline-select">
            <span class="mut small">Assigned to</span>
            <select
              class="input input-small"
              value={c.assignee?.id || ''}
              disabled={busy}
              onChange={(e) =>
                send('assign', { assignee_id: e.currentTarget.value || null }, 'Assignment saved')
              }
            >
              <option value="">Unassigned</option>
              {staff.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </label>
          {next && (
            <button
              type="button"
              class="btn btn-small btn-outline"
              disabled={busy}
              onClick={() =>
                send(
                  'status',
                  { status: next[0] },
                  next[0] === 'resolved' ? 'Complaint resolved' : 'Work started on the complaint',
                )
              }
            >
              {next[1]}
            </button>
          )}
        </div>
      ) : (
        c.assignee && <p class="mut small">Handled by {c.assignee.name}</p>
      )}
    </li>
  );
}

function VisitorForm({ pg, x, onDone, onCancel }) {
  const f = useForm({ name: '', mobile: '', tenant_id: '' });
  const v = f.values;
  return (
    <form
      class="panel"
      aria-label="Visitor in"
      ref={f.formRef}
      noValidate
      onSubmit={f.submit(
        (b) =>
          b.name.trim().length < 2
            ? bad({ name: 'Enter the visitor’s name' })
            : api('POST', `${pgPath(pg.id)}/visitors`, b),
        () => {
          toast('Visitor signed in');
          onDone();
        },
      )}
    >
      <h2>Visitor in</h2>
      <FormError error={f.formError} />
      <TextField
        label="Visitor name"
        value={v.name}
        onInput={f.set('name')}
        error={f.errors.name}
        maxLength={80}
      />
      <PhoneField
        label="Mobile"
        optional
        value={v.mobile}
        onInput={f.set('mobile')}
        error={f.errors.mobile}
      />
      <SelectField
        label="Visiting"
        optional
        value={v.tenant_id}
        onChange={(val) => f.setValues((o) => ({ ...o, tenant_id: val }))}
        error={f.errors.tenant_id}
      >
        <option value="">—</option>
        {x.tenants.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
            {t.bed_label ? ` · ${t.bed_label}` : ''}
          </option>
        ))}
      </SelectField>
      <Submit busy={f.busy}>Sign in</Submit>
      <button type="button" class="btn btn-ghost btn-block" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}

function VisitorRow({ pg, v, reload }) {
  const [busy, setBusy] = useState(false);
  const out = async () => {
    setBusy(true);
    const r = await api('POST', `${pgPath(pg.id)}/visitors/${v.id}/out`, {});
    setBusy(false);
    if (r.ok) toast(`${v.name} signed out`);
    else toast(r.error || 'Couldn’t save. Try again.', { tone: 'bad' });
    reload();
  };
  return (
    <li class="list-row">
      <span class="two-line">
        <b>
          {v.name} {!v.out_at && <span class="tag tag-ok">Inside</span>}
        </b>
        <small class="mut">
          {[
            v.tenant && `visiting ${v.tenant.name}`,
            `in ${formatWhen(v.in_at)}`,
            v.out_at && `out ${formatWhen(v.out_at)}`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </small>
      </span>
      {!v.out_at && (
        <button
          type="button"
          class="btn btn-small btn-outline"
          disabled={busy}
          onClick={out}
          aria-label={`Sign out ${v.name}`}
        >
          Sign out
        </button>
      )}
    </li>
  );
}

function NoticeForm({ pg, onDone, onCancel }) {
  const f = useForm({ text: '' });
  return (
    <form
      class="panel"
      aria-label="Post a notice"
      ref={f.formRef}
      noValidate
      onSubmit={f.submit(
        (b) =>
          b.text.trim().length < 3
            ? bad({ text: 'Write the notice' })
            : api('POST', `${pgPath(pg.id)}/notices`, b),
        () => {
          toast('Notice posted');
          onDone();
        },
      )}
    >
      <h2>Post a notice</h2>
      <FormError error={f.formError} />
      <TextField
        label="Notice"
        value={f.values.text}
        onInput={f.set('text')}
        error={f.errors.text}
        maxLength={500}
        placeholder="Water supply off on Sunday, 10 am to 1 pm"
      />
      <Submit busy={f.busy}>Post</Submit>
      <button type="button" class="btn btn-ghost btn-block" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}

function NoticeRow({ pg, n, reload }) {
  const [busy, setBusy] = useState(false);
  return (
    <li class="card">
      <p>{n.body}</p>
      <div class="dues-head">
        <span class="mut small">
          {formatWhen(n.posted_at)} · {n.posted_by}
        </span>
        <button
          type="button"
          class="btn btn-small btn-ghost"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const r = await api('POST', `${pgPath(pg.id)}/notices/${n.id}/remove`, {});
            setBusy(false);
            if (r.ok) toast('Notice taken down');
            reload();
          }}
        >
          Take down
        </button>
      </div>
    </li>
  );
}

// ── Expenses ─────────────────────────────────────────────────────────────
export function Expenses() {
  const { pg } = usePg();
  const [ym, setYm] = useMonth();
  const [adding, setAdding] = useState(false);
  const d = useLoad(pg ? `${pgPath(pg.id)}/expenses?month=${ym}` : null);
  if (!pg) return null;
  const x = d.data?.month === ym ? d.data : null;
  return (
    <Page title="Expenses" pg={pg}>
      <MonthNav ym={ym} setYm={setYm} path="/expenses" />
      {!adding ? (
        <button type="button" class="btn" onClick={() => setAdding(true)}>
          + Add expense
        </button>
      ) : (
        <ExpenseForm
          pg={pg}
          onDone={(e) => {
            setAdding(false);
            if (e.date.slice(0, 7) !== ym) setYm(e.date.slice(0, 7));
            else d.reload();
          }}
          onCancel={() => setAdding(false)}
        />
      )}
      <Loaded d={{ ...d, data: x }}>
        {(x) => (
          <>
            <dl class="kpis">
              <Kpi label={`Spent in ${longMonth(ym)}`} value={formatRupees(x.totals.spent)} />
              <Kpi label="Rent collected" value={formatRupees(x.totals.collected)} />
              <Kpi label="Cash surplus" value={formatRupees(x.totals.surplus)} due={x.totals.surplus < 0} />
            </dl>
            <section aria-labelledby="bycat">
              <h2 id="bycat">By category</h2>
              {x.by_category.length === 0 ? (
                <p class="mut">No expenses this month.</p>
              ) : (
                <Bars
                  rows={x.by_category.map((c) => ({
                    key: c.category,
                    label: EXPENSE_CATEGORIES[c.category],
                    value: c.amount,
                    text: formatRupees(c.amount),
                  }))}
                  max={x.by_category[0].amount}
                />
              )}
            </section>
            <section aria-labelledby="entries">
              <h2 id="entries">All entries</h2>
              {x.entries.length === 0 ? (
                <p class="mut">Nothing entered for {longMonth(ym)}.</p>
              ) : (
                <ul class="card-list">
                  {x.entries.map((e) => (
                    <ExpenseRow key={e.id + String(Boolean(e.voided))} pg={pg} e={e} reload={d.reload} />
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </Loaded>
    </Page>
  );
}

function ExpenseForm({ pg, onDone, onCancel }) {
  const [key] = useState(newKey);
  const f = useForm({ date: todayIndia(), category: 'food', amount: '', note: '', mode: 'cash' });
  const v = f.values;
  return (
    <form
      class="panel"
      aria-label="Add expense"
      ref={f.formRef}
      noValidate
      onSubmit={f.submit(
        (b) => {
          const amount = parseRupees(b.amount);
          if (amount === null || !Number.isFinite(amount) || amount <= 0)
            return bad({ amount: 'Enter the amount, like 1250' });
          return api('POST', `${pgPath(pg.id)}/expenses`, {
            date: b.date,
            category: b.category,
            amount,
            note: b.note,
            mode: b.mode,
            idempotency_key: key,
          });
        },
        (e) => {
          toast(`Expense of ${formatRupees(e.amount)} saved`);
          onDone(e);
        },
      )}
    >
      <h2>Add expense</h2>
      <FormError error={f.formError} />
      <div class="grid2">
        <TextField
          label="Date"
          type="date"
          value={v.date}
          max={todayIndia()}
          onInput={f.set('date')}
          error={f.errors.date}
        />
        <SelectField
          label="Category"
          value={v.category}
          onChange={(val) => f.setValues((o) => ({ ...o, category: val }))}
          error={f.errors.category}
        >
          {Object.entries(EXPENSE_CATEGORIES).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </SelectField>
        <RupeeField label="Amount" value={v.amount} onInput={f.set('amount')} error={f.errors.amount} />
        <SelectField
          label="Paid by"
          value={v.mode}
          onChange={(val) => f.setValues((o) => ({ ...o, mode: val }))}
          error={f.errors.mode}
        >
          {MODES.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </SelectField>
      </div>
      <TextField
        label="Note"
        optional
        value={v.note}
        onInput={f.set('note')}
        error={f.errors.note}
        maxLength={200}
        placeholder="Vegetables for the week"
      />
      <Submit busy={f.busy}>Save expense</Submit>
      <button type="button" class="btn btn-ghost btn-block" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}

function ExpenseRow({ pg, e, reload }) {
  const [voiding, setVoiding] = useState(false);
  const f = useForm({ reason: '' });
  return (
    <li class={`card${e.voided ? ' voided' : ''}`}>
      <div class="dues-head">
        <b>{EXPENSE_CATEGORIES[e.category]}</b>
        <span class="amt">{formatRupees(e.amount)}</span>
      </div>
      <p class="mut small">
        {[formatDate(e.date), e.note, e.mode && MODES.find((m) => m[0] === e.mode)?.[1], e.created_by]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {e.voided ? (
        <p class="small">
          <span class="tag">Voided</span> {e.voided.reason} — {e.voided.by}, {formatWhen(e.voided.at)}
        </p>
      ) : voiding ? (
        <form
          ref={f.formRef}
          noValidate
          aria-label="Void expense"
          onSubmit={f.submit(
            (b) =>
              b.reason.trim()
                ? api('POST', `${pgPath(pg.id)}/expenses/${e.id}/void`, b)
                : bad({ reason: 'Say why it’s wrong' }),
            () => {
              toast('Expense voided');
              reload();
            },
          )}
        >
          <FormError error={f.formError} />
          <TextField
            label="Why void it?"
            value={f.values.reason}
            onInput={f.set('reason')}
            error={f.errors.reason}
            maxLength={300}
            placeholder="Entered twice"
          />
          <div class="row">
            <button type="submit" class="btn btn-small btn-danger" disabled={f.busy}>
              {f.busy ? 'Saving…' : 'Void expense'}
            </button>
            <button type="button" class="btn btn-small btn-ghost" onClick={() => setVoiding(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button type="button" class="btn btn-small btn-ghost" onClick={() => setVoiding(true)}>
          Void
        </button>
      )}
    </li>
  );
}

/** Horizontal bars: one hue, the value printed beside each bar (the numbers are the table view). */
function Bars({ rows, max }) {
  return (
    <ul class="hbars">
      {rows.map((r) => (
        <li key={r.key}>
          <span class="hb-label">{r.label}</span>
          <span class="hb-track" aria-hidden="true">
            <i
              style={{
                width: `${max > 0 ? Math.max(Math.min(r.value / max, 1) * 100, r.value > 0 ? 1.5 : 0) : 0}%`,
              }}
            />
          </span>
          <span class="hb-value">{r.text}</span>
        </li>
      ))}
    </ul>
  );
}

// ── Reports ──────────────────────────────────────────────────────────────
export function Reports() {
  const { pg } = usePg();
  const [ym, setYm] = useMonth();
  const d = useLoad(pg ? `${pgPath(pg.id)}/reports?month=${ym}` : null);
  if (!pg) return null;
  const x = d.data?.month === ym ? d.data : null;
  return (
    <Page title="Reports" pg={pg}>
      <MonthNav ym={ym} setYm={setYm} path="/reports" />
      <Loaded d={{ ...d, data: x }}>
        {(x) => (
          <>
            <dl class="kpis">
              <Kpi label="Billed" value={formatRupees(x.totals.billed)} />
              <Kpi label="Collected" value={formatRupees(x.totals.collected)} />
              <Kpi label="Expenses" value={formatRupees(x.totals.expenses)} />
              <Kpi label="Net cash" value={formatRupees(x.totals.net_cash)} due={x.totals.net_cash < 0} />
              <Kpi
                label="Collection rate"
                value={x.totals.collection_rate === null ? '—' : `${x.totals.collection_rate}%`}
              />
            </dl>

            <section aria-labelledby="six">
              <h2 id="six">Collected against billed, last 6 months</h2>
              <p class="mut small">
                Each bar is a month’s bills; the dark part is the rent collected that month.
              </p>
              <ul class="hbars">
                {x.months.map((m) => {
                  const pct = m.billed ? Math.min(m.collected / m.billed, 1) * 100 : 0;
                  return (
                    <li key={m.month}>
                      <span class="hb-label">{m.name}</span>
                      <span class="hb-track" aria-hidden="true">
                        <i style={{ width: `${pct}%` }} />
                      </span>
                      <span class="hb-value">
                        {formatRupees(m.collected)}
                        <small class="mut"> of {formatRupees(m.billed)}</small>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>

            <div class="cols">
              <section aria-labelledby="pnl">
                <h2 id="pnl">Profit and loss</h2>
                <table class="sum-table">
                  <tbody>
                    {x.pnl.income.map((i) => (
                      <tr key={i.kind}>
                        <th scope="row">{i.label}</th>
                        <td>{formatRupees(i.amount)}</td>
                      </tr>
                    ))}
                    <tr class="sum">
                      <th scope="row">Total billed</th>
                      <td>{formatRupees(x.pnl.income_total)}</td>
                    </tr>
                    {x.pnl.expenses.map((e) => (
                      <tr key={e.category}>
                        <th scope="row">{EXPENSE_CATEGORIES[e.category]}</th>
                        <td>−{formatRupees(e.amount)}</td>
                      </tr>
                    ))}
                    <tr class="sum">
                      <th scope="row">Profit (billed − expenses)</th>
                      <td class={x.pnl.profit < 0 ? 'due-text' : ''}>{formatRupees(x.pnl.profit)}</td>
                    </tr>
                  </tbody>
                </table>
              </section>

              <section aria-labelledby="modes">
                <h2 id="modes">Collection by mode</h2>
                <table class="sum-table">
                  <thead>
                    <tr>
                      <th scope="col">Mode</th>
                      <th scope="col">Rent</th>
                      <th scope="col">Deposits</th>
                    </tr>
                  </thead>
                  <tbody>
                    {MODES.map(([k, l]) => (
                      <tr key={k}>
                        <th scope="row">{l}</th>
                        <td>{formatRupees(x.by_mode[k].rent)}</td>
                        <td>{formatRupees(x.by_mode[k].deposit)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            </div>

            <section aria-labelledby="occ">
              <h2 id="occ">Occupancy by room type (today)</h2>
              {x.occupancy.length === 0 ? (
                <p class="mut">No rooms yet.</p>
              ) : (
                <table class="sum-table">
                  <thead>
                    <tr>
                      <th scope="col">Room type</th>
                      <th scope="col">Beds</th>
                      <th scope="col">Occupied</th>
                      <th scope="col">Booked</th>
                      <th scope="col">Vacant</th>
                    </tr>
                  </thead>
                  <tbody>
                    {x.occupancy.map((o) => (
                      <tr key={o.type}>
                        <th scope="row">{o.type}</th>
                        <td>{o.beds}</td>
                        <td>{o.occupied}</td>
                        <td>{o.booked}</td>
                        <td>{o.vacant}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section aria-labelledby="dep">
              <h2 id="dep">Deposits</h2>
              <p>
                Holding <b>{formatRupees(x.deposits.held)}</b> in deposits.{' '}
                <Link href="/deposits">Deposit register</Link>
              </p>
            </section>
          </>
        )}
      </Loaded>
    </Page>
  );
}

// ── Activity log ─────────────────────────────────────────────────────────
const ACTION = {
  'account.signup': 'Signed up',
  'auth.login': 'Signed in',
  'auth.login_failed': 'Failed sign-in',
  'auth.logout': 'Signed out',
  'auth.logout_all': 'Signed out everywhere',
  'auth.password_changed': 'Changed password',
  'billing.generate': 'Made bills',
  'billing.late_fees': 'Added late fees',
  'billing.meter_reading': 'Meter reading',
  'complaint.create': 'Complaint logged',
  'complaint.status': 'Complaint updated',
  'complaint.assign': 'Complaint assigned',
  'expense.create': 'Expense added',
  'expense.void': 'Expense voided',
  'floor.create': 'Floor added',
  'floor.edit': 'Floor renamed',
  'floor.remove': 'Floor removed',
  'floor.reorder': 'Floors reordered',
  'invoice.link_on': 'Bill shared',
  'invoice.link_off': 'Bill link turned off',
  'money.payment': 'Payment received',
  'money.deposit': 'Deposit received',
  'money.charge': 'Charge added',
  'money.credit': 'Credit given',
  'money.refund': 'Advance refunded',
  'money.opening_dues': 'Opening dues',
  'money.opening_deposit': 'Opening deposit',
  'money.reverse': 'Reversed an entry',
  'notice.post': 'Notice posted',
  'notice.remove': 'Notice taken down',
  'property.create': 'PG added',
  'property.edit': 'PG settings changed',
  'receipt.link_on': 'Receipt shared',
  'receipt.link_off': 'Receipt link turned off',
  'room.create': 'Rooms added',
  'room.edit': 'Room changed',
  'room.remove': 'Room removed',
  'settlement.link_on': 'Settlement shared',
  'settlement.link_off': 'Settlement link turned off',
  'staff.create': 'Staff added',
  'staff.edit': 'Staff changed',
  'staff.password_reset': 'Staff password reset',
  'tenant.agreement': 'Agreement changed',
  'tenant.cancel': 'Booking cancelled',
  'tenant.create': 'Tenant added',
  'tenant.edit': 'Tenant edited',
  'tenant.file_upload': 'ID photo added',
  'tenant.file_view': 'ID photo viewed',
  'tenant.import': 'Tenants imported',
  'tenant.notice': 'Notice given',
  'tenant.notice_withdrawn': 'Notice withdrawn',
  'tenant.reminded': 'Reminded about dues',
  'tenant.rent_revision': 'Rent changed',
  'tenant.settle': 'Moved out and settled',
  'tenant.settle_undone': 'Settlement undone',
  'tenant.shift': 'Bed shifted',
  'visitor.in': 'Visitor in',
  'visitor.out': 'Visitor out',
};

function detailText(d) {
  const parts = [];
  if (d.name) parts.push(d.name);
  if (d.category)
    parts.push(COMPLAINT_CATEGORIES[d.category] || EXPENSE_CATEGORIES[d.category] || d.category);
  if (d.status) parts.push(STATUS[d.status] || d.status);
  if (d.room_no) parts.push(`room ${d.room_no}`);
  if (d.room_nos) parts.push(`rooms ${d.room_nos}`);
  if (d.month) parts.push(d.month);
  if (typeof d.amount === 'number') parts.push(formatRupees(d.amount));
  if (d.receipt_no) parts.push(d.receipt_no);
  if (d.invoice_no) parts.push(d.invoice_no);
  if (typeof d.count === 'number') parts.push(`${d.count}`);
  if (d.text) parts.push(`“${d.text}”`);
  if (d.reason) parts.push(`reason: ${d.reason}`);
  return parts.join(' · ');
}

export function Activity() {
  const { pg } = usePg();
  const d = useLoad(pg ? `${pgPath(pg.id)}/activity` : null);
  const [more, setMore] = useState({ entries: [], next: undefined, busy: false });
  if (!pg) return null;
  const loadMore = async (cursor) => {
    setMore((m) => ({ ...m, busy: true }));
    const r = await api('GET', `${pgPath(pg.id)}/activity?before=${cursor}`);
    if (r.ok)
      setMore((m) => ({ entries: [...m.entries, ...r.data.entries], next: r.data.next, busy: false }));
    else {
      setMore((m) => ({ ...m, busy: false }));
      toast(r.error || 'Couldn’t load more', { tone: 'bad' });
    }
  };
  return (
    <Page title="Activity log" pg={pg}>
      <p class="mut small">Everything done in the app: who, when and what. Nothing here can be changed.</p>
      <Loaded d={d}>
        {(x) => {
          const all = [...x.entries, ...more.entries];
          const next = more.next === undefined ? x.next : more.next;
          return all.length === 0 ? (
            <p class="mut">No activity yet.</p>
          ) : (
            <>
              <ul class="menu-list pay-list activity">
                {all.map((a) => (
                  <li key={a.id} class="list-row">
                    <span class="two-line">
                      <b>{ACTION[a.action] || a.action}</b>
                      <small class="mut">
                        {[formatWhen(a.at), `${a.who}${a.role ? ` (${a.role})` : ''}`, detailText(a.detail)]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    </span>
                  </li>
                ))}
              </ul>
              {next && (
                <button
                  type="button"
                  class="btn btn-outline"
                  disabled={more.busy}
                  onClick={() => loadMore(next)}
                >
                  {more.busy ? 'Loading…' : 'Show older'}
                </button>
              )}
            </>
          );
        }}
      </Loaded>
    </Page>
  );
}

// ── Home summary (for the Home screen) ───────────────────────────────────
const COMING = { leaving: 'Leaving', moving_in: 'Moves in', agreement_ends: 'Agreement ends' };

export function HomeSummary({ pg }) {
  const d = useLoad(pg ? `${pgPath(pg.id)}/overview` : null);
  if (!pg || !d.data) return d.error ? <LoadError error={d.error} onRetry={d.reload} /> : null;
  const x = d.data;
  if (!x.beds.total) return null;
  return (
    <>
      <section aria-labelledby="today">
        <div class="section-head">
          <h2 id="today">Today</h2>
          <Link href="/beds" class="btn btn-small btn-ghost">
            Bed map
          </Link>
        </div>
        <dl class="kpis">
          <Kpi label={`Beds occupied · ${x.beds.pct}%`} value={`${x.beds.occupied} / ${x.beds.total}`} />
          <Kpi label={`Vacant${x.beds.booked ? ` · ${x.beds.booked} booked` : ''}`} value={x.beds.vacant} />
          {x.money && <Kpi label={`Collected in ${x.month_name}`} value={formatRupees(x.money.collected)} />}
          {x.money && (
            <Kpi
              label="Outstanding dues"
              value={formatRupees(x.money.outstanding)}
              due={x.money.outstanding > 0}
            />
          )}
          {x.money && <Kpi label="Deposits held" value={formatRupees(x.money.deposits_held)} />}
          <Kpi label="On notice" value={x.beds.on_notice} />
        </dl>
        {x.money && x.money.billed > 0 && (
          <div class="collect-bar">
            <p class="small">
              <b>{x.month_name} collection:</b> {formatRupees(x.money.collected)} of{' '}
              {formatRupees(x.money.billed)} billed
            </p>
            <span class="hb-track" aria-hidden="true">
              <i style={{ width: `${Math.min((x.money.collected / x.money.billed) * 100, 100)}%` }} />
            </span>
          </div>
        )}
      </section>
      {x.notice && (
        <p class="note">
          <b>Notice board:</b> {x.notice.body}
        </p>
      )}
      <div class="cols">
        {x.money && (
          <section aria-labelledby="hd">
            <div class="section-head">
              <h2 id="hd">Highest dues</h2>
              <Link href="/dues" class="btn btn-small btn-ghost">
                All dues
              </Link>
            </div>
            {x.top_dues.length === 0 ? (
              <p class="ok-text">No dues. Everyone has paid.</p>
            ) : (
              <ul class="menu-list pay-list">
                {x.top_dues.map((t) => (
                  <li key={t.id}>
                    <Link href={`/tenants/${t.id}`}>
                      <span class="two-line">
                        <b>{t.name}</b>
                        <small class="mut">{t.bed_label ? `Bed ${t.bed_label}` : ''}</small>
                      </span>
                      <span class="amt due-text">{formatRupees(t.dues)}</span>
                      <Icon name="chevron" size={18} class="chev" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        <section aria-labelledby="cu">
          <h2 id="cu">Coming up</h2>
          {x.coming_up.length === 0 ? (
            <p class="mut">No move-ins, move-outs or renewals coming up.</p>
          ) : (
            <ul class="menu-list pay-list">
              {x.coming_up.map((c) => (
                <li key={c.id + c.kind}>
                  <Link href={`/tenants/${c.id}`}>
                    <span class="two-line">
                      <b>{c.name}</b>
                      <small class="mut">
                        {COMING[c.kind]} {formatDate(c.date)}
                        {c.bed_label ? ` · bed ${c.bed_label}` : ''}
                      </small>
                    </span>
                    <Icon name="chevron" size={18} class="chev" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-labelledby="oc">
          <div class="section-head">
            <h2 id="oc">Open complaints</h2>
            <Link href="/desk" class="btn btn-small btn-ghost">
              Desk
            </Link>
          </div>
          {x.open_complaints.count === 0 ? (
            <p class="mut">No open complaints.</p>
          ) : (
            <ul class="menu-list pay-list">
              {x.open_complaints.list.map((c) => (
                <li key={c.id} class="list-row">
                  <span class="two-line">
                    <b>
                      {COMPLAINT_CATEGORIES[c.category]}
                      {c.room_no ? ` · room ${c.room_no}` : ''}
                    </b>
                    <small class="mut">{c.description}</small>
                  </span>
                  <span class={`tag${c.status === 'open' ? ' tag-bad' : ''}`}>{STATUS[c.status]}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
