-- 0016 — Services the way brief Part 5, 5.2a describes them.
--
--  * "Charged — tenant chooses" (mode optin): only tenants who take it pay. A tenant with no choice
--    of their own follows the PG default (default_opt_in); new tenants are asked at move-in.
--  * "Charged" can be saved without a rate (amount 0 = "rate not set yet"); bills for anyone who
--    would pay it are then refused with "Set the … rate in Settings → Services" (never a ₹0 charge).
--  * Food plans (veg / non-veg / …) with a default plan; a tenant can be on another plan.
--  * Housekeeping is a standard service (not offered until the owner turns it on).
--  * A PG's service change counts from a month (property_service_changes); earlier months keep the
--    setting they had. A tenant's exception or choice also runs from a month (to a month).
--
-- Nothing already stored changes value: every bill worked out after this is the same as before,
-- except that "included in rent" services now also show as a ₹0 line (5.2a) — no money changes.

-- ── The PG's services ──────────────────────────────────────────────────────
ALTER TABLE property_services DROP CONSTRAINT property_services_key_check;
ALTER TABLE property_services ADD CONSTRAINT property_services_key_check
  CHECK (key IN ('food', 'laundry', 'parking', 'wifi', 'housekeeping', 'electricity', 'custom'));
ALTER TABLE property_services DROP CONSTRAINT property_services_mode_check;
ALTER TABLE property_services ADD CONSTRAINT property_services_mode_check
  CHECK (mode IN ('off', 'included', 'charged', 'optin', 'meter'));
-- Was: charged ⇔ amount > 0. Now a charged service may wait for its rate; others never carry one.
ALTER TABLE property_services DROP CONSTRAINT property_services_check;
ALTER TABLE property_services ADD CONSTRAINT property_services_amount_mode
  CHECK (mode IN ('charged', 'optin') OR amount = 0);
ALTER TABLE property_services ADD CONSTRAINT property_services_optin_not_electricity
  CHECK (mode <> 'optin' OR key <> 'electricity');

ALTER TABLE property_services ADD COLUMN default_opt_in BOOLEAN NOT NULL DEFAULT true;
-- Food plans: [{ "code": "veg", "name": "Veg", "amount": 300000 }, …]; default_plan = one code.
ALTER TABLE property_services ADD COLUMN plans JSONB NOT NULL DEFAULT '[]'
  CHECK (jsonb_typeof(plans) = 'array' AND jsonb_array_length(plans) <= 5);
ALTER TABLE property_services ADD COLUMN default_plan TEXT CHECK (length(default_plan) BETWEEN 1 AND 20);
ALTER TABLE property_services ADD CONSTRAINT property_services_plans_food
  CHECK (plans = '[]'::jsonb OR key = 'food');
ALTER TABLE property_services ADD CONSTRAINT property_services_default_plan
  CHECK ((default_plan IS NULL) = (plans = '[]'::jsonb));

