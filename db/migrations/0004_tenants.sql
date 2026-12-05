-- 0004 — Tenants, who stays in which bed when, starting rent, ID photos (brief §1, §3).
-- Rules the database itself enforces:
--  * a bed can never hold two stays on overlapping dates, and a tenant never has two beds at once
--    (exclusion constraints — even two staff saving at the same moment can't double-book a bed);
--  * a tenant, their stays, rent and files always belong to one PG of one account;
--  * a yearly agreement always has start and end dates; a monthly one never does;
--  * an Aadhaar number is only ever stored as its last 4 digits;
--  * tenants are never deleted: a mistaken entry is cancelled with a reason.

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Per-PG defaults for new tenants.
ALTER TABLE properties
  ADD COLUMN default_notice_days      SMALLINT NOT NULL DEFAULT 30 CHECK (default_notice_days BETWEEN 0 AND 180),
  ADD COLUMN default_agreement_months SMALLINT NOT NULL DEFAULT 11 CHECK (default_agreement_months BETWEEN 1 AND 60),
  ADD COLUMN default_lock_in_months   SMALLINT NOT NULL DEFAULT 0 CHECK (default_lock_in_months BETWEEN 0 AND 60);

CREATE TABLE tenants (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id        UUID NOT NULL,
  property_id       UUID NOT NULL,
  name              TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  mobile            TEXT NOT NULL CHECK (mobile ~ '^\+91[6-9][0-9]{9}$'),
  occupation        TEXT NOT NULL DEFAULT '' CHECK (length(occupation) <= 60),
  org               TEXT NOT NULL DEFAULT '' CHECK (length(org) <= 120),
  permanent_address TEXT NOT NULL DEFAULT '' CHECK (length(permanent_address) <= 300),
  guardian_name     TEXT NOT NULL DEFAULT '' CHECK (length(guardian_name) <= 80),
  guardian_mobile   TEXT CHECK (guardian_mobile ~ '^\+91[6-9][0-9]{9}$'),
  emergency_name    TEXT NOT NULL DEFAULT '' CHECK (length(emergency_name) <= 80),
  emergency_mobile  TEXT CHECK (emergency_mobile ~ '^\+91[6-9][0-9]{9}$'),
  id_type           TEXT CHECK (id_type IN ('aadhaar', 'pan', 'driving_licence', 'passport', 'voter_id', 'college_id')),
  id_number         TEXT CHECK (length(id_number) BETWEEN 1 AND 30),
  kyc_status        TEXT NOT NULL DEFAULT 'pending' CHECK (kyc_status IN ('pending', 'verified')),
  police_status     TEXT NOT NULL DEFAULT 'not_started'
                    CHECK (police_status IN ('not_started', 'submitted', 'verified')),
  move_in           DATE NOT NULL,
  move_out          DATE,
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'left', 'cancelled')),
  cancel_reason     TEXT CHECK (length(cancel_reason) BETWEEN 1 AND 300),
  notice_date       DATE,
  expected_out      DATE,
  notice_days       SMALLINT NOT NULL CHECK (notice_days BETWEEN 0 AND 180),
  lock_in_months    SMALLINT NOT NULL DEFAULT 0 CHECK (lock_in_months BETWEEN 0 AND 60),
  agreement_type    TEXT NOT NULL CHECK (agreement_type IN ('monthly', 'yearly')),
  agreement_start   DATE,
  agreement_end     DATE,
  agreement_signed  BOOLEAN NOT NULL DEFAULT false,
  food_charge       paise NOT NULL DEFAULT 0 CHECK (food_charge BETWEEN 0 AND 5000000),
  laundry_charge    paise NOT NULL DEFAULT 0 CHECK (laundry_charge BETWEEN 0 AND 5000000),
  parking_charge    paise NOT NULL DEFAULT 0 CHECK (parking_charge BETWEEN 0 AND 5000000),
  monthly_discount  paise NOT NULL DEFAULT 0 CHECK (monthly_discount BETWEEN 0 AND 50000000),
  deposit_agreed    paise NOT NULL DEFAULT 0 CHECK (deposit_agreed BETWEEN 0 AND 100000000),
  version           INT NOT NULL DEFAULT 1,
  created_by        UUID REFERENCES users (id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((id_type IS NULL) = (id_number IS NULL)),
  CHECK (id_type IS DISTINCT FROM 'aadhaar' OR id_number ~ '^[0-9]{4}$'),
  CHECK (
    (agreement_type = 'monthly' AND agreement_start IS NULL AND agreement_end IS NULL)
    OR (agreement_type = 'yearly' AND agreement_start IS NOT NULL AND agreement_end > agreement_start)
  ),
  CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL)),
  CHECK (move_out IS NULL OR move_out >= move_in),
  FOREIGN KEY (property_id, account_id) REFERENCES properties (id, account_id),
  UNIQUE (id, property_id)
);
-- One current tenant per mobile number in a PG (someone who left can come back).
CREATE UNIQUE INDEX tenants_mobile_current ON tenants (property_id, mobile) WHERE status = 'active';
CREATE INDEX tenants_property_status ON tenants (property_id, status);

