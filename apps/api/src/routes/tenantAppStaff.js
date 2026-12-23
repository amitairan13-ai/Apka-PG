// The PG team's side of the tenant app: send a tenant their link (or switch it off), read and reply
// to a request's thread, decide correction / move-out requests, and the bell (alerts).
import express from 'express';
import { z } from 'zod';
import { audit } from '../audit.js';
import { withTransaction } from '../db/tx.js';
import { AppError, conflict, notFound } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { MAX_IMAGE_BYTES } from '../images.js';
import {
  accessFor,
  listProperties,
  loadProperty,
  parseId,
  requirePermission,
  requireUser,
} from '../auth/middleware.js';
import { accessOf, newToken, revokeLink } from '../auth/tenantSessions.js';
import { createHash } from 'node:crypto';
import { optionalText, text, uuid } from '../schemas.js';
import { BED_LABEL } from './dues.js';
import { loadTenantRow } from './money.js';
import {
  ESCALATE_AFTER_MIN,
  ESCALATE_URGENT_AFTER_MIN,
  firstName,
  sendPhoto,
  storePhoto,
  threadOf,
} from '../tenantApp.js';

const messageBody = z.object({ body: text('Message', 500) });
const closeBody = z.object({
  status: z.enum(['done', 'declined'], { error: 'Choose done or declined' }),
  note: optionalText('Note', 300),
});
const readBody = z.object({ ids: z.array(uuid).max(200).optional(), all: z.boolean().optional() });

/** What the owner sends on WhatsApp. */
export const appLinkText = ({ tenantName, pgName, url }) =>
  `Hi ${firstName(tenantName)}, this is ${pgName}.\n` +
  `See your bills, payments and notices, and send us requests, in your tenant app:\n${url}\n` +
  'Open it on your phone and type the last 4 digits of your mobile number. Please don’t share this link.';

