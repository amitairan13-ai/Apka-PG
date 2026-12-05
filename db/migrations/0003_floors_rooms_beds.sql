-- 0003 — Property setup: floors → rooms → beds (brief §1, §3).
-- Rules the database itself enforces:
--  * a floor, room or bed always belongs to one PG of one account (composite foreign keys), so a
--    room can never sit on another PG's floor, nor a PG of another owner;
--  * money is whole paise; rent per bed up to ₹5 lakh, fixed electricity up to ₹50,000 per bed;
--  * sharing is 1–15 beds; electricity "fixed" always has an amount, other modes never do;
--  * room numbers are unique per PG among rooms in use (a retired room's number can be reused);
--  * a bed's number is unique inside its room for ever (retired beds keep theirs, and come back
--    when the room grows again), so history never points at a "different" bed 101-3.
-- Beds, rooms and floors that history points at are retired (archived = true), never deleted.

CREATE TABLE floors (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL,
  property_id UUID NOT NULL,
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  sort_order  INT NOT NULL CHECK (sort_order BETWEEN 0 AND 100000),
  archived    BOOLEAN NOT NULL DEFAULT false,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (property_id, account_id) REFERENCES properties (id, account_id),
  UNIQUE (id, property_id)
);
CREATE UNIQUE INDEX floors_name_per_property ON floors (property_id, lower(name)) WHERE NOT archived;
CREATE INDEX floors_property ON floors (property_id, sort_order);

CREATE TABLE rooms (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         UUID NOT NULL,
  property_id        UUID NOT NULL,
  floor_id           UUID NOT NULL,
  room_no            TEXT NOT NULL CHECK (room_no ~ '^[A-Z0-9][A-Z0-9/-]{0,9}$'),
  sharing            SMALLINT NOT NULL CHECK (sharing BETWEEN 1 AND 15),
  ac                 BOOLEAN NOT NULL,
  balcony            BOOLEAN NOT NULL,
  attached_bath      BOOLEAN NOT NULL,
  rent_per_bed       paise NOT NULL CHECK (rent_per_bed BETWEEN 0 AND 50000000),
  elec_mode          TEXT NOT NULL CHECK (elec_mode IN ('meter', 'fixed', 'none')),
  elec_fixed_per_bed paise CHECK (elec_fixed_per_bed BETWEEN 0 AND 5000000),
  archived           BOOLEAN NOT NULL DEFAULT false,
  version            INT NOT NULL DEFAULT 1,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((elec_mode = 'fixed') = (elec_fixed_per_bed IS NOT NULL)),
  FOREIGN KEY (property_id, account_id) REFERENCES properties (id, account_id),
  FOREIGN KEY (floor_id, property_id) REFERENCES floors (id, property_id),
  UNIQUE (id, property_id)
);
CREATE UNIQUE INDEX rooms_no_per_property ON rooms (property_id, room_no) WHERE NOT archived;
CREATE INDEX rooms_floor ON rooms (floor_id);

CREATE TABLE beds (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id UUID NOT NULL,
  room_id     UUID NOT NULL,
  bed_no      SMALLINT NOT NULL CHECK (bed_no BETWEEN 1 AND 99),
  archived    BOOLEAN NOT NULL DEFAULT false,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (room_id, property_id) REFERENCES rooms (id, property_id),
  UNIQUE (room_id, bed_no),
  UNIQUE (id, property_id)
);
CREATE INDEX beds_property ON beds (property_id);
