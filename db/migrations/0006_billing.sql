-- 0006 — Monthly billing (brief §5 rules 3, 5, 6, 7, 8, 10, 11): billing settings, meter readings,
-- bills (invoices) with their lines, late fees, rent revisions. Rules the database itself enforces:
--  * one bill per tenant per month (rule 5), bills and their lines never change once made (rule 3);
--  * a meter reading never changes once it has been billed (rule 7);
--  * a late fee is charged at most once per bill — a waived (reversed) fee is never charged again (rule 11);
--  * a rent revision can't touch a month that is already billed (rule 3);
--  * the billing cycle can't change once a PG has bills.

-- ── Billing settings per PG ──────────────────────────────────────────────
ALTER TABLE properties
  ADD COLUMN billing_cycle    TEXT NOT NULL DEFAULT 'calendar' CHECK (billing_cycle IN ('calendar', 'anniversary')),
  ADD COLUMN due_day          SMALLINT NOT NULL DEFAULT 5 CHECK (due_day BETWEEN 1 AND 28),
  ADD COLUMN grace_days       SMALLINT NOT NULL DEFAULT 3 CHECK (grace_days BETWEEN 0 AND 60),
  ADD COLUMN late_fee         paise NOT NULL DEFAULT 20000 CHECK (late_fee BETWEEN 0 AND 5000000),
  ADD COLUMN unit_rate        paise NOT NULL DEFAULT 1000 CHECK (unit_rate BETWEEN 0 AND 10000),
  ADD COLUMN gst_pct          SMALLINT NOT NULL DEFAULT 0 CHECK (gst_pct IN (0, 5, 12, 18, 28)),
  -- No bill is ever made for a month before this one (tenants brought over with opening dues
  -- can't be billed twice for the same months).
  ADD COLUMN first_bill_month TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM')
                              CHECK (first_bill_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');

-- ── Bills ────────────────────────────────────────────────────────────────
CREATE TABLE invoice_counters (
  property_id UUID NOT NULL REFERENCES properties (id),
  fy          TEXT NOT NULL CHECK (fy ~ '^[0-9]{2}-[0-9]{2}$'),
  last_no     INT NOT NULL CHECK (last_no BETWEEN 0 AND 9999999),
  PRIMARY KEY (property_id, fy)
);

CREATE TABLE invoices (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id   UUID NOT NULL,
  property_id  UUID NOT NULL,
  tenant_id    UUID NOT NULL,
  invoice_no   TEXT NOT NULL CHECK (length(invoice_no) BETWEEN 1 AND 30),
  month        TEXT NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  period_start DATE NOT NULL,
  period_end   DATE NOT NULL CHECK (period_end >= period_start),
  bill_date    DATE NOT NULL,
  due_date     DATE NOT NULL,
  days         SMALLINT NOT NULL CHECK (days BETWEEN 1 AND 31),
  period_days  SMALLINT NOT NULL CHECK (period_days BETWEEN 28 AND 31 AND days <= period_days),
  bed_label    TEXT,
  total        paise NOT NULL CHECK (total BETWEEN 0 AND 100000000),
  gst_pct      SMALLINT NOT NULL,
  created_by   UUID NOT NULL REFERENCES users (id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, property_id) REFERENCES tenants (id, property_id),
  FOREIGN KEY (property_id, account_id) REFERENCES properties (id, account_id),
  UNIQUE (tenant_id, month),
  UNIQUE (property_id, invoice_no)
);
CREATE INDEX invoices_property_month ON invoices (property_id, month);

CREATE TABLE invoice_lines (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id        UUID NOT NULL REFERENCES invoices (id),
  sort              SMALLINT NOT NULL,
  kind              TEXT NOT NULL CHECK (kind IN ('rent', 'food', 'laundry', 'parking', 'elec', 'disc', 'gst')),
  label             TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  full_month_amount paise,
  amount            paise NOT NULL CHECK ((kind = 'disc') = (amount < 0) OR amount = 0),
  UNIQUE (invoice_id, sort)
);

CREATE TRIGGER invoices_frozen BEFORE UPDATE OR DELETE ON invoices
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER invoices_no_truncate BEFORE TRUNCATE ON invoices
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
CREATE TRIGGER invoice_lines_frozen BEFORE UPDATE OR DELETE ON invoice_lines
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER invoice_lines_no_truncate BEFORE TRUNCATE ON invoice_lines
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- The ledger row of a bill, and of a late fee, points at the bill. One bill row and at most one
-- late fee per bill, ever (a reversed late fee stays waived).
ALTER TABLE ledger DROP CONSTRAINT ledger_check2;
ALTER TABLE ledger ADD CONSTRAINT ledger_invoice_link CHECK ((invoice_id IS NOT NULL) = (kind IN ('invoice', 'latefee')));
ALTER TABLE ledger ADD CONSTRAINT ledger_invoice_fk FOREIGN KEY (invoice_id) REFERENCES invoices (id);
CREATE UNIQUE INDEX ledger_once_per_invoice ON ledger (invoice_id, kind) WHERE invoice_id IS NOT NULL;

-- The billing cycle is fixed once a PG has bills (old bills must never shift).
CREATE FUNCTION properties_cycle_locked() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.billing_cycle <> OLD.billing_cycle AND EXISTS (SELECT 1 FROM invoices WHERE property_id = OLD.id) THEN
    RAISE EXCEPTION 'The billing cycle can''t change after the first bill' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'properties_cycle_locked';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER properties_cycle_locked BEFORE UPDATE OF billing_cycle ON properties
  FOR EACH ROW EXECUTE FUNCTION properties_cycle_locked();

-- ── Meter readings ───────────────────────────────────────────────────────
CREATE TABLE meter_readings (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id UUID NOT NULL,
  room_id     UUID NOT NULL,
  month       TEXT NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  opening     INT NOT NULL CHECK (opening BETWEEN 0 AND 99999999),
  closing     INT NOT NULL CHECK (closing BETWEEN 0 AND 99999999),
  unit_rate   paise, -- the rate it was billed at (set when billed)
  billed      BOOLEAN NOT NULL DEFAULT false,
  entered_by  UUID NOT NULL REFERENCES users (id),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (closing >= opening AND closing - opening <= 100000),
  CHECK (billed = (unit_rate IS NOT NULL)),
  FOREIGN KEY (room_id, property_id) REFERENCES rooms (id, property_id),
  UNIQUE (room_id, month)
);

CREATE FUNCTION meter_reading_locked() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.billed THEN
    RAISE EXCEPTION 'This meter reading is billed and can''t change' USING ERRCODE = 'restrict_violation',
      CONSTRAINT = 'meter_reading_locked';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
CREATE TRIGGER meter_readings_locked BEFORE UPDATE OR DELETE ON meter_readings
  FOR EACH ROW EXECUTE FUNCTION meter_reading_locked();

-- ── Rent revisions only for months not yet billed ────────────────────────
CREATE FUNCTION rent_history_unbilled() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  t UUID := CASE WHEN TG_OP = 'DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END;
  m TEXT := CASE
    WHEN TG_OP = 'INSERT' THEN NEW.from_month
    WHEN TG_OP = 'DELETE' THEN OLD.from_month
    ELSE least(OLD.from_month, NEW.from_month) END;
BEGIN
  IF EXISTS (SELECT 1 FROM invoices WHERE tenant_id = t AND month >= m) THEN
    RAISE EXCEPTION 'Rent can''t change for a month that is already billed' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'rent_history_billed';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
CREATE TRIGGER rent_history_unbilled BEFORE INSERT OR UPDATE OR DELETE ON rent_history
  FOR EACH ROW EXECUTE FUNCTION rent_history_unbilled();

-- ── Share links for bills too ────────────────────────────────────────────
ALTER TABLE receipt_links ALTER COLUMN ledger_id DROP NOT NULL;
ALTER TABLE receipt_links ADD COLUMN invoice_id UUID UNIQUE REFERENCES invoices (id);
ALTER TABLE receipt_links ADD CONSTRAINT receipt_links_one_target CHECK (num_nonnulls(ledger_id, invoice_id) = 1);
