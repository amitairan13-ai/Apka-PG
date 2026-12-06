-- 0013 — Problems: every unexpected server or browser error, grouped (the same error happening again
-- adds to its count). The founder sees them in the founder panel and gets an alert when one is new.
-- Never holds tenant data: messages are cut short and long numbers and e-mail addresses removed.

CREATE TABLE app_errors (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fingerprint  TEXT NOT NULL UNIQUE CHECK (length(fingerprint) = 64),
  source       TEXT NOT NULL CHECK (source IN ('server', 'browser')),
  message      TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 500),
  place        TEXT NOT NULL DEFAULT '' CHECK (length(place) <= 200),
  stack        TEXT NOT NULL DEFAULT '' CHECK (length(stack) <= 4000),
  count        INTEGER NOT NULL DEFAULT 1 CHECK (count >= 1),
  first_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  alerted_at   TIMESTAMPTZ,
  fixed_at     TIMESTAMPTZ
);
CREATE INDEX app_errors_recent ON app_errors (last_at DESC);
