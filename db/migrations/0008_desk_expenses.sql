-- Milestone 7: dues reminders, front desk (complaints, visitors, notice board), expenses.
-- Same rule as money: nothing here is ever deleted. A wrong expense is voided with a reason; a
-- complaint moves forward to resolved; a notice is taken down (kept, hidden); a visitor is signed out.

-- ── Reminders: who was reminded, when, for how much ─────────────────────────
CREATE TABLE reminders (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id UUID NOT NULL REFERENCES properties (id),
  tenant_id   UUID NOT NULL,
  amount      BIGINT NOT NULL CHECK (amount > 0),   -- dues at the time of the reminder (paise)
  sent_by     UUID NOT NULL REFERENCES users (id),
  sent_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, property_id) REFERENCES tenants (id, property_id)
);
CREATE INDEX reminders_tenant ON reminders (tenant_id, sent_at DESC);
CREATE TRIGGER reminders_append_only BEFORE UPDATE OR DELETE ON reminders
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER reminders_no_truncate BEFORE TRUNCATE ON reminders
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- ── Complaints: open → in progress → resolved ───────────────────────────────
CREATE TABLE complaints (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id UUID NOT NULL REFERENCES properties (id),
  room_id     UUID,
  tenant_id   UUID,
  category    TEXT NOT NULL CHECK (category IN ('plumbing', 'electrical', 'wifi', 'cleaning', 'furniture',
                                                'food', 'ac', 'other')),
  description TEXT NOT NULL CHECK (length(description) BETWEEN 3 AND 500),
  assignee_id UUID REFERENCES users (id),
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved')),
  created_by  UUID NOT NULL REFERENCES users (id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at  TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  resolved_by UUID REFERENCES users (id),
  version     INT NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, property_id) REFERENCES tenants (id, property_id),
  FOREIGN KEY (room_id, property_id) REFERENCES rooms (id, property_id),
  CHECK ((status = 'resolved') = (resolved_at IS NOT NULL) AND (resolved_at IS NULL) = (resolved_by IS NULL)),
  CHECK (status = 'open' OR started_at IS NOT NULL)
);
CREATE INDEX complaints_property ON complaints (property_id, status, created_at DESC);

-- Never deleted; the status only moves forward; what was reported never changes.
CREATE FUNCTION complaint_rules() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A complaint can''t be deleted' USING ERRCODE = 'check_violation', CONSTRAINT = 'complaint_rules';
  END IF;
  IF NEW.property_id <> OLD.property_id OR NEW.category <> OLD.category OR NEW.description <> OLD.description
     OR NEW.room_id IS DISTINCT FROM OLD.room_id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at
     OR (OLD.status = 'resolved')
     OR (OLD.status = 'in_progress' AND NEW.status = 'open') THEN
    RAISE EXCEPTION 'A complaint only moves forward: open → in progress → resolved'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'complaint_rules';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER complaint_rules BEFORE UPDATE OR DELETE ON complaints
  FOR EACH ROW EXECUTE FUNCTION complaint_rules();
CREATE TRIGGER complaints_no_truncate BEFORE TRUNCATE ON complaints
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- ── Visitor log ─────────────────────────────────────────────────────────────
CREATE TABLE visitors (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id UUID NOT NULL REFERENCES properties (id),
  tenant_id   UUID,
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  mobile      TEXT CHECK (mobile ~ '^\+91[6-9][0-9]{9}$'),
  in_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  in_by       UUID NOT NULL REFERENCES users (id),
  out_at      TIMESTAMPTZ,
  out_by      UUID REFERENCES users (id),
  FOREIGN KEY (tenant_id, property_id) REFERENCES tenants (id, property_id),
  CHECK ((out_at IS NULL) = (out_by IS NULL)),
  CHECK (out_at IS NULL OR out_at >= in_at)
);
CREATE INDEX visitors_property ON visitors (property_id, in_at DESC);

