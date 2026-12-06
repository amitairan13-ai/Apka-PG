-- Milestone 6: notice, move-out settlement, agreements (brief §5 rules 13 and 14).

-- Sum of a settlement's item amounts (paise). Every item must carry a whole-number amount.
CREATE FUNCTION settlement_items_total(items JSONB) RETURNS BIGINT
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT coalesce(sum((x ->> 'amount')::BIGINT), 0) FROM jsonb_array_elements(items) x
$$;

-- ── Settlements ────────────────────────────────────────────────────────────
-- One per move-out. Every figure is saved as worked out at the time and never changes; a settlement
-- done by mistake is undone (owner only, with a reason): its ledger rows are reversed and the undo is
-- recorded on the row (undone_at …), nothing is deleted.
CREATE TABLE settlements (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL,
  property_id     UUID NOT NULL,
  tenant_id       UUID NOT NULL,
  move_out        DATE NOT NULL,
  notice_date     DATE,
  items           JSONB NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  balance_before  BIGINT NOT NULL,        -- dues before the settlement (+ owes, − advance)
  final_dues      BIGINT NOT NULL,        -- balance_before + every item
  deposit_held    BIGINT NOT NULL CHECK (deposit_held >= 0),
  adjusted        BIGINT NOT NULL CHECK (adjusted >= 0),       -- deposit used against dues
  refund_deposit  BIGINT NOT NULL CHECK (refund_deposit >= 0),
  refund_advance  BIGINT NOT NULL CHECK (refund_advance >= 0),
  still_owed      BIGINT NOT NULL CHECK (still_owed >= 0),
  refund_mode     TEXT CHECK (refund_mode IN ('cash', 'upi', 'bank', 'card', 'cheque')),
  refund_reference TEXT CHECK (refund_reference ~ '^[A-Z0-9./_-]{1,40}$'),
  checklist       JSONB NOT NULL,
  stays           JSONB NOT NULL,         -- bed stays changed, to put back on undo
  group_id        UUID,                   -- its ledger rows (NULL when nothing moved)
  created_by      UUID NOT NULL REFERENCES users (id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  undone_at       TIMESTAMPTZ,
  undone_by       UUID REFERENCES users (id),
  undo_reason     TEXT CHECK (length(undo_reason) BETWEEN 1 AND 300),
  FOREIGN KEY (tenant_id, property_id) REFERENCES tenants (id, property_id),
  FOREIGN KEY (property_id, account_id) REFERENCES properties (id, account_id),
  CHECK (final_dues = balance_before + settlement_items_total(items)),
  CHECK ((undone_at IS NULL) = (undone_by IS NULL) AND (undone_at IS NULL) = (undo_reason IS NULL)),
  CHECK ((refund_deposit + refund_advance > 0) = (refund_mode IS NOT NULL)),
  CHECK (refund_mode NOT IN ('upi', 'bank', 'cheque') OR refund_reference IS NOT NULL),
  CHECK (refund_reference IS NULL OR refund_mode IS NOT NULL),
  -- The money adds up: the deposit pays the dues first; what's left goes back.
  CHECK (adjusted = least(greatest(final_dues, 0), deposit_held)),
  CHECK (refund_deposit = deposit_held - adjusted),
  CHECK (refund_advance = greatest(-final_dues, 0)),
  CHECK (still_owed = greatest(final_dues, 0) - adjusted)
);
-- A tenant is settled once (until that settlement is undone).
CREATE UNIQUE INDEX settlements_one_live ON settlements (tenant_id) WHERE undone_at IS NULL;
CREATE INDEX settlements_property ON settlements (property_id, created_at DESC);

-- Frozen: the only change ever allowed is recording the undo, once.
CREATE FUNCTION settlement_frozen() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.undone_at IS NULL AND NEW.undone_at IS NOT NULL
     AND (to_jsonb(NEW) - 'undone_at' - 'undone_by' - 'undo_reason')
       = (to_jsonb(OLD) - 'undone_at' - 'undone_by' - 'undo_reason') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A settlement can''t be changed or deleted' USING ERRCODE = 'check_violation',
    CONSTRAINT = 'settlement_frozen';
END;
$$;
CREATE TRIGGER settlement_frozen BEFORE UPDATE OR DELETE ON settlements
  FOR EACH ROW EXECUTE FUNCTION settlement_frozen();
CREATE TRIGGER settlement_no_truncate BEFORE TRUNCATE ON settlements
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- ── Electricity at move-out ────────────────────────────────────────────────
-- What a settlement charged for a meter room and month. With a reading taken on the move-out day
-- (cut_date / opening / reading) the month is split into parts at that day; without one, the
-- month's own reading was used. Monthly billing later skips the shares of people already settled
-- and shares out only what is left, so every unit is paid once.
CREATE TABLE settlement_meter (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  settlement_id UUID NOT NULL REFERENCES settlements (id),
  property_id   UUID NOT NULL REFERENCES properties (id),
  room_id       UUID NOT NULL REFERENCES rooms (id),
  tenant_id     UUID NOT NULL REFERENCES tenants (id),
  month         TEXT NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  cut_date      DATE,
  opening       INT CHECK (opening BETWEEN 0 AND 99999999),
  reading       INT CHECK (reading BETWEEN 0 AND 99999999),
  amount        BIGINT NOT NULL CHECK (amount >= 0),
  CHECK ((cut_date IS NULL) = (reading IS NULL) AND (cut_date IS NULL) = (opening IS NULL)),
  CHECK (reading IS NULL OR reading >= opening),
  CHECK (cut_date IS NULL OR to_char(cut_date, 'YYYY-MM') = month)
);
CREATE INDEX settlement_meter_room ON settlement_meter (room_id, month);
CREATE TRIGGER settlement_meter_frozen BEFORE UPDATE OR DELETE ON settlement_meter
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- ── No bills after a settlement ────────────────────────────────────────────
CREATE FUNCTION invoice_not_settled() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM settlements WHERE tenant_id = NEW.tenant_id AND undone_at IS NULL) THEN
    RAISE EXCEPTION 'This tenant has moved out and is settled; no new bills' USING ERRCODE = 'check_violation',
      CONSTRAINT = 'invoice_not_settled';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoice_not_settled BEFORE INSERT ON invoices
  FOR EACH ROW EXECUTE FUNCTION invoice_not_settled();

-- ── Share links for settlement statements too ──────────────────────────────
ALTER TABLE receipt_links ADD COLUMN settlement_id UUID UNIQUE REFERENCES settlements (id);
ALTER TABLE receipt_links DROP CONSTRAINT receipt_links_one_target;
ALTER TABLE receipt_links ADD CONSTRAINT receipt_links_one_target
  CHECK (num_nonnulls(ledger_id, invoice_id, settlement_id) = 1);

-- ── Notice ─────────────────────────────────────────────────────────────────
ALTER TABLE tenants ADD CONSTRAINT tenants_notice_dates
  CHECK ((notice_date IS NULL) = (expected_out IS NULL) AND (expected_out IS NULL OR expected_out >= notice_date));
