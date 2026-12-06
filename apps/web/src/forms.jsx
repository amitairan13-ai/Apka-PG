// Form building blocks: visible labels, help text, the error right under its field, a submit
// button that can't be pressed twice, and the server's field messages mapped onto the fields.
import { useRef, useState } from 'preact/hooks';
import { Icon } from './icons.jsx';
import { AMENITIES } from './rooms.js';
import { detectCountry, flag } from './phone.js';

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

  /** Clears the messages of fields the screen filled in by itself (e.g. rent from the chosen bed). */
  const clearErrors = (...names) =>
    setErrors((old) => Object.fromEntries(Object.entries(old).filter(([k]) => !names.includes(k))));

  return { values, setValues, set, errors, formError, busy, submit, formRef, clearErrors };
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

/**
 * A mobile number from any country (tenants, their contacts, visitors, anyone's second number).
 * Indian by default (no +91 needed); a number starting with + or 00 is foreign, and its country is
 * shown as it is typed.
 */
export function PhoneField({ label = 'Mobile number', hint, ...rest }) {
  const found = detectCountry(rest.value);
  const foreign = found && found.country !== 'IN' && /^\s*(\+|00)/.test(rest.value || '');
  const shownHint = hint || 'Foreign number? Start with + and the country code';
  return (
    <Field label={label} hint={shownHint} error={rest.error} optional={rest.optional}>
      {(a) => (
        <>
          <div class="prefixed">
            <span class="prefix" aria-hidden="true">
              {foreign
                ? flag(found.country) || `+${found.code}`
                : /^\s*(\+|00)/.test(rest.value || '')
                  ? '+'
                  : '+91'}
            </span>
            <input
              class="input"
              type="tel"
              inputMode="tel"
              autoComplete={rest.autoComplete || 'off'}
              maxLength={24}
              placeholder="98765 43210"
              value={rest.value}
              onInput={rest.onInput}
              {...a}
            />
          </div>
          <p class="country-note" aria-live="polite">
            {foreign ? `${flag(found.country)} ${found.name} number`.trim() : ''}
          </p>
        </>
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

// ── Choice rows, selects and rupee amounts ──────────────────────────────
export function Segmented({ legend, name, value, options, onChange, error }) {
  return (
    <fieldset class={`field seg${error ? ' has-error' : ''}`}>
      <legend>{legend}</legend>
      <div class="seg-row">
        {options.map(([v, label]) => (
          <label key={String(v)} class="seg-opt">
            <input type="radio" name={name} checked={value === v} onChange={() => onChange(v)} />
            <span>{label}</span>
          </label>
        ))}
      </div>
      {error && <p class="err">{error}</p>}
    </fieldset>
  );
}

export function SelectField({ label, value, onChange, error, children, hint, optional }) {
  return (
    <Field label={label} error={error} hint={hint} optional={optional}>
      {(a) => (
        <select class="input" value={value} onChange={(e) => onChange(e.currentTarget.value)} {...a}>
          {children}
        </select>
      )}
    </Field>
  );
}

export function RupeeField({ label, value, onInput, error, hint, optional, disabled }) {
  return (
    <Field label={label} error={error} hint={hint} optional={optional}>
      {(a) => (
        <div class="prefixed">
          <span class="prefix" aria-hidden="true">
            ₹
          </span>
          <input
            class="input"
            inputMode="decimal"
            value={value}
            onInput={onInput}
            maxLength={14}
            disabled={disabled}
            {...a}
          />
        </div>
      )}
    </Field>
  );
}

/** Tick-boxes as buttons: one press adds or removes one amenity, only for this room (or rooms). */
export function AmenityPicker({ legend = 'In the room', value, onChange, error, names = AMENITIES, hint }) {
  const toggle = (k) => onChange(value.includes(k) ? value.filter((x) => x !== k) : [...value, k]);
  return (
    <fieldset class={`field${error ? ' has-error' : ''}`}>
      <legend>{legend}</legend>
      {hint && <p class="hint">{hint}</p>}
      <div class="quick">
        {Object.entries(names).map(([k, label]) => (
          <button
            key={k}
            type="button"
            class={`chip pick${value.includes(k) ? ' on' : ''}`}
            aria-pressed={value.includes(k) ? 'true' : 'false'}
            onClick={() => toggle(k)}
          >
            {value.includes(k) && <Icon name="check" size={16} />}
            {label}
          </button>
        ))}
      </div>
      {error && <p class="err">{error}</p>}
    </fieldset>
  );
}
