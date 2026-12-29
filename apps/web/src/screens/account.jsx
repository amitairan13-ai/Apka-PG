// "Your account": who you are, change password, sign out here or everywhere.
import { api } from '../api.js';
import { useInstall } from '../install.js';
import { LanguagePicker } from '../language.jsx';
import { useState } from 'preact/hooks';
import { ConfirmButton, FormError, PasswordField, PhoneField, Submit, useForm } from '../forms.jsx';
import { formatPhone, phoneForInput } from '../phone.js';
import { signedIn, signOut, useSession } from '../session.js';
import { roleName } from '../team.js';
import { toast } from '../toast.jsx';

export const formatMobile = formatPhone;

export function Account() {
  const s = useSession();
  const u = s.profile.user;
  const f = useForm({ current_password: '', new_password: '' });
  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        Your account
      </h1>
      <dl class="facts">
        <div>
          <dt>Name</dt>
          <dd>{u.name}</dd>
        </div>
        <div>
          <dt>Mobile</dt>
          <dd>{formatMobile(u.mobile)}</dd>
        </div>
        <div>
          <dt>Role</dt>
          <dd>{u.role === 'none' ? 'No PG yet' : roleName(u.role)}</dd>
        </div>
        <div>
          <dt>Business</dt>
          <dd translate="no">{s.profile.account.business_name}</dd>
        </div>
      </dl>

      <section aria-labelledby="lang-h">
        <h2 id="lang-h">Language</h2>
        <p class="mut">Changes the words on this device only. Bills and receipts stay in English.</p>
        <LanguagePicker />
      </section>

      <AltMobile u={u} />

      <InstallApp />

      <h2>Change password</h2>
      <form
        ref={f.formRef}
        class="form"
        noValidate
        onSubmit={f.submit(
          (v) => api('POST', '/auth/change-password', v),
          (d) => {
            f.setValues({ current_password: '', new_password: '' });
            toast(
              d.other_sessions_ended
                ? `Password changed. Signed out on ${d.other_sessions_ended} other device(s).`
                : 'Password changed',
            );
          },
        )}
      >
        <FormError error={f.formError} />
        <PasswordField
          label="Current password"
          value={f.values.current_password}
          onInput={f.set('current_password')}
          error={f.errors.current_password}
          autoComplete="current-password"
        />
        <PasswordField
          label="New password"
          value={f.values.new_password}
          onInput={f.set('new_password')}
          error={f.errors.new_password}
          autoComplete="new-password"
          hint="At least 8 characters. Other phones will be signed out."
        />
        <Submit busy={f.busy}>Change password</Submit>
      </form>

      <h2>Sign out</h2>
      <div class="stack">
        <button type="button" class="btn btn-outline" onClick={() => signOut(false)}>
          Sign out on this device
        </button>
        <ConfirmButton
          confirmText="Sign out on every phone and computer, including this one?"
          yes="Yes, sign out everywhere"
          onConfirm={async () => {
            const r = await signOut(true);
            if (!r.ok && r.status !== 401) toast(r.error, { tone: 'bad' });
          }}
        >
          Sign out on all devices
        </ConfirmButton>
      </div>
    </>
  );
}

/** Phone: adds Apka PG to the home screen. Computer (Chrome/Edge): an app with its own window. */
function InstallApp() {
  const i = useInstall();
  if (i.installed) return null;
  return (
    <section aria-labelledby="install-h">
      <h2 id="install-h">Install the app</h2>
      {i.can ? (
        <>
          <p class="mut">Opens straight from your home screen or desktop, full screen, and starts faster.</p>
          <button
            type="button"
            class="btn"
            onClick={async () => {
              if (await i.install()) toast('Apka PG installed');
            }}
          >
            Install Apka PG
          </button>
        </>
      ) : (
        <p class="mut">
          Android: in Chrome, tap ⋮ → Add to Home screen. iPhone: in Safari, tap Share → Add to Home Screen.
          Computer: in Chrome or Edge, click the install icon at the right of the address bar.
        </p>
      )}
    </section>
  );
}

/** A second number to be reached on. Signing in always uses the main number. */
function AltMobile({ u }) {
  const [open, setOpen] = useState(false);
  const f = useForm({ alt_mobile: phoneForInput(u.alt_mobile) });
  if (!open)
    return (
      <section aria-labelledby="alt-h">
        <h2 id="alt-h">Second number</h2>
        <p>{u.alt_mobile ? formatPhone(u.alt_mobile) : 'None added. Useful if your main phone is off.'}</p>
        <button
          type="button"
          class="btn btn-outline btn-small"
          onClick={() => {
            f.setValues({ alt_mobile: phoneForInput(u.alt_mobile) });
            setOpen(true);
          }}
        >
          {u.alt_mobile ? 'Change second number' : 'Add a second number'}
        </button>
      </section>
    );
  return (
    <section aria-labelledby="alt-h">
      <h2 id="alt-h">Second number</h2>
      <form
        ref={f.formRef}
        class="form"
        noValidate
        onSubmit={f.submit(
          (v) => api('PATCH', '/auth/me', v),
          (profile) => {
            signedIn(profile);
            setOpen(false);
            toast(profile.user.alt_mobile ? 'Second number saved' : 'Second number removed');
          },
        )}
      >
        <FormError error={f.formError} />
        <PhoneField
          label="Second number"
          optional
          value={f.values.alt_mobile}
          onInput={f.set('alt_mobile')}
          error={f.errors.alt_mobile}
          hint="For calling you only; you still sign in with your main number. Foreign number? Start with +"
        />
        <div class="row">
          <Submit busy={f.busy}>Save</Submit>
          <button type="button" class="btn btn-ghost" onClick={() => setOpen(false)}>
            Cancel
          </button>
        </div>
      </form>
    </section>
  );
}