-- ── A change that counts from a month ─────────────────────────────────────
-- property_services holds the setting from the start; each row here holds the setting from
-- from_month on (the latest one not cancelled wins). Rescheduling cancels a row, never deletes it.
CREATE TABLE property_service_changes (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     UUID NOT NULL,
  property_id    UUID NOT NULL,
  service_id     UUID NOT NULL,
  from_month     TEXT NOT NULL CHECK (from_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  mode           TEXT NOT NULL CHECK (mode IN ('off', 'included', 'charged', 'optin')),
  amount         paise NOT NULL DEFAULT 0 CHECK (amount BETWEEN 0 AND 5000000),
  plans          JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(plans) = 'array' AND jsonb_array_length(plans) <= 5),
  default_plan   TEXT CHECK (length(default_plan) BETWEEN 1 AND 20),
  default_opt_in BOOLEAN NOT NULL DEFAULT true,
  created_by     UUID REFERENCES users (id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at   TIMESTAMPTZ,
  cancelled_by   UUID REFERENCES users (id),
  CHECK (mode IN ('charged', 'optin') OR amount = 0),
  CHECK ((default_plan IS NULL) = (plans = '[]'::jsonb)),
  FOREIGN KEY (service_id, property_id) REFERENCES property_services (id, property_id),
  FOREIGN KEY (property_id, account_id) REFERENCES properties (id, account_id)
);
CREATE UNIQUE INDEX property_service_changes_month ON property_service_changes (service_id, from_month)
  WHERE cancelled_at IS NULL;

-- ── A tenant's exception or choice ─────────────────────────────────────────
-- none: doesn't take it · amount: their own amount · optin: takes it ("tenant chooses") ·
-- plan: takes it on another food plan. from_month null = from the start; to_month = last month.
ALTER TABLE tenant_service_exceptions DROP CONSTRAINT tenant_service_exceptions_mode_check;
ALTER TABLE tenant_service_exceptions ADD CONSTRAINT tenant_service_exceptions_mode_check
  CHECK (mode IN ('none', 'amount', 'optin', 'plan'));
ALTER TABLE tenant_service_exceptions DROP CONSTRAINT tenant_service_exceptions_check;
ALTER TABLE tenant_service_exceptions ADD CONSTRAINT tenant_service_exceptions_amount_mode
  CHECK ((mode = 'amount') = (amount > 0));
ALTER TABLE tenant_service_exceptions ADD COLUMN plan_code TEXT CHECK (length(plan_code) BETWEEN 1 AND 20);
ALTER TABLE tenant_service_exceptions ADD CONSTRAINT tenant_service_exceptions_plan
  CHECK ((mode = 'plan') = (plan_code IS NOT NULL));
ALTER TABLE tenant_service_exceptions ADD COLUMN from_month TEXT
  CHECK (from_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
ALTER TABLE tenant_service_exceptions ADD COLUMN to_month TEXT
  CHECK (to_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
ALTER TABLE tenant_service_exceptions ADD CONSTRAINT tenant_service_exceptions_months
  CHECK (to_month IS NULL OR from_month IS NULL OR to_month >= from_month);
-- Who closed it at to_month (ended_at stays for "cancelled before it counted").
ALTER TABLE tenant_service_exceptions ADD COLUMN to_set_by UUID REFERENCES users (id);
ALTER TABLE tenant_service_exceptions ADD COLUMN to_set_at TIMESTAMPTZ;

-- One live row per tenant + service used to be the rule; now one now and one from a later month
-- can both be live. Two can never start in the same month.
DROP INDEX tenant_service_exceptions_live;
CREATE UNIQUE INDEX tenant_service_exceptions_start ON tenant_service_exceptions
  (tenant_id, service_id, coalesce(from_month, '0000-00')) WHERE ended_at IS NULL;
CREATE INDEX tenant_service_exceptions_tenant ON tenant_service_exceptions (tenant_id) WHERE ended_at IS NULL;

-- ── Housekeeping for every PG (not offered until turned on) ────────────────
INSERT INTO property_services (account_id, property_id, key, name, mode, amount, sort)
SELECT account_id, id, 'housekeeping', 'Housekeeping', 'off', 0, 5 FROM properties;

-- ── The proof: nothing stored changed meaning ──────────────────────────────
DO $$
DECLARE bad INT;
BEGIN
  SELECT count(*) INTO bad FROM tenant_service_exceptions
   WHERE from_month IS NOT NULL OR to_month IS NOT NULL OR mode NOT IN ('none', 'amount');
  IF bad > 0 THEN
    RAISE EXCEPTION 'Services: % exceptions would change; nothing was moved', bad;
  END IF;
  SELECT count(*) INTO bad FROM property_services
   WHERE (mode = 'charged' AND amount = 0) OR plans <> '[]'::jsonb OR NOT default_opt_in;
  IF bad > 0 THEN
    RAISE EXCEPTION 'Services: % PG services would change; nothing was moved', bad;
  END IF;
END
$$;