-- The only change ever allowed: signing the visitor out, once.
CREATE FUNCTION visitor_rules() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.out_at IS NULL AND NEW.out_at IS NOT NULL
     AND (to_jsonb(NEW) - 'out_at' - 'out_by') = (to_jsonb(OLD) - 'out_at' - 'out_by') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A visitor entry can''t be changed or deleted' USING ERRCODE = 'check_violation',
    CONSTRAINT = 'visitor_rules';
END;
$$;
CREATE TRIGGER visitor_rules BEFORE UPDATE OR DELETE ON visitors
  FOR EACH ROW EXECUTE FUNCTION visitor_rules();
CREATE TRIGGER visitors_no_truncate BEFORE TRUNCATE ON visitors
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- ── Notice board ────────────────────────────────────────────────────────────
CREATE TABLE board_notices (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id UUID NOT NULL REFERENCES properties (id),
  body        TEXT NOT NULL CHECK (length(body) BETWEEN 3 AND 500),
  posted_by   UUID NOT NULL REFERENCES users (id),
  posted_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at  TIMESTAMPTZ,
  removed_by  UUID REFERENCES users (id),
  CHECK ((removed_at IS NULL) = (removed_by IS NULL))
);
CREATE INDEX board_notices_property ON board_notices (property_id, posted_at DESC);

CREATE FUNCTION board_notice_rules() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.removed_at IS NULL AND NEW.removed_at IS NOT NULL
     AND (to_jsonb(NEW) - 'removed_at' - 'removed_by') = (to_jsonb(OLD) - 'removed_at' - 'removed_by') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A notice can only be taken down, once' USING ERRCODE = 'check_violation',
    CONSTRAINT = 'board_notice_rules';
END;
$$;
CREATE TRIGGER board_notice_rules BEFORE UPDATE OR DELETE ON board_notices
  FOR EACH ROW EXECUTE FUNCTION board_notice_rules();
CREATE TRIGGER board_notices_no_truncate BEFORE TRUNCATE ON board_notices
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- ── Expenses ────────────────────────────────────────────────────────────────
CREATE TABLE expenses (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL,
  property_id     UUID NOT NULL,
  expense_date    DATE NOT NULL CHECK (expense_date >= DATE '2000-01-01'),
  category        TEXT NOT NULL CHECK (category IN ('food', 'salary', 'electricity', 'water', 'tanker',
                                                    'internet', 'repairs', 'cleaning', 'building_rent', 'gas',
                                                    'other')),
  amount          BIGINT NOT NULL CHECK (amount > 0 AND amount <= 100000000),
  note            TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  mode            TEXT CHECK (mode IN ('cash', 'upi', 'bank', 'card', 'cheque')),
  idempotency_key TEXT NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{16,64}$'),
  created_by      UUID NOT NULL REFERENCES users (id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at       TIMESTAMPTZ,
  voided_by       UUID REFERENCES users (id),
  void_reason     TEXT CHECK (length(void_reason) BETWEEN 1 AND 300),
  FOREIGN KEY (property_id, account_id) REFERENCES properties (id, account_id),
  UNIQUE (property_id, idempotency_key),
  CHECK ((voided_at IS NULL) = (voided_by IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX expenses_property_date ON expenses (property_id, expense_date DESC);

CREATE FUNCTION expense_frozen() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL
     AND (to_jsonb(NEW) - 'voided_at' - 'voided_by' - 'void_reason')
       = (to_jsonb(OLD) - 'voided_at' - 'voided_by' - 'void_reason') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'An expense can''t be changed or deleted; void it with a reason'
    USING ERRCODE = 'check_violation', CONSTRAINT = 'expense_frozen';
END;
$$;
CREATE TRIGGER expense_frozen BEFORE UPDATE OR DELETE ON expenses
  FOR EACH ROW EXECUTE FUNCTION expense_frozen();
CREATE TRIGGER expenses_no_truncate BEFORE TRUNCATE ON expenses
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- ── Activity log paging (newest first, by its running number) ───────────────
CREATE INDEX audit_log_account_id ON audit_log (account_id, id DESC);
