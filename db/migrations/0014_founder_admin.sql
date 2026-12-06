-- 0014 — More for the founder panel: what each customer pays and until when, the payments
-- received from them (kept for ever), and announcements shown in every customer's app.

ALTER TABLE accounts
  ADD COLUMN price_per_month BIGINT CHECK (price_per_month BETWEEN 0 AND 100000000), -- paise
  ADD COLUMN paid_until DATE;

-- Money a customer paid Apka PG. Never changed or deleted: a mistake is put right with a new
-- entry (a negative amount), the same rule as the customers' own money.
CREATE TABLE founder_payments (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL REFERENCES accounts (id),
  amount      BIGINT NOT NULL CHECK (amount <> 0 AND amount BETWEEN -100000000 AND 100000000), -- paise
  months      INTEGER NOT NULL CHECK (months BETWEEN 0 AND 36),
  paid_on     DATE NOT NULL,
  method      TEXT NOT NULL CHECK (method IN ('upi', 'bank', 'cash', 'card', 'other')),
  reference   TEXT NOT NULL DEFAULT '' CHECK (length(reference) <= 100),
  note        TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  paid_until  DATE, -- the account's "paid until" after this payment
  founder_id  UUID NOT NULL REFERENCES founders (id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX founder_payments_account ON founder_payments (account_id, created_at DESC);
CREATE TRIGGER founder_payments_append_only BEFORE UPDATE OR DELETE ON founder_payments
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER founder_payments_no_truncate BEFORE TRUNCATE ON founder_payments
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- Announcements from Apka PG to every customer (new features, planned maintenance…).
CREATE TABLE founder_notices (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title       TEXT NOT NULL CHECK (length(title) BETWEEN 3 AND 80),
  body        TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 500),
  level       TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'important')),
  starts_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  ends_at     TIMESTAMPTZ NOT NULL,
  ended_at    TIMESTAMPTZ, -- taken down early
  founder_id  UUID NOT NULL REFERENCES founders (id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX founder_notices_live ON founder_notices (ends_at) WHERE ended_at IS NULL;
