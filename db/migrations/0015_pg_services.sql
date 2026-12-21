-- 0015 — Services are set once per PG, and every tenant follows the PG.
--
-- Before: every tenant carried their own food / laundry / parking amount, typed in one by one.
-- Now: each PG says, per service, "not offered", "included in rent" or "charged ₹X a month"
-- (electricity: sub-meter per room, fixed ₹X per bed, or included). Tenants inherit it; a tenant
-- differs only through an exception ("doesn't take it" or "a different amount").
--
-- Existing data is moved without losing anything (brief rule: money and tenant data are sacred):
--  * the PG price of a service = the amount most of its current tenants pay (ties: the higher
--    amount); if most current tenants pay nothing but some pay, the PG price is the most common
--    paid amount and the others get "doesn't take it"; if no current tenant pays: "included" when
--    the PG lists the matching facility (meals, laundry, Wi-Fi, parking), otherwise "not offered";
--  * every tenant (current, left or cancelled) whose old amount differs gets an exception with
--    exactly that amount, so every bill comes out the same as before;
--  * the old tenant columns stay, untouched, for history; the app no longer reads them;
--  * the migration checks every tenant at the end and refuses (rolls back) on any difference.

-- ── The PG's services ──────────────────────────────────────────────────────
CREATE TABLE property_services (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL,
  property_id UUID NOT NULL,
  key         TEXT NOT NULL CHECK (key IN ('food', 'laundry', 'parking', 'wifi', 'electricity', 'custom')),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40), -- the name on bills
  -- off: not offered · included: in the rent · charged: amount a month (electricity: per bed)
  -- · meter: electricity by sub-meter reading per room
  mode        TEXT NOT NULL CHECK (mode IN ('off', 'included', 'charged', 'meter')),
  amount      paise NOT NULL DEFAULT 0 CHECK (amount BETWEEN 0 AND 5000000),
  sort        SMALLINT NOT NULL DEFAULT 0 CHECK (sort BETWEEN 0 AND 1000),
  stopped_at  TIMESTAMPTZ, -- a custom service taken away: kept for history, never deleted
  version     INT NOT NULL DEFAULT 1,
  updated_by  UUID REFERENCES users (id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((mode = 'charged') = (amount > 0)),
  CHECK (mode <> 'meter' OR key = 'electricity'),
  CHECK (mode <> 'off' OR key <> 'electricity'),
  CHECK (stopped_at IS NULL OR key = 'custom'),
  FOREIGN KEY (property_id, account_id) REFERENCES properties (id, account_id),
  UNIQUE (id, property_id)
);
-- One of each built-in service per PG; custom ones have different names while in use.
CREATE UNIQUE INDEX property_services_builtin ON property_services (property_id, key) WHERE key <> 'custom';
CREATE UNIQUE INDEX property_services_custom_name ON property_services (property_id, lower(name))
  WHERE key = 'custom' AND stopped_at IS NULL;

-- ── A tenant who differs from the PG ───────────────────────────────────────
-- Ended, never deleted: the history of who paid what stays.
CREATE TABLE tenant_service_exceptions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL,
  property_id UUID NOT NULL,
  tenant_id   UUID NOT NULL,
  service_id  UUID NOT NULL,
  -- none: doesn't take it (nothing to pay) · amount: pays this a month instead of the PG price
  mode        TEXT NOT NULL CHECK (mode IN ('none', 'amount')),
  amount      paise NOT NULL DEFAULT 0 CHECK (amount BETWEEN 0 AND 5000000),
  reason      TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 200),
  created_by  UUID REFERENCES users (id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at    TIMESTAMPTZ,
  ended_by    UUID REFERENCES users (id),
  CHECK ((mode = 'none') = (amount = 0)),
  CHECK ((ended_at IS NULL) OR (ended_at >= created_at)),
  FOREIGN KEY (tenant_id, property_id) REFERENCES tenants (id, property_id),
  FOREIGN KEY (service_id, property_id) REFERENCES property_services (id, property_id),
  FOREIGN KEY (property_id, account_id) REFERENCES properties (id, account_id)
);
CREATE UNIQUE INDEX tenant_service_exceptions_live ON tenant_service_exceptions (tenant_id, service_id)
  WHERE ended_at IS NULL;
