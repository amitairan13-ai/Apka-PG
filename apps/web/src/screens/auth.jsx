// Sign in and sign up. Shown when nobody is signed in on this device.
import { api } from '../api.js';
import { FormError, MobileField, PasswordField, Submit, TextField, useForm } from '../forms.jsx';
import { Link, navigate } from '../router.jsx';
import { signedIn } from '../session.js';

export function SignIn() {
  const f = useForm({ mobile: '', password: '' });
  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        Sign in
      </h1>
      <p class="lead">Welcome back. Owners and staff sign in here.</p>
      <form
        ref={f.formRef}
        class="form"
        noValidate
        onSubmit={f.submit((v) => api('POST', '/auth/login', v), signedIn)}
      >
        <FormError error={f.formError} />
        <MobileField
          value={f.values.mobile}
          onInput={f.set('mobile')}
          error={f.errors.mobile}
          autoComplete="username"
        />
        <PasswordField
          value={f.values.password}
          onInput={f.set('password')}
          error={f.errors.password}
          autoComplete="current-password"
        />
        <Submit busy={f.busy} busyText="Signing in…">
          Sign in
        </Submit>
      </form>
      <p class="auth-switch">
        New to Apka PG? <Link href="/signup">Create your account</Link>
      </p>
      <p class="mut small">
        Forgot your password? Staff: ask your PG owner. Owners: contact Apka PG support.
      </p>
    </>
  );
}

export function SignUp() {
  const f = useForm({ name: '', mobile: '', password: '', pg_name: '', city: '' });
  return (
    <>
      <h1 class="page-title" tabIndex={-1}>
        Create your account
      </h1>
      <p class="lead">
        For PG and hostel owners. Takes a minute — you can add more PGs and your staff later.
      </p>
      <form
        ref={f.formRef}
        class="form"
        noValidate
        onSubmit={f.submit(
          (v) => api('POST', '/auth/signup', v),
          (data) => {
            signedIn(data);
            // Next: "What does your PG offer?" (can be skipped).
            navigate('/welcome', { replace: true });
          },
        )}
      >
        <FormError error={f.formError} />
        <TextField
          label="Your name"
          value={f.values.name}
          onInput={f.set('name')}
          error={f.errors.name}
          autoComplete="name"
          maxLength={80}
        />
        <MobileField
          value={f.values.mobile}
          onInput={f.set('mobile')}
          error={f.errors.mobile}
          autoComplete="username"
          hint="You’ll sign in with this number"
        />
        <PasswordField
          value={f.values.password}
          onInput={f.set('password')}
          error={f.errors.password}
          autoComplete="new-password"
          hint="At least 8 characters"
        />
        <TextField
          label="Your PG’s name"
          value={f.values.pg_name}
          onInput={f.set('pg_name')}
          error={f.errors.pg_name}
          maxLength={120}
          placeholder="Shanti PG for Boys"
        />
        <TextField
          label="City"
          optional
          value={f.values.city}
          onInput={f.set('city')}
          error={f.errors.city}
          autoComplete="address-level2"
          maxLength={60}
        />
        <Submit busy={f.busy} busyText="Creating account…">
          Create account
        </Submit>
      </form>
      <p class="auth-switch">
        Already have an account? <Link href="/signin">Sign in</Link>
      </p>
    </>
  );
}
