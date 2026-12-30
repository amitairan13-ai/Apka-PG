// Settings → Team & access (brief Part 1 A): who else uses the app, in which PGs, doing what.
// Each person gets a role per PG; a role is only a preset of switches that can be changed.
// The server checks everything again; what's hidden here is only to keep the screen simple.
import { useState } from 'preact/hooks';
import { api } from '../api.js';
import {
  ConfirmButton,
  FormError,
  MobileField,
  PasswordField,
  PhoneField,
  Segmented,
  Submit,
  TextField,
  useForm,
} from '../forms.jsx';
import { message } from '../i18n.js';
import { Icon } from '../icons.jsx';
import { Link, navigate } from '../router.jsx';
import { can, useSession } from '../session.js';
import { toast } from '../toast.jsx';
import { useLoad } from '../useLoad.js';
import { dependents, PRESETS, ROLE_INFO, roleFor, roleName, SWITCH_GROUPS, withNeeds } from '../team.js';
import { formatMobile } from './account.jsx';
import { phoneForInput } from '../phone.js';
import { BackLink, lastActive, LoadError, Loading, NotFoundInline, OwnerOnly } from './settings.jsx';

const STATUS = {
  active: null,
  invited: ['Invite sent', ''],
  invite_expired: ['Link expired', 'tag-bad'],
  off: ['Switched off', 'tag-bad'],
};

const when = (iso) =>
  new Date(iso).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });

export function TeamList() {
  const s = useSession();
  const d = useLoad(can(s, 'team.manage') ? '/staff?full=1' : null);
  if (!can(s, 'team.manage')) return <OwnerOnly title="Team & access" />;
  const pgName = (id) =>
    id === 'all' ? 'All PGs' : s.profile.properties.find((p) => p.id === id)?.name || 'A PG';
  return (
    <>
      <BackLink href="/settings" label="Settings" />
      <div class="section-head">
        <h1 class="page-title" tabIndex={-1}>
          Team &amp; access
        </h1>
        <Link href="/settings/team/new" class="btn btn-small">
          Add person
        </Link>
      </div>
      <p class="lead">
        Give your manager, caretaker or partner their own login, and choose what each one can see and do in
        each PG.
      </p>
      {d.loading && !d.data ? (
        <Loading />
      ) : d.error ? (
        <LoadError error={d.error} onRetry={d.reload} />
      ) : (
        <ul class="menu-list team-list">
          <li>
            <div class="team-row">
              <span class="avatar small" aria-hidden="true">
                <Icon name="shield" size={18} />
              </span>
              <span class="two-line">
                <b>
                  {d.data.owner.name} <span class="tag tag-ok">Primary owner</span>
                </b>
                <small class="mut">Everything in every PG. Can’t be switched off or changed.</small>
              </span>
            </div>
          </li>
          {d.data.people.map((u) => (
            <li key={u.id}>
              <Link href={`/settings/team/${u.id}`}>
                <Icon name="users" />
                <span class="two-line">
                  <b>
                    {u.name}{' '}
                    {STATUS[u.status] && (
                      <span class={`tag ${STATUS[u.status][1]}`}>{STATUS[u.status][0]}</span>
                    )}
                  </b>
                  <small class="mut">
                    {u.access.map((a) => `${roleName(a.role)} · ${pgName(a.property_id)}`).join(' — ') ||
                      'No PG'}
                    {u.other_pgs > 0 && ` (+${u.other_pgs} other PG${u.other_pgs > 1 ? 's' : ''})`}
                  </small>
                  <small class="mut">
                    {u.status === 'invited'
                      ? `Link works until ${when(u.invite_expires_at)}`
                      : u.status === 'active'
                        ? lastActive(u.last_active_at)
                        : ''}
                  </small>
                </span>
                <Icon name="chevron" size={18} class="chev" />
              </Link>
            </li>
          ))}
          {d.data.people.length === 0 && (
            <li>
              <p class="empty">
                Nobody else yet. Tap <b>Add person</b> to give your manager or caretaker their own login.
              </p>
            </li>
          )}
        </ul>
      )}
    </>
  );
}

