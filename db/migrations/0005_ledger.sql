-- 0005 — The money ledger (brief §3, §5): payments, deposits, charges, credits, refunds, reversals.
-- Rules the database itself enforces, whatever the app does:
--  * rows are never changed or deleted (rule 2) — a mistake is undone by a 'reversal' row;
--  * every amount is whole paise, never zero, with the right sign for its kind (rule 4);
--  * a reversal undoes exactly one entry, exactly once, for exactly its amount;
--  * the deposit held for a tenant can never go below zero (rule 12);
--  * receipt numbers and repeat-save keys are unique per PG (rule 9);
--  * every row belongs to one tenant of one PG of one account (rule 15).
-- There is no "balance" column anywhere: balances are always sums of these rows (rule 1).

-- ── Receipt numbers: CODE/26-27/0001 ─────────────────────────────────────
-- Initials of the PG's name ("Om Sai PG" → "OSP"), at least 2 and at most 5 letters.
CREATE FUNCTION receipt_code_for(pg_name TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN length(i) >= 2 THEN left(i, 5)
    WHEN length(l) >= 2 THEN upper(left(l, 3))
    ELSE 'PG'
  END
  FROM (SELECT regexp_replace(initcap(regexp_replace(pg_name, '[^A-Za-z]+', ' ', 'g')), '[^A-Z]', '', 'g') AS i,
               regexp_replace(pg_name, '[^A-Za-z]', '', 'g') AS l) x
$$;

ALTER TABLE properties ADD COLUMN receipt_code TEXT CHECK (receipt_code ~ '^[A-Z]{2,5}$');
UPDATE properties SET receipt_code = receipt_code_for(name);
ALTER TABLE properties ALTER COLUMN receipt_code SET NOT NULL;

CREATE FUNCTION fill_receipt_code() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.receipt_code IS NULL THEN
    NEW.receipt_code := receipt_code_for(NEW.name);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER properties_receipt_code BEFORE INSERT ON properties
  FOR EACH ROW EXECUTE FUNCTION fill_receipt_code();

-- The last receipt number used, per PG per financial year (April–March). The row is locked while
-- a number is taken, inside the same transaction as the payment: no gaps, no duplicates.
CREATE TABLE receipt_counters (
  property_id UUID NOT NULL REFERENCES properties (id),
  fy          TEXT NOT NULL CHECK (fy ~ '^[0-9]{2}-[0-9]{2}$'),
  last_no     INT NOT NULL CHECK (last_no BETWEEN 0 AND 9999999),
  PRIMARY KEY (property_id, fy)
);

-- ── The ledger ───────────────────────────────────────────────────────────
-- bucket 'dues':    + the tenant owes more (invoice, late fee, charge, refund of an advance)
--                   − the tenant owes less (payment, credit, deposit used against dues)
-- bucket 'deposit': + deposit received; − deposit used against dues or refunded
-- Entries made together (e.g. deposit kept as a cancellation charge) share a group_id and are
-- reversed together.
CREATE TABLE ledger (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seq             BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE, -- order of saving, for statements
  account_id      UUID NOT NULL,
  property_id     UUID NOT NULL,
  tenant_id       UUID NOT NULL,
  group_id        UUID NOT NULL,
  bucket          TEXT NOT NULL CHECK (bucket IN ('dues', 'deposit')),
  kind            TEXT NOT NULL CHECK (kind IN ('invoice', 'payment', 'latefee', 'charge', 'credit', 'depin',
                                                'depadj', 'deprefund', 'refund', 'reversal')),
  amount          BIGINT NOT NULL CHECK (amount <> 0 AND amount BETWEEN -100000000 AND 100000000),
  entry_date      DATE NOT NULL CHECK (entry_date >= DATE '2000-01-01'),
  opening         BOOLEAN NOT NULL DEFAULT false, -- balance brought over from before Apka PG
  note            TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  mode            TEXT CHECK (mode IN ('cash', 'upi', 'bank', 'card', 'cheque')),
  reference       TEXT CHECK (reference ~ '^[A-Z0-9./_-]{1,40}$'),
  receipt_no      TEXT CHECK (length(receipt_no) BETWEEN 1 AND 30),
  invoice_id      UUID, -- milestone 5 adds the invoices table and its foreign key
  reverses_id     UUID UNIQUE REFERENCES ledger (id), -- UNIQUE: an entry is reversed at most once
  idempotency_key TEXT CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{16,64}$'),
  created_by      UUID NOT NULL REFERENCES users (id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, property_id) REFERENCES tenants (id, property_id),
  FOREIGN KEY (property_id, account_id) REFERENCES properties (id, account_id),
  -- Right sign for each kind.
  CHECK (
    (bucket = 'dues' AND kind IN ('invoice', 'latefee', 'charge', 'refund') AND amount > 0)
    OR (bucket = 'dues' AND kind IN ('payment', 'credit', 'depadj') AND amount < 0)
    OR (bucket = 'deposit' AND kind = 'depin' AND amount > 0)
    OR (bucket = 'deposit' AND kind IN ('depadj', 'deprefund') AND amount < 0)
    OR kind = 'reversal'
  ),
  CHECK ((kind = 'reversal') = (reverses_id IS NOT NULL)),
  CHECK ((kind = 'invoice') = (invoice_id IS NOT NULL)),
  CHECK (NOT opening OR kind IN ('charge', 'depin')),
  -- Money that changed hands says how; UPI, bank and cheque also say which transfer / cheque.
  CHECK ((mode IS NOT NULL) = (kind IN ('payment', 'refund', 'deprefund') OR (kind = 'depin' AND NOT opening))),
  CHECK (mode NOT IN ('upi', 'bank', 'cheque') OR reference IS NOT NULL),
  CHECK (reference IS NULL OR mode IS NOT NULL),
  -- Money received gets a receipt; nothing else does.
  CHECK ((receipt_no IS NOT NULL) = (kind = 'payment' OR (kind = 'depin' AND NOT opening)))
);
CREATE UNIQUE INDEX ledger_receipt_no ON ledger (property_id, receipt_no) WHERE receipt_no IS NOT NULL;
CREATE UNIQUE INDEX ledger_idempotency ON ledger (property_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX ledger_tenant ON ledger (tenant_id, bucket);
CREATE INDEX ledger_group ON ledger (group_id);
CREATE INDEX ledger_collections ON ledger (property_id, entry_date) WHERE receipt_no IS NOT NULL;
CREATE INDEX ledger_reference ON ledger (property_id, reference) WHERE reference IS NOT NULL;

CREATE TRIGGER ledger_append_only BEFORE UPDATE OR DELETE ON ledger
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER ledger_no_truncate BEFORE TRUNCATE ON ledger
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- A reversal must mirror its entry exactly: same tenant, same bucket, opposite amount, and never
-- a reversal of a reversal (enter the entry again instead).
CREATE FUNCTION ledger_check_reversal() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  o ledger%ROWTYPE;
BEGIN
  IF NEW.kind <> 'reversal' THEN
    RETURN NEW;
  END IF;
  SELECT * INTO o FROM ledger WHERE id = NEW.reverses_id;
  IF NOT FOUND OR o.kind = 'reversal' OR o.tenant_id <> NEW.tenant_id OR o.bucket <> NEW.bucket
     OR o.amount <> -NEW.amount THEN
    RAISE EXCEPTION 'A reversal must exactly undo one entry of the same tenant'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER ledger_reversal_matches BEFORE INSERT ON ledger
  FOR EACH ROW EXECUTE FUNCTION ledger_check_reversal();

-- Checked when the transaction commits, so entries saved together are judged together.
CREATE FUNCTION ledger_check_deposit() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.bucket = 'deposit'
     AND (SELECT coalesce(sum(amount), 0) FROM ledger WHERE tenant_id = NEW.tenant_id AND bucket = 'deposit') < 0 THEN
    RAISE EXCEPTION 'The deposit held can''t go below zero' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'ledger_deposit_not_negative';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER ledger_deposit_not_negative AFTER INSERT ON ledger
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_check_deposit();

-- ── Receipt links for WhatsApp ───────────────────────────────────────────
-- A long random code that opens one receipt without signing in. Can be switched off.
CREATE TABLE receipt_links (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id UUID NOT NULL REFERENCES properties (id),
  ledger_id   UUID NOT NULL UNIQUE REFERENCES ledger (id),
  token       TEXT NOT NULL UNIQUE CHECK (token ~ '^[A-Za-z0-9_-]{43}$'),
  disabled_at TIMESTAMPTZ,
  created_by  UUID NOT NULL REFERENCES users (id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
