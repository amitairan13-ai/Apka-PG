// The only way screens talk to the server. Always returns { ok, status, data, error } and never
// throws, so a slow network or a server hiccup can't break a screen.
const TIMEOUT_MS = 15_000;

export async function api(method, path, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
      credentials: 'same-origin',
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (res.ok) return { ok: true, status: res.status, data, error: null };
    return {
      ok: false,
      status: res.status,
      data,
      error: (data && data.error) || `The server answered ${res.status}. Please try again.`,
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
    };
  } finally {
    clearTimeout(timer);
  }
}
