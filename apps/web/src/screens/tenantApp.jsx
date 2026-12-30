// The owner's side of the tenant app: send a tenant their personal link, the bell (alerts from
// tenants), a request's thread with photos on the Front desk, and correction / move-out requests.
import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../api.js';
import { FormError, Submit, TextField, useForm } from '../forms.jsx';
import { message } from '../i18n.js';
import { Icon } from '../icons.jsx';
import { whatsappUrl } from '../payments.js';
import { navigate } from '../router.jsx';
import { can, selectProperty, useSession } from '../session.js';
import { formatDate } from '../tenants.js';
import { toast } from '../toast.jsx';
import { useLoad } from '../useLoad.js';

const pgPath = (pid) => `/properties/${pid}`;
const WHEN = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
});
export const formatWhen = (iso) => WHEN.format(new Date(iso));

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// ── Tenant profile: the app link ───────────────────────────────────────────
export function TenantAppCard({ pg, t }) {
  const s = useSession();
  const st = useLoad(`${pgPath(pg.id)}/tenants/${t.id}/app-link`, { fresh: true });
  const [sent, setSent] = useState(null); // { url, whatsapp_text, mobile }
  const [busy, setBusy] = useState(false);
  const canManage = can(s, 'tenant.manage');
  const x = st.data;
  if (!x || !x.can_use) return null;

  const make = async () => {
    if (busy) return;
    if (
      x.live &&
      x.first_used_at &&
      !confirm('A new link signs the tenant out of the old one. Make a new link?')
    )
      return;
    setBusy(true);
    const r = await api('POST', `${pgPath(pg.id)}/tenants/${t.id}/app-link`, {});
    setBusy(false);
    if (!r.ok) return toast(r.error || 'Couldn’t make the link. Try again.', { tone: 'bad' });
    setSent(r.data);
    st.reload();
  };
  const off = async () => {
    if (busy || !confirm('Switch off the app for this tenant? Their phone is signed out.')) return;
    setBusy(true);
    const r = await api('POST', `${pgPath(pg.id)}/tenants/${t.id}/app-link/off`, {});
    setBusy(false);
    if (!r.ok) return toast(r.error || 'Couldn’t switch it off. Try again.', { tone: 'bad' });
    setSent(null);
    toast('Tenant app switched off');
    st.reload();
  };

  return (
    <section class="card tenant-app" aria-labelledby="tapp">
      <h2 id="tapp">Tenant app</h2>
      <p class="mut small">
        {x.live
          ? x.first_used_at
            ? `In use since ${formatDate(x.first_used_at.slice(0, 10))}${x.phones ? ` · ${x.phones} phone${x.phones > 1 ? 's' : ''} signed in` : ''}`
            : 'Link sent, not opened yet'
          : 'Your tenant sees bills, payments and notices, and sends you requests.'}
      </p>
      {sent ? (
        <div class="app-link-sheet">
          <p class="small">
            <b>Message for WhatsApp</b>
          </p>
          <pre class="wa-preview" translate="no">
            {message(sent.whatsapp_text)}
          </pre>
          <div class="row">
            <a
              class="btn btn-small"
              href={whatsappUrl(sent.mobile, sent.whatsapp_text)}
              target="_blank"
              rel="noopener noreferrer"
            >
              Send on WhatsApp
            </a>
            <button
              type="button"
              class="btn btn-small btn-outline"
              onClick={async () =>
                toast(
                  (await copyText(sent.url)) ? 'Link copied' : 'Couldn’t copy. Select the link and copy it.',
                )
              }
            >
              Copy link
            </button>
          </div>
          <p class="mut small">
            This link is only for {t.name.split(' ')[0]}. You can switch it off any time.
          </p>
        </div>
      ) : (
        canManage &&
        x.configured && (
          <div class="row">
            <button type="button" class="btn btn-small" disabled={busy} onClick={make}>
              {x.live ? 'Send a new link' : 'Send app link'}
            </button>
            {x.live && (
              <button type="button" class="btn btn-small btn-outline" disabled={busy} onClick={off}>
                Switch off
              </button>
            )}
          </div>
        )
      )}
      {!x.configured && <p class="mut small">The tenant app isn’t set up on this server yet.</p>}
    </section>
  );
}

