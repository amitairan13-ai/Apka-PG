// The only way screens talk to the server. Always returns { ok, status, data, error, fields } and
// never throws, so a slow network or a server hiccup can't break a screen.
// If the server says "signed out" (401), the whole app goes back to the sign-in screen.
const TIMEOUT_MS = 15_000;
const signedOutListeners = new Set();

// Screens seen a moment ago, kept in memory only (never on disk), so going back shows them at once
// while a fresh copy loads. Every change (any save, sign-in, sign-out) forgets them all, so an old
// figure is never shown after something changed.
const MAX_REMEMBERED = 60;
const MAX_AGE_MS = 5 * 60_000;
const remembered = new Map();
export function rememberedGet(path) {
  const hit = remembered.get(path);
  if (!hit || Date.now() - hit.at > MAX_AGE_MS) return null;
  return hit.data;
}
// Bumped by every change: an answer that set off before a change is never remembered.
let generation = 0;
export const currentGeneration = () => generation;
export function remember(path, data, gen) {
  if (gen !== generation) return;
  remembered.delete(path);
  remembered.set(path, { data, at: Date.now() });
  if (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value);
}
export const forgetAll = () => {
  generation++;
  remembered.clear();
};
export const onSignedOut = (fn) => (signedOutListeners.add(fn), () => signedOutListeners.delete(fn));

/** Server field errors ("body.mobile") → { mobile: 'message' } for showing next to each field. */
function fieldErrors(data) {
  const out = {};
  for (const f of data?.details?.fields || []) {
    const full = String(f.field).replace(/^(body|query|params)\./, '');
    const key = full.split('.')[0];
    out[key] ??= f.message;
    // Inside a list ("rooms.2.sharing") the full name says which row, for screens that show rows.
    if (full !== key) out[full] ??= f.message;
  }
  return out;
}

export async function api(method, path, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  const changes = method !== 'GET' && method !== 'HEAD';
  if (changes) forgetAll(); // whatever happens next, saved screens may now be out of date
  try {
    return await send(method, path, body, ctrl, changes);
  } finally {
    clearTimeout(timer);
    // Again once the change is done: a screen loaded while it was being saved may hold the old
    // figures, and must not be remembered.
    if (changes) forgetAll();
  }
}

async function send(method, path, body, ctrl, changes) {
  try {
    const res = await fetch(`/api${path}`, {
      method,
      headers: changes ? { 'Content-Type': 'application/json' } : {},
      body: changes ? JSON.stringify(body ?? {}) : undefined,
      signal: ctrl.signal,
      credentials: 'same-origin',
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (res.ok) return { ok: true, status: res.status, data, error: null, fields: {} };
    if (res.status === 401) forgetAll();
    // The founder panel and invite links have their own sign-in: their 401s don't sign the app out.
    if (res.status === 401 && !/^\/(auth\/(login|signup|me|logout)|founder\/|invites\/)/.test(path)) {
      signedOutListeners.forEach((fn) => fn());
    }
    return {
      ok: false,
      status: res.status,
      data,
      error: (data && data.error) || `Something went wrong (${res.status}). Please try again.`,
      fields: fieldErrors(data),
    };
  } catch (err) {
    const timedOut = err && err.name === 'AbortError';
    return {
      ok: false,
      status: 0,
      data: null,
      error: timedOut
        ? 'The server took too long. Check your internet and try again.'
        : 'No connection to the server.',
      fields: {},
    };
  }
}
