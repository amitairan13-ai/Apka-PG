// "Your account": who you are, change password, sign out here or everywhere.
import { api } from '../api.js';
import { useInstall } from '../install.js';
import { ConfirmButton, FormError, PasswordField, Submit, useForm } from '../forms.jsx';
import { signOut, useSession } from '../session.js';
import { toast } from '../toast.jsx';

const ROLE = { owner: 'Owner', manager: 'Manager', caretaker: 'Caretaker' };

export const formatMobile = (m) => (m ? `+91 ${m.slice(3, 8)} ${m.slice(8)}` : '');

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
          <dd>{ROLE[u.role]}</dd>
        </div>
        <div>
          <dt>Business</dt>
          <dd>{s.profile.account.business_name}</dd>
        </div>
      </dl>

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
