-- 0017 — The tenant app (brief Part 2 A, Part 4; Amit's OK on the mockups, 23 Dec 2026).
--
--  * The owner sends a tenant a personal link. The tenant opens it, types the last 4 digits of their
--    mobile, and that phone stays signed in. Turning the link off (or sending a new one) ends every
--    phone signed in with it. Only a hash of the link and of each sign-in is stored.
--  * Tenants raise requests and complaints (with photos), and talk to the PG in a thread.
--  * Tenants ask to correct their details or to move out; staff decide (nothing changes by itself).
--  * Alerts for the PG team: one row per event, read per person.
-- Nothing here is ever deleted. Tenants never write to ledger, invoices or settlements.

-- ── The personal link ─────────────────────────────────────────────────────
CREATE TABLE tenant_app_links (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id UUID NOT NULL,
  tenant_id   UUID NOT NULL,
  token_hash  TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  created_by  UUID NOT NULL REFERENCES users (id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  first_used_at TIMESTAMPTZ,
  revoked_at  TIMESTAMPTZ,
  revoked_by  UUID REFERENCES users (id),
  FOREIGN KEY (tenant_id, property_id) REFERENCES tenants (id, property_id)
);
-- One live link per tenant; a new one replaces (revokes) the old.
CREATE UNIQUE INDEX tenant_app_links_live ON tenant_app_links (tenant_id) WHERE revoked_at IS NULL;

-- Wrong last-4 tries per link (5 wrong in 15 minutes locks the link for 15 minutes).
CREATE TABLE tenant_link_attempts (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  link_id    UUID NOT NULL REFERENCES tenant_app_links (id),
  ip         TEXT,
  ok         BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX tenant_link_attempts_link ON tenant_link_attempts (link_id, created_at);

-- ── A phone signed in to the tenant app ───────────────────────────────────
CREATE TABLE tenant_sessions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash   TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  property_id  UUID NOT NULL,
  tenant_id    UUID NOT NULL,
  link_id      UUID NOT NULL REFERENCES tenant_app_links (id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  revoked_at   TIMESTAMPTZ,
  user_agent   TEXT,
  ip           TEXT,
  FOREIGN KEY (tenant_id, property_id) REFERENCES tenants (id, property_id)
);
CREATE INDEX tenant_sessions_tenant ON tenant_sessions (tenant_id) WHERE revoked_at IS NULL;

-- What the tenant has already seen (for "new" marks): notices and PG replies.
CREATE TABLE tenant_app_seen (
  tenant_id       UUID PRIMARY KEY REFERENCES tenants (id),
  notices_seen_at TIMESTAMPTZ NOT NULL DEFAULT '-infinity'
);

-- ── Complaints raised by a tenant, requests, urgent, thread, photos ───────
-- A complaint is raised by a staff member (created_by) or by the tenant (raised_by_tenant).
ALTER TABLE complaints ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE complaints ADD COLUMN raised_by_tenant UUID REFERENCES tenants (id);
ALTER TABLE complaints ADD CONSTRAINT complaints_raised_by
  CHECK ((created_by IS NULL) <> (raised_by_tenant IS NULL));
ALTER TABLE complaints ADD CONSTRAINT complaints_tenant_raised_own
  CHECK (raised_by_tenant IS NULL OR raised_by_tenant = tenant_id);
ALTER TABLE complaints ADD COLUMN kind TEXT NOT NULL DEFAULT 'complaint' CHECK (kind IN ('complaint', 'request'));
ALTER TABLE complaints ADD COLUMN urgent BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE complaints ADD COLUMN seen_at TIMESTAMPTZ;   -- first time staff opened or acted on it
ALTER TABLE complaints ADD COLUMN seen_by UUID REFERENCES users (id);
CREATE INDEX complaints_raised_by_tenant ON complaints (raised_by_tenant, created_at DESC)
  WHERE raised_by_tenant IS NOT NULL;

-- What was reported (now also who raised it, kind and urgent) never changes.
CREATE OR REPLACE FUNCTION complaint_rules() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A complaint can''t be deleted' USING ERRCODE = 'check_violation', CONSTRAINT = 'complaint_rules';
  END IF;
  IF NEW.property_id <> OLD.property_id OR NEW.category <> OLD.category OR NEW.description <> OLD.description
     OR NEW.room_id IS DISTINCT FROM OLD.room_id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at <> OLD.created_at
     OR NEW.raised_by_tenant IS DISTINCT FROM OLD.raised_by_tenant
     OR NEW.kind <> OLD.kind OR NEW.urgent <> OLD.urgent
     OR (OLD.seen_at IS NOT NULL AND NEW.seen_at IS DISTINCT FROM OLD.seen_at)
     OR (OLD.status = 'resolved')
     OR (OLD.status = 'in_progress' AND NEW.status = 'open') THEN
    RAISE EXCEPTION 'A complaint only moves forward: open → in progress → resolved'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'complaint_rules';
  END IF;
  RETURN NEW;
END;
$$;

-- The thread: messages from the tenant or from staff. Append-only.
CREATE TABLE complaint_messages (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id UUID NOT NULL REFERENCES complaints (id),
  property_id  UUID NOT NULL REFERENCES properties (id),
  body         TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 500),
  from_user    UUID REFERENCES users (id),
  from_tenant  UUID REFERENCES tenants (id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((from_user IS NULL) <> (from_tenant IS NULL))
);
CREATE INDEX complaint_messages_complaint ON complaint_messages (complaint_id, created_at);
CREATE TRIGGER complaint_messages_append_only BEFORE UPDATE OR DELETE ON complaint_messages
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER complaint_messages_no_truncate BEFORE TRUNCATE ON complaint_messages
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- Photos of what is wrong (max 3 per complaint, checked by the server). Kept private.
CREATE TABLE complaint_photos (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id UUID NOT NULL REFERENCES complaints (id),
  property_id  UUID NOT NULL REFERENCES properties (id),
  content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes   INT NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  sha256       TEXT NOT NULL CHECK (length(sha256) = 64),
  storage      TEXT NOT NULL CHECK (storage IN ('db', 'r2')),
  storage_key  TEXT,
  data         BYTEA,
  from_tenant  UUID REFERENCES tenants (id),
  from_user    UUID REFERENCES users (id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((storage = 'db') = (data IS NOT NULL)),
  CHECK ((storage = 'r2') = (storage_key IS NOT NULL)),
  CHECK ((from_user IS NULL) <> (from_tenant IS NULL))
);
CREATE INDEX complaint_photos_complaint ON complaint_photos (complaint_id, created_at);
CREATE TRIGGER complaint_photos_append_only BEFORE UPDATE OR DELETE ON complaint_photos
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- ── Requests that staff decide: correct my details, move out ──────────────
CREATE TABLE tenant_requests (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id   UUID NOT NULL,
  tenant_id     UUID NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('correction', 'move_out')),
  details       TEXT CHECK (length(details) BETWEEN 3 AND 500),
  move_out_date DATE,
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'declined', 'withdrawn')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at     TIMESTAMPTZ,
  closed_by     UUID REFERENCES users (id),
  close_note    TEXT CHECK (length(close_note) <= 300),
  FOREIGN KEY (tenant_id, property_id) REFERENCES tenants (id, property_id),
  CHECK ((kind = 'move_out') = (move_out_date IS NOT NULL)),
  CHECK (kind = 'move_out' OR details IS NOT NULL),
  CHECK ((status = 'open') = (closed_at IS NULL)),
  CHECK (status IN ('open', 'withdrawn') OR closed_by IS NOT NULL)
);
-- One open request of each kind per tenant.
CREATE UNIQUE INDEX tenant_requests_open ON tenant_requests (tenant_id, kind) WHERE status = 'open';
CREATE INDEX tenant_requests_property ON tenant_requests (property_id, status, created_at DESC);

-- ── Alerts for the PG team ────────────────────────────────────────────────
-- Who sees one: everyone with Front desk (complaints, replies) or Tenants (requests) for that PG.
CREATE TABLE staff_alerts (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id       UUID NOT NULL REFERENCES properties (id),
  kind              TEXT NOT NULL CHECK (kind IN ('complaint', 'request', 'reply', 'correction', 'move_out')),
  complaint_id      UUID REFERENCES complaints (id),
  tenant_request_id UUID REFERENCES tenant_requests (id),
  tenant_id         UUID REFERENCES tenants (id),
  title             TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  urgent            BOOLEAN NOT NULL DEFAULT false,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((complaint_id IS NULL) <> (tenant_request_id IS NULL))
);
CREATE INDEX staff_alerts_property ON staff_alerts (property_id, created_at DESC);
CREATE TRIGGER staff_alerts_append_only BEFORE UPDATE OR DELETE ON staff_alerts
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TABLE staff_alert_reads (
  alert_id UUID NOT NULL REFERENCES staff_alerts (id),
  user_id  UUID NOT NULL REFERENCES users (id),
  read_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (alert_id, user_id)
);