// ── One person's access in each PG ─────────────────────────────────────────
// value: { all: boolean, rows: { [pgId]: { role, permissions } } }
function AccessEditor({ s, value, onChange, manages, canMakeAdmin, error }) {
  const [open, setOpen] = useState(null);
  const pgs = s.profile.properties.filter(
    (p) => !p.archived && (manages === 'all' || manages.includes(p.id)),
  );
  const set = (id, row) => {
    const rows = { ...value.rows };
    if (row) rows[id] = row;
    else delete rows[id];
    onChange({ ...value, rows });
  };
  const roles = canMakeAdmin
    ? ['admin', 'manager', 'caretaker', 'custom']
    : ['manager', 'caretaker', 'custom'];
  return (
    <fieldset class="access" aria-describedby={error ? 'access-err' : undefined}>
      <legend>Which PGs, and what they can do there</legend>
      {error && (
        <p class="err" id="access-err">
          {error}
        </p>
      )}
      {canMakeAdmin && (
        <label class="check big-check">
          <input
            type="checkbox"
            checked={value.all}
            onChange={(e) => onChange({ ...value, all: e.currentTarget.checked })}
          />
          <span>
            <b>Admin of all PGs, including ones added later</b>
            <small class="mut">
              For a partner or family member. They can do everything except billing your account and making
              other admins.
            </small>
          </span>
        </label>
      )}
      {!value.all &&
        pgs.map((p) => {
          const row = value.rows[p.id];
          return (
            <div class={`access-pg${row ? ' on' : ''}`} key={p.id} role="group" aria-label={p.name}>
              <label class="check">
                <input
                  type="checkbox"
                  checked={Boolean(row)}
                  onChange={(e) =>
                    set(
                      p.id,
                      e.currentTarget.checked ? { role: 'caretaker', permissions: PRESETS.caretaker } : null,
                    )
                  }
                />
                <span>
                  <b translate="no">{p.name}</b>
                </span>
              </label>
              {row && (
                <>
                  <div class="role-chips" role="radiogroup" aria-label={`Role in ${p.name}`}>
                    {roles.map((r) => (
                      <button
                        type="button"
                        key={r}
                        role="radio"
                        aria-checked={row.role === r}
                        class={`chip pick${row.role === r ? ' on' : ''}`}
                        onClick={() =>
                          set(p.id, {
                            role: r,
                            permissions: r === 'custom' ? row.permissions : PRESETS[r] || row.permissions,
                          })
                        }
                      >
                        {ROLE_INFO[r][0]}
                      </button>
                    ))}
                  </div>
                  <p class="mut small">{ROLE_INFO[row.role][1]}</p>
                  {row.role !== 'admin' && (
                    <button
                      type="button"
                      class="link-btn"
                      aria-expanded={open === p.id}
                      onClick={() => setOpen(open === p.id ? null : p.id)}
                    >
                      {open === p.id
                        ? 'Hide the switches'
                        : `Change what they can do (${row.permissions.length} on)`}
                    </button>
                  )}
                  {open === p.id && row.role !== 'admin' && (
                    <Switches
                      pgName={p.name}
                      value={row.permissions}
                      allowed={p.permissions}
                      onChange={(perms) => set(p.id, { role: roleFor('custom', perms), permissions: perms })}
                    />
                  )}
                </>
              )}
            </div>
          );
        })}
    </fieldset>
  );
}

function Switches({ pgName, value, allowed, onChange }) {
  return (
    <div class="switches">
      {SWITCH_GROUPS.map((g) => (
        <fieldset key={g.group} class="switch-group">
          <legend>{g.group}</legend>
          {g.items.map(([k, label]) => {
            const on = value.includes(k);
            const mine = allowed.includes(k);
            return (
              <label class="switch-row" key={k}>
                <input
                  type="checkbox"
                  role="switch"
                  checked={on}
                  disabled={!mine && !on}
                  onChange={(e) => {
                    if (e.currentTarget.checked) onChange(withNeeds([...value, k]));
                    else {
                      const drop = new Set([k, ...dependents(k)]);
                      onChange(value.filter((x) => !drop.has(x)));
                    }
                  }}
                  aria-label={`${label} in ${pgName}`}
                />
                <span>
                  {label}
                  {!mine && !on && <small class="mut"> (you don’t have this yourself)</small>}
                </span>
              </label>
            );
          })}
        </fieldset>
      ))}
    </div>
  );
}

