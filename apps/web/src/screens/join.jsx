// Joining a team from the WhatsApp invite link: see whose team it is, set your own password, done.
import { api } from '../api.js';
import { FormError, PasswordField, Submit, useForm } from '../forms.jsx';
import { Link, navigate } from '../router.jsx';
import { signedIn } from '../session.js';
import { useLoad } from '../useLoad.js';
import { LoadError, Loading } from './settings.jsx';

export function JoinPage({ token }) {
  const d = useLoad(`/invites/${token}`);
  const f = useForm({ password: '', again: '' });
  if (d.loading && !d.data) return <Loading />;
  if (d.status === 404)
    return (
      <>
        <h1 class="page-title" tabIndex={-1}>
          This link doesn’t work
        </h1>
        <p class="lead">Check that the whole link was copied, or ask the owner to send a new one.</p>
        <Link href="/signin" class="btn btn-outline">
          Go to sign in
        </Link>
      </>
    );
  if (d.error) return <LoadError error={d.error} onRetry={d.reload} />;
  const x = d.data;
  if (x.state !== 'open')
    return (
      <>
        <h1 class="page-title" tabIndex={-1}>
          {x.state === 'used' ? 'You’ve already joined' : 'This link can’t be used'}
        </h1>
        <p class="lead">{x.message}</p>
        <Link href="/signin" class="btn btn-outline">
          Go to sign in
        </Link>
      </>
    );
  const save = (v) => {
    if (v.password !== v.again)
      return Promise.resolve({
        ok: false,
        status: 400,
        error: null,
        fields: { again: 'The two passwords are different' },
      });
    return api('POST', `/invites/${token}/accept`, { password: v.password });
  };
  return (
    <>
      <p class="eyebrow">Hi {x.name.split(' ')[0]}</p>
      <h1 class="page-title" tabIndex={-1}>
        Join {x.business_name}
      </h1>
      <p class="lead">
        Set a password for your login. Next time, sign in with your mobile number ending in {x.mobile_end} and
        this password.
      </p>
      <form
        ref={f.formRef}
        class="form"
        noValidate
        onSubmit={f.submit(save, (profile) => {
          signedIn(profile);
          navigate('/', { replace: true });
        })}
      >
        <FormError error={f.formError} />
        <PasswordField
          label="Choose a password"
          value={f.values.password}
          onInput={f.set('password')}
          error={f.errors.password}
          autoComplete="new-password"
          hint="At least 8 characters"
        />
        <PasswordField
          label="Type it again"
          value={f.values.again}
          onInput={f.set('again')}
          error={f.errors.again}
          autoComplete="new-password"
        />
        <Submit busy={f.busy} busyText="Joining…">
          Join and sign in
        </Submit>
      </form>
    </>
  );
}