CREATE INDEX tenant_service_exceptions_service ON tenant_service_exceptions (service_id) WHERE ended_at IS NULL;

-- A room follows the PG's electricity unless it has its own setting.
ALTER TABLE rooms ADD COLUMN elec_own BOOLEAN NOT NULL DEFAULT false;

-- New bill lines: Wi-Fi and custom services. Old lines are never touched.
ALTER TABLE invoice_lines DROP CONSTRAINT invoice_lines_kind_check;
ALTER TABLE invoice_lines ADD CONSTRAINT invoice_lines_kind_check
  CHECK (kind IN ('rent', 'food', 'laundry', 'parking', 'wifi', 'service', 'elec', 'disc', 'gst'));

COMMENT ON COLUMN tenants.food_charge IS 'Not used since 0015 (PG services + exceptions). Kept for history.';
COMMENT ON COLUMN tenants.laundry_charge IS 'Not used since 0015 (PG services + exceptions). Kept for history.';
COMMENT ON COLUMN tenants.parking_charge IS 'Not used since 0015 (PG services + exceptions). Kept for history.';

-- ── Moving the existing data ───────────────────────────────────────────────
DO $$
DECLARE
  p RECORD;
  s RECORD;
  pick BIGINT;
  paid_current BIGINT;
  svc UUID;
  e RECORD;
  bad INT;