const toRows = (v) =>
  v.all
    ? [{ property_id: 'all', role: 'admin' }]
    : Object.entries(v.rows).map(([property_id, r]) => ({
        property_id,
        role: r.role,
        ...(r.role === 'admin' ? {} : { permissions: r.permissions }),
      }));

const fromAccess = (access) => ({
  all: access.some((a) => a.property_id === 'all'),
  rows: Object.fromEntries(
    access
      .filter((a) => a.property_id !== 'all')
      .map((a) => [a.property_id, { role: a.role, permissions: a.permissions }]),
  ),
});

/** After adding someone (or a new link): send the link on WhatsApp, or copy it. */
function InviteShare({ name, mobile, invite, business }) {
  const url = `${window.location.origin}${invite.path}`;
  const text =
    `Hi ${name.split(' ')[0]}, you’re invited to ${business} on Apka PG. ` +
    `Open this link to set your password (it works once, for 48 hours): ${url}`;
  const wa = `https://wa.me/${mobile.replace(/^\+/, '')}?text=${encodeURIComponent(message(text))}`;
  const [copied, setCopied] = useState(false);
  return (
    <div class="invite-box" role="status">
      <h2>Send the invite to {name.split(' ')[0]}</h2>
      <p class="mut">
        The link works once, until {when(invite.expires_at)}. They open it, set their own password, and see
        only the PGs you chose.
      </p>
      <div class="row">
        <a class="btn" href={wa} target="_blank" rel="noopener noreferrer">
          Send on WhatsApp
        </a>
        <button
          type="button"
          class="btn btn-outline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url);
              setCopied(true);
            } catch {
              window.prompt('Copy this link', url);
            }
          }}
        >
          {copied ? 'Link copied' : 'Copy link'}
        </button>
      </div>
    </div>
  );
}

export function PersonForm({ id }) {
  const s = useSession();
  const team = useLoad(can(s, 'team.manage') ? '/staff?full=1' : null, { fresh: true });
  const one = useLoad(can(s, 'team.manage') && id ? `/staff/${id}` : null, { fresh: true });
  if (!can(s, 'team.manage')) return <OwnerOnly title="Team & access" />;
  if (team.loading && !team.data) return <Loading />;
  if (team.error) return <LoadError error={team.error} onRetry={team.reload} />;
  if (!id) return <PersonAdd s={s} team={team.data} />;
  if (one.loading && !one.data) return <Loading />;
  if (one.status === 404) return <NotFoundInline what="Person" back="/settings/team" />;
  if (one.error) return <LoadError error={one.error} onRetry={one.reload} />;
  return <PersonEdit key={one.data.id} s={s} team={team.data} u={one.data} reload={one.reload} />;
}