// ── The bell ───────────────────────────────────────────────────────────────
const POLL_MS = 60_000;
export function Bell() {
  const s = useSession();
  const [d, setD] = useState(null);
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const load = async () => {
    const r = await api('GET', '/alerts');
    if (r.ok) setD(r.data);
  };
  useEffect(() => {
    load();
    const id = setInterval(() => document.visibilityState === 'visible' && load(), POLL_MS);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) =>
      (e.key === 'Escape' || (e.type === 'click' && !box.current?.contains(e.target))) && setOpen(false);
    document.addEventListener('click', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('click', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  if (!can(s, 'desk.view') && !can(s, 'tenant.view') && !d) return null;
  const count = (d?.unread ?? 0) + (d?.waiting.length ?? 0);
  const go = async (a) => {
    setOpen(false);
    if (a.id) api('POST', '/alerts/read', { ids: [a.id] }).then(load);
    if (a.pg?.id && a.pg.id !== s.propertyId) selectProperty(a.pg.id);
    navigate(a.request_id ? '/desk#requests' : '/desk');
  };
  return (
    <div class="bell" ref={box}>
      <button
        type="button"
        class="icon-btn"
        aria-label={count ? `Alerts: ${count} new` : 'Alerts'}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="bell" />
        {count > 0 && <span class="bell-count">{count > 99 ? '99+' : count}</span>}
      </button>
      {open && (
        <div class="bell-panel" role="dialog" aria-label="Alerts">
          <div class="dues-head">
            <b>Alerts</b>
            {d?.unread > 0 && (
              <button
                type="button"
                class="link-btn small"
                onClick={() => api('POST', '/alerts/read', { all: true }).then(load)}
              >
                Mark all read
              </button>
            )}
          </div>
          {d?.waiting.length > 0 && (
            <ul class="bell-list">
              {d.waiting.map((w) => (
                <li key={w.complaint_id} class="bell-item bell-late">
                  <button type="button" onClick={() => go({ pg: w.pg })}>
                    <b>Nobody has opened this yet</b>
                    <span>
                      {w.urgent ? 'Urgent · ' : ''}
                      {w.tenant_name}: {w.description}
                    </span>
                    <span class="mut small">
                      {w.pg.name} · {formatWhen(w.created_at)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!d || d.alerts.length === 0 ? (
            <p class="mut small">Nothing new from your tenants.</p>
          ) : (
            <ul class="bell-list">
              {d.alerts.map((a) => (
                <li key={a.id} class={`bell-item${a.read ? '' : ' bell-unread'}`}>
                  <button type="button" onClick={() => go(a)}>
                    <span>{a.title}</span>
                    <span class="mut small">
                      {a.pg.name} · {formatWhen(a.created_at)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

// ── Front desk: a complaint's thread and photos ───────────────────────────
export function ComplaintThread({ pg, c, canReply }) {
  const path = `${pgPath(pg.id)}/complaints/${c.id}`;
  const d = useLoad(`${path}/thread`, { fresh: true });
  const f = useForm({ body: '' });
  const [zoom, setZoom] = useState(null);
  const send = f.submit(
    (v) => api('POST', `${path}/messages`, { body: v.body }),
    () => {
      f.setValues({ body: '' });
      d.reload();
    },
  );
  if (!d.data) return <p class="mut small">{d.error ? 'Couldn’t load the messages.' : 'Loading…'}</p>;
  const x = d.data;
  return (
    <div class="thread">
      {x.photos.length > 0 && (
        <div class="thumbs">
          {x.photos.map((p) => (
            <button
              key={p.id}
              type="button"
              class="thumb"
              onClick={() => setZoom(p.id)}
              aria-label="Open photo"
            >
              <img src={`/api${path}/photos/${p.id}`} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      )}
      {zoom && (
        <button type="button" class="photo-zoom" onClick={() => setZoom(null)} aria-label="Close photo">
          <img src={`/api${path}/photos/${zoom}`} alt="Photo sent with the complaint" />
        </button>
      )}
      {x.messages.length > 0 && (
        <ul class="msgs">
          {x.messages.map((m) => (
            <li key={m.id} class={m.by_tenant ? 'msg msg-them' : 'msg msg-us'}>
              <span>{m.body}</span>
              <span class="mut small">
                {m.by} · {formatWhen(m.at)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {canReply && c.status !== 'resolved' && (
        <form class="reply" onSubmit={send} ref={f.formRef} noValidate>
          <TextField
            label={c.by_tenant ? 'Reply to the tenant' : 'Add a note'}
            value={f.values.body}
            error={f.errors.body}
            onInput={f.set('body')}
            maxLength={500}
          />
          <FormError error={f.formError} />
          <Submit busy={f.busy} busyText="Sending…">
            Send
          </Submit>
        </form>
      )}
    </div>
  );
}

// ── Front desk: correction and move-out requests ──────────────────────────
export function TenantRequests({ pg }) {
  const s = useSession();
  const d = useLoad(can(s, 'tenant.view') ? `${pgPath(pg.id)}/tenant-requests` : null);
  const [busy, setBusy] = useState(null);
  if (!d.data || d.data.requests.length === 0) return null;
  const canManage = can(s, 'tenant.manage');
  const close = async (q, status) => {
    if (busy) return;
    const note = status === 'declined' ? prompt('Reason (the tenant sees it)') : '';
    if (note === null) return;
    setBusy(q.id);
    const r = await api('POST', `${pgPath(pg.id)}/tenant-requests/${q.id}/close`, {
      status,
      note: note || undefined,
    });
    setBusy(null);
    toast(r.ok ? (status === 'done' ? 'Marked done' : 'Declined') : r.error || 'Couldn’t save. Try again.', {
      tone: r.ok ? 'ok' : 'bad',
    });
    d.reload();
  };
  return (
    <section id="requests" aria-labelledby="treq">
      <h2 id="treq">Requests from tenants</h2>
      <ul class="card-list">
        {d.data.requests.map((q) => (
          <li key={q.id} class="card">
            <div class="dues-head">
              <b>{q.kind === 'move_out' ? 'Wants to move out' : 'Correct my details'}</b>
              <span class={`tag${q.status === 'open' ? ' tag-bad' : q.status === 'done' ? ' tag-ok' : ''}`}>
                {{ open: 'To confirm', done: 'Done', declined: 'Declined', withdrawn: 'Withdrawn' }[q.status]}
              </span>
            </div>
            <p>
              <a href={`/tenants/${q.tenant.id}`}>{q.tenant.name}</a>
              {q.tenant.bed_label ? ` · Bed ${q.tenant.bed_label}` : ''}
            </p>
            {q.kind === 'move_out' ? <p>Last day: {formatDate(q.move_out_date)}</p> : <p>{q.details}</p>}
            <p class="mut small">
              {formatWhen(q.created_at)}
              {q.closed_by ? ` · ${q.closed_by}` : ''}
              {q.close_note ? ` · ${q.close_note}` : ''}
            </p>
            {q.status === 'open' && canManage && (
              <>
                {q.kind === 'move_out' && (
                  <p class="mut small">
                    To accept, give notice on the tenant’s page with this date, then mark this done.
                  </p>
                )}
                <div class="row">
                  <button
                    type="button"
                    class="btn btn-small"
                    disabled={busy === q.id}
                    onClick={() => close(q, 'done')}
                  >
                    Done
                  </button>
                  <button
                    type="button"
                    class="btn btn-small btn-outline"
                    disabled={busy === q.id}
                    onClick={() => close(q, 'declined')}
                  >
                    Decline
                  </button>
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
