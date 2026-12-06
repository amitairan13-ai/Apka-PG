// Sends unexpected browser errors to the server, so the founder hears about a broken screen
// without anyone having to report it. Only the error itself and the screen's path (ids removed):
// never what was typed or shown. At most 5 different errors per page load.
const sent = new Set();
const NOISE = /ResizeObserver loop|^Script error\.?$|chrome-extension:|moz-extension:|safari-extension:/;

export function reportError(err) {
  try {
    const message = String(err?.message || err || '').slice(0, 900);
    const stack = String(err?.stack || '').slice(0, 8000);
    if (!message || NOISE.test(message) || NOISE.test(stack) || sent.has(message) || sent.size >= 5) return;
    sent.add(message);
    fetch('/api/client-errors', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        message: `${err?.name || 'Error'}: ${message}`,
        place: location.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, ':id').slice(0, 400),
        stack,
      }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Reporting must never cause a problem of its own.
  }
}

export function watchErrors() {
  addEventListener('error', (e) => {
    if (e.error || e.message) reportError(e.error || e.message);
  });
  addEventListener('unhandledrejection', (e) => reportError(e.reason));
}
