// Shared by the tenant's side and the PG team's side of the tenant app: the request thread,
// photos and team alerts.
import { createHash, randomUUID } from 'node:crypto';
import { badRequest, conflict, notFound } from './http/errors.js';
import { detectImageType, stripJpegMetadata } from './images.js';

export const MAX_PHOTOS = 3; // per request or complaint
export const TENANT_REQUESTS_PER_DAY = 10;
export const TENANT_MESSAGES_PER_DAY = 50;
export const ESCALATE_AFTER_MIN = 120; // nobody opened it: tell the owner and admins
export const ESCALATE_URGENT_AFTER_MIN = 30;

export const firstName = (name) =>
  String(name || '')
    .trim()
    .split(/\s+/)[0] || '';

/** Messages and photos of one complaint, oldest first. Staff names show as the PG's name to tenants. */
export async function threadOf(db, complaintId, { forTenant, pgName }) {
  const [{ rows: msgs }, { rows: photos }] = await Promise.all([
    db.query(
      `SELECT m.id, m.body, m.created_at, m.from_tenant, u.name AS user_name, t.name AS tenant_name
         FROM complaint_messages m LEFT JOIN users u ON u.id = m.from_user LEFT JOIN tenants t ON t.id = m.from_tenant
        WHERE m.complaint_id = $1 ORDER BY m.created_at, m.id`,
      [complaintId],
    ),
    db.query(
      `SELECT id, content_type, size_bytes, created_at, from_tenant IS NOT NULL AS by_tenant
         FROM complaint_photos WHERE complaint_id = $1 ORDER BY created_at, id`,
      [complaintId],
    ),
  ]);
  return {
    messages: msgs.map((m) => ({
      id: m.id,
      body: m.body,
      at: m.created_at,
      by_tenant: Boolean(m.from_tenant),
      by: m.from_tenant ? firstName(m.tenant_name) : forTenant ? pgName : m.user_name,
    })),
    photos: photos.map((p) => ({ id: p.id, at: p.created_at, by_tenant: p.by_tenant })),
  };
}

/** Checks the bytes are really a photo, strips location data from JPEGs, and stores it. */
export async function storePhoto(
  c,
  storage,
  { p, complaint, bytes, contentType, tenantId = null, userId = null },
) {
  const type = detectImageType(Buffer.isBuffer(bytes) ? bytes : null);
  if (!type) throw badRequest('This file is not a photo. Send a JPEG, PNG or WebP picture.');
  if (type !== contentType?.split(';')[0].trim())
    throw badRequest('The photo type doesn’t match its contents. Try taking the photo again.');
  const clean = type === 'image/jpeg' ? stripJpegMetadata(bytes) : bytes;
  const { rows: n } = await c.query(
    'SELECT count(*)::int AS n FROM complaint_photos WHERE complaint_id = $1',
    [complaint.id],
  );
  if (n[0].n >= MAX_PHOTOS) throw conflict(`Up to ${MAX_PHOTOS} photos can be added`);
  const sha256 = createHash('sha256').update(clean).digest('hex');
  const stored = await storage.put(
    `${p.account_id}/${p.id}/complaints/${complaint.id}/${randomUUID()}`,
    clean,
    type,
  );
  const { rows } = await c.query(
    `INSERT INTO complaint_photos (complaint_id, property_id, content_type, size_bytes, sha256, storage,
                                   storage_key, data, from_tenant, from_user)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id, created_at`,
    [
      complaint.id,
      p.id,
      type,
      clean.length,
      sha256,
      stored.storage,
      stored.storage_key,
      stored.data,
      tenantId,
      userId,
    ],
  );
  return rows[0];
}

/** Sends a photo's bytes: private, never cached, never sniffed as anything but a picture. */
export async function sendPhoto(db, storage, res, complaintId, photoId) {
  const { rows } = await db.query('SELECT * FROM complaint_photos WHERE id = $1 AND complaint_id = $2', [
    photoId,
    complaintId,
  ]);
  if (!rows[0]) throw notFound('Photo');
  const bytes = await storage.get(rows[0]);
  res.set({
    'Content-Type': rows[0].content_type,
    'Content-Length': String(bytes.length),
    'Cache-Control': 'private, no-store',
    'Content-Disposition': 'inline',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(bytes);
}

/** One alert for the PG team (shown in the bell). */
export function addAlert(
  c,
  { propertyId, kind, complaintId = null, requestId = null, tenantId, title, urgent = false },
) {
  return c.query(
    `INSERT INTO staff_alerts (property_id, kind, complaint_id, tenant_request_id, tenant_id, title, urgent)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [propertyId, kind, complaintId, requestId, tenantId, title.slice(0, 200), urgent],
  );
}