export function tenantAppStaffRoutes({ pool, config, storage }) {
  const r = express.Router({ mergeParams: true });
  const pg = (db, req) => loadProperty(db, req.user, req.params.propertyId);
  const tx = (fn) => withTransaction(pool, fn, { isolation: 'read committed' });

  // ── The tenant's personal link ────────────────────────────────────────
  const linkStatus = async (db, tenantId) => {
    const { rows } = await db.query(
      `SELECT l.id, l.created_at, l.first_used_at,
              (SELECT count(*)::int FROM tenant_sessions s
                WHERE s.link_id = l.id AND s.revoked_at IS NULL AND s.expires_at > now()) AS phones,
              (SELECT max(s.last_seen_at) FROM tenant_sessions s WHERE s.link_id = l.id) AS last_seen_at
         FROM tenant_app_links l WHERE l.tenant_id = $1 AND l.revoked_at IS NULL`,
      [tenantId],
    );
    const l = rows[0];
    return l
      ? {
          live: true,
          created_at: l.created_at,
          first_used_at: l.first_used_at,
          phones: l.phones,
          last_seen_at: l.last_seen_at,
        }
      : { live: false };
  };

  r.get('/tenants/:tenantId/app-link', requirePermission('tenant.view'), async (req, res) => {
    const p = await pg(pool, req);
    const t = await loadTenantRow(pool, p.id, req.params.tenantId);
    res.json({
      ...(await linkStatus(pool, t.id)),
      can_use: Boolean(accessOf(t)),
      configured: Boolean(config.tenantAppUrl),
    });
  });

  // A new link. Any older link stops working, and phones signed in with it are signed out.
  r.post('/tenants/:tenantId/app-link', requirePermission('tenant.manage'), async (req, res) => {
    if (!config.tenantAppUrl)
      throw conflict(
        'The tenant app’s address is not set yet (TENANT_APP_URL on the server). Ask Apka PG support.',
      );
    const out = await tx(async (c) => {
      const p = await pg(c, req);
      const t = await loadTenantRow(c, p.id, req.params.tenantId);
      await c.query('SELECT id FROM tenants WHERE id = $1 FOR UPDATE', [t.id]);
      if (!accessOf(t))
        throw conflict(
          t.status === 'cancelled'
            ? 'This booking was cancelled, so there is no app to send'
            : 'This tenant moved out more than 90 days ago, so the app is closed for them',
        );
      const { rows: old } = await c.query(
        'SELECT id FROM tenant_app_links WHERE tenant_id = $1 AND revoked_at IS NULL',
        [t.id],
      );
      if (old[0]) await revokeLink(c, old[0].id, req.user.id);
      const token = newToken();
      await c.query(
        `INSERT INTO tenant_app_links (property_id, tenant_id, token_hash, created_by) VALUES ($1, $2, $3, $4)`,
        [p.id, t.id, createHash('sha256').update(token).digest('hex'), req.user.id],
      );
      await audit(c, req, 'tenant_app.link_new', {
        propertyId: p.id,
        detail: { tenant_id: t.id, name: t.name, replaced: Boolean(old[0]) },
      });
      const url = `${config.tenantAppUrl}/t/${token}`;
      return {
        url,
        whatsapp_text: appLinkText({ tenantName: t.name, pgName: p.name, url }),
        mobile: t.mobile,
        replaced: Boolean(old[0]),
      };
    });
    res.status(201).json(out);
  });

  r.post('/tenants/:tenantId/app-link/off', requirePermission('tenant.manage'), async (req, res) => {
    await tx(async (c) => {
      const p = await pg(c, req);
      const t = await loadTenantRow(c, p.id, req.params.tenantId);
      const { rows } = await c.query(
        'SELECT id FROM tenant_app_links WHERE tenant_id = $1 AND revoked_at IS NULL',
        [t.id],
      );
      if (!rows[0]) return;
      await revokeLink(c, rows[0].id, req.user.id);
      await audit(c, req, 'tenant_app.link_off', {
        propertyId: p.id,
        detail: { tenant_id: t.id, name: t.name },
      });
    });
    res.json({ live: false });
  });

  // ── A complaint or request: its thread and photos ─────────────────────
  const loadComplaint = async (c, p, id, { lock = false } = {}) => {
    const { rows } = await c.query(
      `SELECT * FROM complaints WHERE id = $1 AND property_id = $2 ${lock ? 'FOR UPDATE' : ''}`,
      [parseId(id, 'Complaint'), p.id],
    );
    if (!rows[0]) throw notFound('Complaint');
    return rows[0];
  };
  // Someone in the team has opened it: it no longer escalates to the owner.
  const markSeen = (c, cp, userId) =>
    cp.seen_at || cp.status === 'resolved'
      ? null
      : c.query('UPDATE complaints SET seen_at = now(), seen_by = $2 WHERE id = $1 AND seen_at IS NULL', [
          cp.id,
          userId,
        ]);

  r.get('/complaints/:complaintId/thread', requirePermission('desk.view'), async (req, res) => {
    const p = await pg(pool, req);
    const cp = await loadComplaint(pool, p, req.params.complaintId);
    await markSeen(pool, cp, req.user.id);
    res.json(await threadOf(pool, cp.id, { forTenant: false }));
  });

  r.post(
    '/complaints/:complaintId/messages',
    requirePermission('desk.manage'),
    validate({ body: messageBody }),
    async (req, res) => {
      const out = await tx(async (c) => {
        const p = await pg(c, req);
        const cp = await loadComplaint(c, p, req.params.complaintId, { lock: true });
        if (cp.status === 'resolved') throw conflict('This complaint is already resolved');
        await markSeen(c, cp, req.user.id);
        await c.query(
          'INSERT INTO complaint_messages (complaint_id, property_id, body, from_user) VALUES ($1, $2, $3, $4)',
          [cp.id, p.id, req.valid.body.body, req.user.id],
        );
        await audit(c, req, 'complaint.message', {
          propertyId: p.id,
          detail: { complaint_id: cp.id, category: cp.category, text: req.valid.body.body },
        });
        return threadOf(c, cp.id, { forTenant: false });
      });
      res.status(201).json(out);
    },
  );

  r.post(
    '/complaints/:complaintId/photos',
    requirePermission('desk.manage'),
    express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: MAX_IMAGE_BYTES }),
    async (req, res) => {
      const out = await tx(async (c) => {
        const p = await pg(c, req);
        const cp = await loadComplaint(c, p, req.params.complaintId, { lock: true });
        if (cp.status === 'resolved') throw conflict('This complaint is already resolved');
        const ph = await storePhoto(c, storage, {
          p,
          complaint: cp,
          bytes: req.body,
          contentType: req.get('content-type'),
          userId: req.user.id,
        });
        await audit(c, req, 'complaint.photo', {
          propertyId: p.id,
          detail: { complaint_id: cp.id, photo_id: ph.id },
        });
        return ph;
      });
      res.status(201).json({ id: out.id, at: out.created_at });
    },
  );

  r.get('/complaints/:complaintId/photos/:photoId', requirePermission('desk.view'), async (req, res) => {
    const p = await pg(pool, req);
    const cp = await loadComplaint(pool, p, req.params.complaintId);
    await sendPhoto(pool, storage, res, cp.id, parseId(req.params.photoId, 'Photo'));
  });

  // ── Correction and move-out requests ──────────────────────────────────
  r.get('/tenant-requests', requirePermission('tenant.view'), async (req, res) => {
    const p = await pg(pool, req);
    const { rows } = await pool.query(
      `SELECT q.*, t.name AS tenant_name, ${BED_LABEL} AS bed_label, u.name AS closed_by_name
         FROM tenant_requests q JOIN tenants t ON t.id = q.tenant_id LEFT JOIN users u ON u.id = q.closed_by
        WHERE q.property_id = $1 AND (q.status = 'open' OR q.closed_at > now() - interval '60 days')
        ORDER BY q.status <> 'open', q.created_at DESC LIMIT 300`,
      [p.id],
    );
    res.json({
      requests: rows.map((q) => ({
        id: q.id,
        kind: q.kind,
        details: q.details,
        move_out_date: q.move_out_date,
        status: q.status,
        created_at: q.created_at,
        closed_at: q.closed_at,
        closed_by: q.closed_by_name,
        close_note: q.close_note,
        tenant: { id: q.tenant_id, name: q.tenant_name, bed_label: q.bed_label },
      })),
    });
  });

  r.post(
    '/tenant-requests/:requestId/close',
    requirePermission('tenant.manage'),
    validate({ body: closeBody }),
    async (req, res) => {
      const b = req.valid.body;
      const out = await tx(async (c) => {
        const p = await pg(c, req);
        const { rows } = await c.query(
          `UPDATE tenant_requests SET status = $3, closed_at = now(), closed_by = $4, close_note = $5
            WHERE id = $1 AND property_id = $2 AND status = 'open' RETURNING *`,
          [parseId(req.params.requestId, 'Request'), p.id, b.status, req.user.id, b.note || null],
        );
        if (!rows[0]) throw conflict('This request is already closed, or the tenant withdrew it. Reload.');
        await audit(c, req, 'tenant_request.close', {
          propertyId: p.id,
          detail: {
            request_id: rows[0].id,
            kind: rows[0].kind,
            tenant_id: rows[0].tenant_id,
            status: b.status,
            note: b.note,
          },
        });
        return rows[0];
      });
      res.json({ id: out.id, status: out.status, closed_at: out.closed_at });
    },
  );

  return r;
}

