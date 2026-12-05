-- 0001 — Foundation shared by every later table.
-- Never edit this file once it has run anywhere: add a new numbered file instead.

-- Money is always whole paise (BIGINT). This domain also refuses absurd amounts
-- (more than ₹1,000 crore either way), which catches unit mistakes like rupees×100×100.
CREATE DOMAIN paise AS BIGINT
  CHECK (VALUE BETWEEN -100000000000000 AND 100000000000000);

-- Rows that must never change once written (ledger, audit log, issued invoices) use this trigger.
CREATE FUNCTION forbid_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows can''t be changed or deleted; add a correcting entry instead', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$;

-- Who did what, when (brief §5.16). Append-only.
CREATE TABLE audit_log (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  property_id UUID,
  user_id     UUID,
  role        TEXT,
  action      TEXT NOT NULL CHECK (length(action) BETWEEN 1 AND 100),
  detail      JSONB NOT NULL DEFAULT '{}'::jsonb,
  request_id  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_property_time ON audit_log (property_id, created_at DESC);

CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER audit_log_no_truncate
  BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