function PersonAdd({ s, team }) {
  // Start with the PG you're working in, as a caretaker (the most common case).
  const here = s.profile.properties.find((p) => p.id === s.propertyId && !p.archived);
  const start = here && (team.manages === 'all' || team.manages.includes(here.id)) ? here.id : null;
  const f = useForm({
    name: '',
    mobile: '',
    alt_mobile: '',
    how: 'invite',
    password: '',
    access: {
      all: false,
      rows: start ? { [start]: { role: 'caretaker', permissions: PRESETS.caretaker } } : {},
    },
  });
  const [made, setMade] = useState(null);
  if (made)
    return (
      <>
        <BackLink href="/settings/team" label="Team & access" />
        <h1 class="page-title" tabIndex={-1}>
          {made.name} added
        </h1>
        <InviteShare
          name={made.name}
          mobile={made.mobile}
          invite={made.invite}
          business={s.profile.account.business_name}
        />
        <p>
          <Link href="/settings/team">Back to Team &amp; access</Link>
        </p>
      </>
    );
  const save = (v) => {
    const access = toRows(v.access);
    if (!access.length)
      return Promise.resolve({
        ok: false,
        status: 400,
        error: null,
        fields: { access: 'Choose at least one PG' },
      });
    return api('POST', '/staff', {
      name: v.name,
      mobile: v.mobile,
      ...(v.alt_mobile.trim() ? { alt_mobile: v.alt_mobile } : {}),
      access,
      ...(v.how === 'password' ? { password: v.password } : {}),
    });
  };
  return (
    <>
      <BackLink href="/settings/team" label="Team & access" />
      <h1 class="page-title" tabIndex={-1}>
        Add a person
      </h1>
      <form
        ref={f.formRef}
        class="form"
        noValidate
        onSubmit={f.submit(save, (data) => {
          toast(`${data.name} added`);
          if (data.invite) setMade(data);
          else navigate('/settings/team');
        })}
      >
        <FormError error={f.formError} />
        <TextField
          label="Name"
          value={f.values.name}
          onInput={f.set('name')}
          error={f.errors.name}
          maxLength={80}
        />
        <MobileField
          value={f.values.mobile}
          onInput={f.set('mobile')}
          error={f.errors.mobile}
          hint="They sign in with this number"
        />
        <PhoneField
          label="Second number"
          optional
          value={f.values.alt_mobile}
          onInput={f.set('alt_mobile')}
          error={f.errors.alt_mobile}
          hint="Another number to call them on. Foreign number? Start with +"
        />
        <AccessEditor
          s={s}
          value={f.values.access}
          onChange={(access) => f.setValues((o) => ({ ...o, access }))}
          manages={team.manages}
          canMakeAdmin={team.can_make_admin}
          error={f.errors.access || f.errors['access.0'] || f.errors.role}
        />
        <Segmented
          legend="How will they sign in?"
          name="how"
          value={f.values.how}
          onChange={(how) => f.setValues((o) => ({ ...o, how }))}
          options={[
            ['invite', 'Send them a link on WhatsApp'],
            ['password', 'I’ll set a password now'],
          ]}
        />
        {f.values.how === 'password' && (
          <PasswordField
            label="Their password"
            value={f.values.password}
            onInput={f.set('password')}
            error={f.errors.password}
            autoComplete="new-password"
            hint="At least 8 characters. Tell them in person; they can change it later."
          />
        )}
        <Submit busy={f.busy}>
          {f.values.how === 'invite' ? 'Add and get the invite link' : 'Add person'}
        </Submit>
      </form>
    </>
  );
}

