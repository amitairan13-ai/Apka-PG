-- 0010 — Team access per PG (brief Part 1 A, C) and archiving PGs (Part 1 B5).
--
-- Before: a staff login had one role (manager / caretaker) and a list of PGs.
-- Now: each person has a role and a set of permission switches FOR EACH PG (property_access).
-- Existing staff are copied in with the same PGs and the same rights they have today, so nobody
-- gains or loses anything by this change.

-- ── property_access: what one person may do in one PG ────────────────────────────────────────
CREATE TABLE property_access (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL,
  user_id     UUID NOT NULL,
  property_id UUID, -- NULL = every PG of the account, including PGs added later (admins only)
  role        TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'caretaker', 'custom')),
  permissions TEXT[] NOT NULL CHECK (cardinality(permissions) <= 60),
  granted_by  UUID REFERENCES users (id),
  granted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Same account only: a person can never be given another owner's PG (database-enforced).
  FOREIGN KEY (user_id, account_id) REFERENCES users (id, account_id),
  FOREIGN KEY (property_id, account_id) REFERENCES properties (id, account_id),
  CHECK (property_id IS NOT NULL OR role = 'admin')
);
CREATE UNIQUE INDEX property_access_one_per_pg ON property_access (user_id, property_id)
  WHERE property_id IS NOT NULL;
CREATE UNIQUE INDEX property_access_one_all ON property_access (user_id) WHERE property_id IS NULL;
CREATE INDEX property_access_property ON property_access (property_id);

INSERT INTO property_access (account_id, user_id, property_id, role, permissions, granted_at)
SELECT up.account_id, up.user_id, up.property_id, u.role,
       CASE u.role
         WHEN 'manager' THEN ARRAY['rooms.view','tenant.view','tenant.kyc','money.view','billing.view',
           'dues.view','desk.view','expense.view','reports.view','activity.view','tenant.manage','tenant.rent',
           'tenant.agreement','money.collect','money.backdate','money.adjust','money.reverse','billing.meter',
           'billing.generate','tenant.settle','expense.manage','desk.manage','dues.remind']
         ELSE ARRAY['rooms.view','tenant.view','tenant.kyc','money.view','billing.view','dues.view',
           'desk.view','tenant.manage','money.collect','billing.meter','desk.manage','dues.remind']
       END,
       u.created_at
  FROM user_properties up
  JOIN users u ON u.id = up.user_id
 WHERE u.role IN ('manager', 'caretaker');

DROP TABLE user_properties;

-- ── users: the role now lives per PG; a user is the primary owner or a team member ──────────
ALTER TABLE users DROP CONSTRAINT users_role_check;
UPDATE users SET role = 'member' WHERE role <> 'owner';
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('owner', 'member'));
ALTER TABLE users ADD COLUMN last_login_at TIMESTAMPTZ;
UPDATE users u SET last_login_at = (SELECT max(created_at) FROM sessions s WHERE s.user_id = u.id);

-- ── invites: "Join <business> on Apka PG" links, sent on WhatsApp ───────────────────────────
-- Only a fingerprint of the link is stored, so a database leak can't be used to join.
CREATE TABLE invites (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id   UUID NOT NULL REFERENCES accounts (id),
  user_id      UUID NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  created_by   UUID NOT NULL REFERENCES users (id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  used_at      TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  FOREIGN KEY (user_id, account_id) REFERENCES users (id, account_id),
  CHECK (used_at IS NULL OR cancelled_at IS NULL)
);
CREATE INDEX invites_user ON invites (user_id, created_at DESC);

-- ── properties: archive, never delete ───────────────────────────────────────────────────────
ALTER TABLE properties ADD COLUMN archived_at TIMESTAMPTZ;