BEGIN
  FOR p IN SELECT id, account_id, facilities FROM properties LOOP
    FOR s IN
      SELECT * FROM (VALUES
        ('food', 'Food', 'food_charge', ARRAY['meals'], 1),
        ('laundry', 'Laundry', 'laundry_charge', ARRAY['laundry', 'washing_machine'], 2),
        ('parking', 'Parking', 'parking_charge', ARRAY['bike_parking', 'car_parking'], 3)
      ) AS v (key, name, col, facility, sort)
    LOOP
      -- Only current tenants set the PG price (if nobody is current: everyone not cancelled; if
      -- none: everyone). Most common amount first; if most pay nothing, the most common paid amount.
      EXECUTE format(
        $q$
        WITH t AS (
          SELECT %1$I AS amt FROM tenants
           WHERE property_id = $1
             AND CASE
                   WHEN EXISTS (SELECT 1 FROM tenants x WHERE x.property_id = $1 AND x.status = 'active')
                     THEN status = 'active'
                   WHEN EXISTS (SELECT 1 FROM tenants x WHERE x.property_id = $1 AND x.status <> 'cancelled')
                     THEN status <> 'cancelled'
                   ELSE true
                 END
        )
        SELECT (SELECT amt FROM t GROUP BY amt ORDER BY count(*) DESC, amt DESC LIMIT 1),
               (SELECT amt FROM t WHERE amt > 0 GROUP BY amt ORDER BY count(*) DESC, amt DESC LIMIT 1)
        $q$, s.col)
        INTO pick, paid_current
        USING p.id;
      IF coalesce(pick, 0) = 0 THEN
        pick := coalesce(paid_current, 0);
      END IF;
      INSERT INTO property_services (account_id, property_id, key, name, mode, amount, sort)
      VALUES (
        p.account_id, p.id, s.key, s.name,
        CASE WHEN pick > 0 THEN 'charged' WHEN p.facilities && s.facility THEN 'included' ELSE 'off' END,
        CASE WHEN pick > 0 THEN pick ELSE 0 END,
        s.sort
      )
      RETURNING id INTO svc;
      -- Everyone whose old amount differs keeps it, as an exception.
      EXECUTE format(
        $q$
        INSERT INTO tenant_service_exceptions (account_id, property_id, tenant_id, service_id, mode, amount, reason, created_at)
        SELECT account_id, property_id, id, $2,
               CASE WHEN %1$I = 0 THEN 'none' ELSE 'amount' END, %1$I,
               'Carried over from this tenant''s own amount', created_at
          FROM tenants
         WHERE property_id = $1 AND %1$I <> $3
        $q$, s.col)
        USING p.id, svc, CASE WHEN pick > 0 THEN pick ELSE 0 END;
    END LOOP;

    INSERT INTO property_services (account_id, property_id, key, name, mode, amount, sort)
    VALUES (p.account_id, p.id, 'wifi', 'Wi-Fi', CASE WHEN 'wifi' = ANY (p.facilities) THEN 'included' ELSE 'off' END, 0, 4);

    -- Electricity: the setting most of the PG's rooms use; rooms that differ keep their own.
    SELECT elec_mode, elec_fixed_per_bed INTO e
      FROM rooms WHERE property_id = p.id AND NOT archived
       AND NOT (elec_mode = 'fixed' AND coalesce(elec_fixed_per_bed, 0) = 0)
     GROUP BY elec_mode, elec_fixed_per_bed
     ORDER BY count(*) DESC, elec_mode, elec_fixed_per_bed LIMIT 1;
    IF NOT FOUND THEN
      -- paise, the same type as rooms.elec_fixed_per_bed: a different type here stopped the loop
      -- when a PG with no rooms came before one with rooms (fixed Dec 2026, see migrate.js).
      SELECT 'meter'::TEXT AS elec_mode, NULL::paise AS elec_fixed_per_bed INTO e;
    END IF;
    INSERT INTO property_services (account_id, property_id, key, name, mode, amount, sort)
    VALUES (
      p.account_id, p.id, 'electricity', 'Electricity',
      CASE e.elec_mode WHEN 'meter' THEN 'meter' WHEN 'fixed' THEN 'charged' ELSE 'included' END,
      CASE WHEN e.elec_mode = 'fixed' THEN e.elec_fixed_per_bed ELSE 0 END,
      0
    );
    UPDATE rooms SET elec_own = true
     WHERE property_id = p.id
       AND (elec_mode, coalesce(elec_fixed_per_bed, -1)) IS DISTINCT FROM (e.elec_mode, coalesce(e.elec_fixed_per_bed, -1));
  END LOOP;

  -- The proof: every tenant's amount, worked out the new way, equals the old one.
  SELECT count(*) INTO bad
    FROM tenants t
    CROSS JOIN (VALUES ('food'), ('laundry'), ('parking')) AS k (key)
    JOIN property_services ps ON ps.property_id = t.property_id AND ps.key = k.key
    LEFT JOIN tenant_service_exceptions x ON x.tenant_id = t.id AND x.service_id = ps.id AND x.ended_at IS NULL
   WHERE (CASE WHEN x.id IS NOT NULL THEN x.amount WHEN ps.mode = 'charged' THEN ps.amount ELSE 0 END)
         IS DISTINCT FROM (CASE k.key WHEN 'food' THEN t.food_charge WHEN 'laundry' THEN t.laundry_charge ELSE t.parking_charge END);
  IF bad > 0 THEN
    RAISE EXCEPTION 'PG services: % tenant amounts would change; nothing was moved', bad;
  END IF;
  -- And every room's electricity is the PG's or its own, exactly as before.
  SELECT count(*) INTO bad
    FROM rooms r JOIN property_services ps ON ps.property_id = r.property_id AND ps.key = 'electricity'
   WHERE NOT r.elec_own
     AND (r.elec_mode, coalesce(r.elec_fixed_per_bed, 0)) IS DISTINCT FROM (
           CASE ps.mode WHEN 'meter' THEN 'meter' WHEN 'charged' THEN 'fixed' ELSE 'none' END,
           ps.amount);
  IF bad > 0 THEN
    RAISE EXCEPTION 'PG services: % rooms would change electricity; nothing was moved', bad;
  END IF;
END
$$;
