-- 0002 — Owners' accounts, users (owner / manager / caretaker), PGs, staff access, sign-in sessions.
-- Data isolation is enforced by the database itself: a staff member can only be linked to a PG
-- of the same account (composite foreign keys), never another owner's.

CREATE TABLE accounts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_name TEXT NOT NULL CHECK (length(business_name) BETWEEN 1 AND 120),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          UUID NOT NULL REFERENCES accounts (id),
  name                TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  mobile              TEXT NOT NULL UNIQUE CHECK (mobile ~ '^\+91[6-9][0-9]{9}$'),
  password_hash       TEXT NOT NULL CHECK (password_hash LIKE 'scrypt$%'),
  role                TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'caretaker')),
  active              BOOLEAN NOT NULL DEFAULT true,
  password_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, account_id)
);
-- Exactly one owner per account, and the owner can never be switched off.
CREATE UNIQUE INDEX users_one_owner ON users (account_id) WHERE role = 'owner';
ALTER TABLE users ADD CONSTRAINT owner_always_active CHECK (role <> 'owner' OR active);

CREATE TABLE properties (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts (id),
  name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  address    TEXT NOT NULL DEFAULT '' CHECK (length(address) <= 300),
  city       TEXT NOT NULL DEFAULT '' CHECK (length(city) <= 60),
  phone      TEXT CHECK (phone ~ '^\+91[0-9]{10}$'),
  gstin      TEXT CHECK (gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'),
  upi_id     TEXT CHECK (upi_id ~ '^[A-Za-z0-9._-]{2,255}@[A-Za-z0-9]{2,64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, account_id)
);
CREATE UNIQUE INDEX properties_name_per_account ON properties (account_id, lower(name));

-- Which PGs a manager / caretaker may open. The owner sees every PG of the account.
CREATE TABLE user_properties (
  account_id  UUID NOT NULL,
  user_id     UUID NOT NULL,
  property_id UUID NOT NULL,
  PRIMARY KEY (user_id, property_id),
  FOREIGN KEY (user_id, account_id) REFERENCES users (id, account_id) ON DELETE CASCADE,
  FOREIGN KEY (property_id, account_id) REFERENCES properties (id, account_id) ON DELETE CASCADE
);
CREATE INDEX user_properties_property ON user_properties (property_id);

-- Sign-ins. Only a hash of the cookie token is stored, so a database leak can't be used to sign in.
CREATE TABLE sessions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash   TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  user_id      UUID NOT NULL REFERENCES users (id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  revoked_at   TIMESTAMPTZ,
  user_agent   TEXT CHECK (length(user_agent) <= 300),
  ip           TEXT CHECK (length(ip) <= 64)
);
CREATE INDEX sessions_user ON sessions (user_id) WHERE revoked_at IS NULL;

-- Sign-in and sign-up attempts, for blocking password guessing (kept in the database so a
-- server restart doesn't reset the count).
CREATE TABLE login_attempts (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('login', 'signup')),
  mobile     TEXT,
  ip         TEXT NOT NULL,
  ok         BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX login_attempts_mobile ON login_attempts (mobile, created_at);
CREATE INDEX login_attempts_ip ON login_attempts (ip, kind, created_at);

-- The activity log also records the account, so an owner sees only their own entries.
ALTER TABLE audit_log ADD COLUMN account_id UUID;
CREATE INDEX audit_log_account_time ON audit_log (account_id, created_at DESC);