function PersonEdit({ s, team, u, reload }) {
  const f = useForm({ name: u.name, alt_mobile: phoneForInput(u.alt_mobile), access: fromAccess(u.access) });
  const [invite, setInvite] = useState(null);
  const pw = useForm({ new_password: '' });
  const act = async (method, path, body, done) => {
    const r = await api(method, path, body);
    if (!r.ok) return toast(r.error, { tone: 'bad', ms: 6000 });
    await reload();
    done?.(r.data);
  };
  const save = (v) => {
    const body = {};
    if (u.fully_editable && v.name !== u.name) body.name = v.name;
    if (u.fully_editable && v.alt_mobile !== phoneForInput(u.alt_mobile)) body.alt_mobile = v.alt_mobile;
    body.access = toRows(v.access);
    return api('PATCH', `/staff/${u.id}`, body);
  };
  return (
    <>
      <BackLink href="/settings/team" label="Team & access" />
      <h1 class="page-title" tabIndex={-1}>
        {u.name}
      </h1>
      <p class="lead">
        {formatMobile(u.mobile)}
        {u.alt_mobile && ` · also ${formatMobile(u.alt_mobile)}`}
        {STATUS[u.status] && (
          <>
            {' '}
            <span class={`tag ${STATUS[u.status][1]}`}>{STATUS[u.status][0]}</span>
          </>
        )}
      </p>
      {!u.editable ? (
        <p class="note">Only the owner can change this person’s access.</p>
      ) : (
        <form
          ref={f.formRef}
          class="form"
          noValidate
          onSubmit={f.submit(save, async () => {
            await reload();
            toast('Saved. Access changes apply at their next tap.');
          })}
        >
          <FormError error={f.formError} />
          {u.fully_editable && (
            <TextField
              label="Name"
              value={f.values.name}
              onInput={f.set('name')}
              error={f.errors.name}
              maxLength={80}
            />
          )}
          {u.fully_editable && (
            <PhoneField
              label="Second number"
              optional
              value={f.values.alt_mobile}
              onInput={f.set('alt_mobile')}
              error={f.errors.alt_mobile}
              hint="Another number to call them on. Foreign number? Start with +"
            />
          )}
          <AccessEditor
            s={s}
            value={f.values.access}
            onChange={(access) => f.setValues((o) => ({ ...o, access }))}
            manages={team.manages}
            canMakeAdmin={team.can_make_admin}
            error={f.errors.access || f.errors['access.0']}
          />
          {u.other_pgs > 0 && (
            <p class="mut small">
              They also work in {u.other_pgs} PG{u.other_pgs > 1 ? 's' : ''} you don’t manage. That access
              stays as it is.
            </p>
          )}
          <Submit busy={f.busy}>Save access</Submit>
        </form>
      )}

      {invite && (
        <InviteShare
          name={u.name}
          mobile={u.mobile}
          invite={invite}
          business={s.profile.account.business_name}
        />
      )}

      {u.fully_editable && (
        <section aria-labelledby="signin-h">
          <h2 id="signin-h">Sign-in</h2>
          {u.active && (
            <div class="row">
              <button
                type="button"
                class="btn btn-outline"
                onClick={() => act('POST', `/staff/${u.id}/invite`, undefined, (d) => setInvite(d.invite))}
              >
                {u.status === 'active' ? 'Send a link to set a new password' : 'Send a new invite link'}
              </button>
              {(u.status === 'invited' || u.status === 'invite_expired') && (
                <ConfirmButton
                  confirmText={`Cancel ${u.name}’s invite? The link stops working${u.last_login_at ? '' : ' and their login is switched off'}.`}
                  yes="Cancel invite"
                  onConfirm={() =>
                    act('POST', `/staff/${u.id}/invite/cancel`, undefined, () => toast('Invite cancelled'))
                  }
                >
                  Cancel invite
                </ConfirmButton>
              )}
            </div>
          )}
          {u.active && u.status === 'active' && (
            <form
              class="form compact"
              noValidate
              onSubmit={pw.submit(
                (v) => api('POST', `/staff/${u.id}/reset-password`, v),
                () => {
                  pw.setValues({ new_password: '' });
                  toast('Password changed. They are signed out everywhere.');
                },
              )}
            >
              <FormError error={pw.formError} />
              <PasswordField
                label="Set a new password for them"
                value={pw.values.new_password}
                onInput={pw.set('new_password')}
                error={pw.errors.new_password}
                autoComplete="new-password"
              />
              <Submit busy={pw.busy}>Change password</Submit>
            </form>
          )}
        </section>
      )}

      {u.fully_editable && (
        <section class="danger-zone" aria-labelledby="off-h">
          <h2 id="off-h">{u.active ? 'Switch off' : 'Switched off'}</h2>
          {u.active ? (
            <>
              <p class="mut">
                They are signed out on every phone at once and can’t sign in. Nothing they did is lost:
                receipts keep their name. You can switch them on again later.
              </p>
              <ConfirmButton
                confirmText={`Switch off ${u.name}? They are signed out everywhere right now.`}
                yes="Switch off"
                onConfirm={() =>
                  act('PATCH', `/staff/${u.id}`, { active: false }, () => toast(`${u.name} switched off`))
                }
              >
                Switch off {u.name}
              </ConfirmButton>
            </>
          ) : (
            <button
              type="button"
              class="btn btn-outline"
              onClick={() =>
                act('PATCH', `/staff/${u.id}`, { active: true }, () => toast(`${u.name} switched on`))
              }
            >
              Switch {u.name} on again
            </button>
          )}
        </section>
      )}
    </>
  );
}