-- Who sleeps in which bed, from which day. to_date is the day they leave that bed (not a night
-- there); NULL = still there. A bed shift ends one stay and starts the next on the same day.
-- A stay made by mistake (a cancelled booking, a shift on the move-in day) is voided, never deleted.
CREATE TABLE bed_stays (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id UUID NOT NULL,
  tenant_id   UUID NOT NULL,
  bed_id      UUID NOT NULL,
  from_date   DATE NOT NULL,
  to_date     DATE CHECK (to_date > from_date),
  voided      BOOLEAN NOT NULL DEFAULT false,
  created_by  UUID REFERENCES users (id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, property_id) REFERENCES tenants (id, property_id),
  FOREIGN KEY (bed_id, property_id) REFERENCES beds (id, property_id),
  EXCLUDE USING gist (bed_id WITH =, daterange(from_date, to_date, '[)') WITH &&) WHERE (NOT voided),
  EXCLUDE USING gist (tenant_id WITH =, daterange(from_date, to_date, '[)') WITH &&) WHERE (NOT voided)
);
CREATE INDEX bed_stays_tenant ON bed_stays (tenant_id);
CREATE INDEX bed_stays_property ON bed_stays (property_id) WHERE NOT voided;

-- Rent per month from a month on. Revisions (later milestone) add rows; invoices read the row in force.
CREATE TABLE rent_history (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id UUID NOT NULL,
  tenant_id   UUID NOT NULL,
  from_month  TEXT NOT NULL CHECK (from_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  rent        paise NOT NULL CHECK (rent BETWEEN 0 AND 50000000),
  created_by  UUID REFERENCES users (id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, property_id) REFERENCES tenants (id, property_id),
  UNIQUE (tenant_id, from_month)
);

-- ID photos. Bytes live in R2 (storage = 'r2', storage_key) or, without R2, in this row (data).
-- A replaced photo is archived, not deleted.
CREATE TABLE tenant_files (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id  UUID NOT NULL,
  tenant_id    UUID NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('id_front', 'id_back')),
  content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes   INT NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  sha256       TEXT NOT NULL CHECK (length(sha256) = 64),
  storage      TEXT NOT NULL CHECK (storage IN ('db', 'r2')),
  storage_key  TEXT,
  data         BYTEA,
  archived     BOOLEAN NOT NULL DEFAULT false,
  uploaded_by  UUID REFERENCES users (id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((storage = 'db') = (data IS NOT NULL)),
  CHECK ((storage = 'r2') = (storage_key IS NOT NULL)),
  FOREIGN KEY (tenant_id, property_id) REFERENCES tenants (id, property_id)
);
CREATE UNIQUE INDEX tenant_files_current ON tenant_files (tenant_id, kind) WHERE NOT archived;
