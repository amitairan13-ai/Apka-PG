// One JSON line per log entry (Render's log viewer searches these well).
// Secrets never go to logs: keys that look sensitive are masked.
const SENSITIVE = /pass(word)?|secret|token|authorization|cookie|otp|pin|aadhaar|id_number/i;

function scrub(value, depth = 0) {
  if (value === null || typeof value !== 'object' || depth > 4) return value;
  if (value instanceof Error)
    return { name: value.name, message: value.message, code: value.code, stack: value.stack };
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => scrub(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = SENSITIVE.test(k) ? '[hidden]' : scrub(v, depth + 1);
  return out;
}

export function createLogger({ silent = false, write = (line) => process.stdout.write(line + '\n') } = {}) {
  const log = (level) => (msg, fields) => {
    if (silent) return;
    try {
      write(JSON.stringify({ t: new Date().toISOString(), level, msg, ...scrub(fields || {}) }));
    } catch (_) {
      // Logging must never crash the app (e.g. a circular object).
      write(JSON.stringify({ t: new Date().toISOString(), level, msg, note: 'fields not loggable' }));
    }
  };
  return { info: log('info'), warn: log('warn'), error: log('error') };
}
