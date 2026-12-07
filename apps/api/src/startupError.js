// Turns a startup failure into one plain line for the host's log list (Railway and Render show the
// "msg" text and hide the JSON fields under it). Never includes the database address or password.

const HINTS = {
  ECONNREFUSED: 'Cannot reach the database. Check DATABASE_URL points at a running database.',
  ENOTFOUND: 'The database address in DATABASE_URL does not exist. Copy it again from the database service.',
  EAI_AGAIN: 'The database address in DATABASE_URL could not be looked up. Try the deploy again.',
  ETIMEDOUT: 'The database did not answer in time. Check DATABASE_URL and that the database is running.',
  ECONNRESET: 'The database closed the connection. If it needs SSL, set DATABASE_SSL=true.',
  '28P01': 'The database rejected the password in DATABASE_URL. Copy DATABASE_URL again from the database.',
  28000: 'The database refused this user. Copy DATABASE_URL again from the database.',
  '3D000': 'The database named in DATABASE_URL does not exist.',
  '57P03': 'The database is still starting up. Try the deploy again in a minute.',
};

// Hints found by the words in the message (SSL problems carry no error code).
const MESSAGE_HINTS = [
  [/does not support SSL/i, 'This database does not use SSL. Set DATABASE_SSL=false (or remove it).'],
  [
    /SSL off|SSL connection is required|requires SSL|no encryption/i,
    'This database needs SSL. Set DATABASE_SSL=true.',
  ],
  [/certificate/i, 'SSL certificate problem. Set DATABASE_SSL=true so the app accepts the host certificate.'],
];

/** "startup failed: <what happened>[ — <what to do>]" without secrets. */
export function startupMessage(err) {
  const inner = err?.cause ?? err;
  const code = inner?.code ?? err?.code ?? (Array.isArray(err?.errors) ? err.errors[0]?.code : undefined);
  // A failed connection to several addresses is an AggregateError whose own message is empty.
  let what = err?.message || inner?.message || (Array.isArray(err?.errors) && err.errors[0]?.message) || '';
  if (!what) what = String(code ?? err ?? 'unknown error');
  what = hideAddress(what);
  const hint = MESSAGE_HINTS.find(([re]) => re.test(what))?.[1] ?? HINTS[code];
  return `startup failed: ${what}${hint ? ` — ${hint}` : ''}`;
}

// postgres://user:password@host/db → postgres://***@host/db, wherever it appears.
const hideAddress = (s) => s.replace(/(postgres(?:ql)?:\/\/)[^@\s]*@/gi, '$1***@');
