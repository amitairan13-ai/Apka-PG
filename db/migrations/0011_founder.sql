-- 0011 — The founder panel (Apka PG's own team, not a customer): every customer account, its plan
-- and a 30-day free trial. Founders have their own logins and sessions, kept apart from customers'.

ALTER TABLE accounts
  ADD COLUMN plan TEXT NOT NULL DEFAULT 'trial' CHECK (plan IN ('trial', 'paying', 'paused')),
  ADD COLUMN trial_ends_at TIMESTAMPTZ,
  ADD COLUMN plan_changed_at TIMESTAMPTZ,
  ADD COLUMN founder_note TEXT NOT NULL DEFAULT '' CHECK (length(founder_note) <= 2000);
UPDATE accounts SET trial_ends_at = created_at + interval '30 days';
ALTER TABLE accounts
  ALTER COLUMN trial_ends_at SET NOT NULL,
  ALTER COLUMN trial_ends_at SET DEFAULT now() + interval '30 days';

CREATE TABLE founders (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  mobile        TEXT NOT NULL UNIQUE CHECK (mobile ~ '^\+91[6-9][0-9]{9}$'),
  password_hash TEXT NOT NULL CHECK (password_hash LIKE 'scrypt$%'),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE founder_sessions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash   TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  founder_id   UUID NOT NULL REFERENCES founders (id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  revoked_at   TIMESTAMPTZ
);
CREATE INDEX founder_sessions_founder ON founder_sessions (founder_id) WHERE revoked_at IS NULL;

-- What a founder changed, kept for ever (same rule as the customers' activity log).
CREATE TABLE founder_log (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  founder_id UUID NOT NULL REFERENCES founders (id),
  account_id UUID REFERENCES accounts (id),
  action     TEXT NOT NULL CHECK (length(action) BETWEEN 1 AND 100),
  detail     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX founder_log_account ON founder_log (account_id, id DESC);
CREATE TRIGGER founder_log_append_only BEFORE UPDATE OR DELETE ON founder_log
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER founder_log_no_truncate BEFORE TRUNCATE ON founder_log
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

ALTER TABLE login_attempts DROP CONSTRAINT login_attempts_kind_check;
ALTER TABLE login_attempts ADD CONSTRAINT login_attempts_kind_check
  CHECK (kind IN ('login', 'signup', 'founder', 'invite'));
