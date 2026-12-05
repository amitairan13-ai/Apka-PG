// Form building blocks: visible labels, help text, the error right under its field, a submit
// button that can't be pressed twice, and the server's field messages mapped onto the fields.
import { useRef, useState } from 'preact/hooks';

export function useForm(initial) {
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const formRef = useRef(null);

  /** onInput handler for a field; typing clears that field's error (and any `alsoClears`). */
  const set =
    (name, alsoClears = name) =>
    (e) => {
      const v = e.currentTarget.type === 'checkbox' ? e.currentTarget.checked : e.currentTarget.value;
      setValues((old) => ({ ...old, [name]: v }));
      if (errors[name] || errors[alsoClears])
        setErrors((old) => ({ ...old, [name]: undefined, [alsoClears]: undefined }));
    };

  /** Runs `send(values)`; it must return an api() result. Shows errors and focuses the first bad field. */
  const submit = (send, onOk) => async (e) => {
    e?.preventDefault();
    if (busyRef.current) return; // double tap
    busyRef.current = true;
    setBusy(true);
    setFormError(null);
    const r = await send(values);
    busyRef.current = false;
    setBusy(false);
    if (r.ok) {
      setErrors({});
      onOk?.(r.data);
      return;
    }
    setErrors(r.fields || {});
    const hasFieldErrors = Object.keys(r.fields || {}).length > 0;
    setFormError(hasFieldErrors ? null : r.error);
    requestAnimationFrame(() => {
      const first = formRef.current?.querySelector('[aria-invalid="true"], .form-error');
      first?.focus?.();
    });
  };

  return { values, setValues, set, errors, formError, busy, submit, formRef };
}

let idSeq = 0;
const useId = (prefix) => {
  const ref = useRef(null);
  if (!ref.current) ref.current = `${prefix}-${++idSeq}`;
  return ref.current;
};

export function Field({ label, hint, error, children, optional }) {
  const id = useId('f');
  const describedBy = [hint && `${id}-hint`, error && `${id}-err`].filter(Boolean).join(' ') || undefined;
  const control = children({
    id,
    'aria-describedby': describedBy,
    'aria-invalid': error ? 'true' : undefined,
  });
  return (
    <div class={`field${error ? ' has-error' : ''}`}>
      <label for={id}>
        {label}
        {optional && <span class="opt"> (optional)</span>}
      </label>
      {hint && (
        <p class="hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {control}
      {error && (
        <p class="err" id={`${id}-err`}>
          {error}
        </p>
      )}
    </div>
  );
}

export function TextField({ label, hint, error, optional, value, onInput, ...rest }) {
  return (
    <Field label={label} hint={hint} error={error} optional={optional}>
      {(a) => <input class="input" value={value} onInput={onInput} {...a} {...rest} />}
    </Field>
  );
}

export function MobileField({ label = 'Mobile number', ...rest }) {
  return (
    <Field label={label} hint={rest.hint} error={rest.error} optional={rest.optional}>
      {(a) => (
        <div class="prefixed">
          <span class="prefix" aria-hidden="true">
            +91
          </span>
          <input
            class="input"
            type="tel"
            inputMode="numeric"
            autoComplete={rest.autoComplete || 'tel-national'}
            maxLength={16}
            placeholder="98765 43210"
            value={rest.value}
            onInput={rest.onInput}
            {...a}
          />
        </div>
      )}
    </Field>
  );
}

export function PasswordField({ label = 'Password', value, onInput, autoComplete, hint, error }) {
  const [show, setShow] = useState(false);
  return (
    <Field label={label} hint={hint} error={error}>
      {(a) => (
        <div class="pw">
          <input
            class="input"
            type={show ? 'text' : 'password'}
            autoComplete={autoComplete}
            value={value}
            onInput={onInput}
            maxLength={128}
            {...a}
          />
          <button
            type="button"
            class="pw-toggle"
            aria-pressed={show ? 'true' : 'false'}
            onClick={() => setShow(!show)}
          >
            {show ? 'Hide' : 'Show'}
          </button>
        </div>
      )}
    </Field>
  );
}

export function FormError({ error }) {
  if (!error) return null;
  return (
    <p class="form-error" role="alert" tabIndex={-1}>
      {error}
    </p>
  );
}

export function Submit({ busy, children, busyText = 'Saving…' }) {
  return (
    <button type="submit" class="btn btn-block" disabled={busy} aria-busy={busy ? 'true' : 'false'}>
      {busy ? busyText : children}
    </button>
  );
}

/** A destructive action asks "Are you sure?" inline before running. */
export function ConfirmButton({ children, confirmText, yes, onConfirm, tone = 'danger' }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!asking) {
    return (
      <button type="button" class={`btn btn-${tone}-outline`} onClick={() => setAsking(true)}>
        {children}
      </button>
    );
  }
  return (
    <div class="confirm" role="group" aria-label={confirmText}>
      <p>{confirmText}</p>
      <div class="row">
        <button
          type="button"
          class={`btn btn-${tone}`}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await onConfirm();
            setBusy(false);
            setAsking(false);
          }}
        >
          {busy ? 'Working…' : yes}
        </button>
        <button type="button" class="btn btn-ghost" onClick={() => setAsking(false)} disabled={busy}>
          Cancel
        </button>
      </div>
    </div>
  );
}