/** The bell: alerts from every PG this person may see (Front desk for complaints, Tenants for requests). */
export function alertRoutes({ pool }) {
  const r = express.Router();
  r.use(requireUser);

  const scope = async (user) => {
    const pgs = (await listProperties(pool, user)).filter((p) => !p.archived_at);
    const desk = [];
    const tenants = [];
    const escalate = [];
    for (const p of pgs) {
      const a = accessFor(user, p.id);
      if (!a) continue;
      if (a.perms.has('desk.view')) desk.push(p.id);
      if (a.perms.has('tenant.view')) tenants.push(p.id);
      if (a.role === 'owner' || a.role === 'admin') escalate.push(p.id);
    }
    return { pgs, desk, tenants, escalate };
  };
  const VISIBLE = `((a.kind IN ('complaint', 'request', 'reply') AND a.property_id = ANY($2::uuid[]))
                 OR (a.kind IN ('correction', 'move_out') AND a.property_id = ANY($3::uuid[])))`;

  r.get('/', async (req, res) => {
    const s = await scope(req.user);
    const names = new Map(s.pgs.map((p) => [p.id, p.name]));
    const [{ rows }, { rows: unread }, { rows: late }] = await Promise.all([
      pool.query(
        `SELECT a.*, (r.alert_id IS NOT NULL) AS read FROM staff_alerts a
           LEFT JOIN staff_alert_reads r ON r.alert_id = a.id AND r.user_id = $1
          WHERE ${VISIBLE} AND a.created_at > now() - interval '30 days'
          ORDER BY a.created_at DESC LIMIT 50`,
        [req.user.id, s.desk, s.tenants],
      ),
      pool.query(
        `SELECT count(*)::int AS n FROM staff_alerts a
          WHERE ${VISIBLE} AND a.created_at > now() - interval '30 days'
            AND NOT EXISTS (SELECT 1 FROM staff_alert_reads r WHERE r.alert_id = a.id AND r.user_id = $1)`,
        [req.user.id, s.desk, s.tenants],
      ),
      // Raised by a tenant and nobody has opened it: 2 hours (urgent: 30 minutes) → owner and admins.
      pool.query(
        `SELECT c.id, c.property_id, c.category, c.description, c.urgent, c.created_at, t.name AS tenant_name
           FROM complaints c JOIN tenants t ON t.id = c.tenant_id
          WHERE c.property_id = ANY($1::uuid[]) AND c.raised_by_tenant IS NOT NULL AND c.status = 'open'
            AND c.seen_at IS NULL
            AND c.created_at < now() - make_interval(mins => CASE WHEN c.urgent THEN $2::int ELSE $3::int END)
          ORDER BY c.created_at LIMIT 50`,
        [s.escalate.filter((id) => s.desk.includes(id)), ESCALATE_URGENT_AFTER_MIN, ESCALATE_AFTER_MIN],
      ),
    ]);
    res.json({
      unread: unread[0].n,
      alerts: rows.map((a) => ({
        id: a.id,
        kind: a.kind,
        title: a.title,
        urgent: a.urgent,
        read: a.read,
        created_at: a.created_at,
        complaint_id: a.complaint_id,
        request_id: a.tenant_request_id,
        tenant_id: a.tenant_id,
        pg: { id: a.property_id, name: names.get(a.property_id) },
      })),
      waiting: late.map((c) => ({
        complaint_id: c.id,
        category: c.category,
        description: c.description,
        urgent: c.urgent,
        created_at: c.created_at,
        tenant_name: c.tenant_name,
        pg: { id: c.property_id, name: names.get(c.property_id) },
      })),
    });
  });

  r.post('/read', validate({ body: readBody }), async (req, res) => {
    const b = req.valid.body;
    if (!b.all && !b.ids?.length) throw new AppError(400, 'BAD_REQUEST', 'Say which alerts were read');
    const s = await scope(req.user);
    await pool.query(
      `INSERT INTO staff_alert_reads (alert_id, user_id)
       SELECT a.id, $1 FROM staff_alerts a
        WHERE ${VISIBLE} AND ($4 OR a.id = ANY($5::uuid[]))
          AND NOT EXISTS (SELECT 1 FROM staff_alert_reads r WHERE r.alert_id = a.id AND r.user_id = $1)
       ON CONFLICT DO NOTHING`,
      [req.user.id, s.desk, s.tenants, Boolean(b.all), b.ids ?? []],
    );
    res.json({ ok: true });
  });

  return r;
}
