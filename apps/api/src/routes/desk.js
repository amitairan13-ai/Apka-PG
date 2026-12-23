// Front desk (complaints, visitor log, notice board) and expenses (brief §6, milestone 7).
// Nothing is deleted: a complaint moves forward to resolved, a visitor is signed out, a notice is
// taken down (kept), a wrong expense is voided with a reason. The database enforces the same.
import express from 'express';
import { z } from 'zod';
import { audit } from '../audit.js';
import { addMonthsYm } from '../billing.js';
import { monthName } from '../generate.js';
import { todayIndia } from '../dates.js';
import { inOrder, withTransaction } from '../db/tx.js';
import { AppError, badRequest, conflict, notFound } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { MODES } from '../ledger.js';
import { allowed, loadProperty, parseId, requirePermission } from '../auth/middleware.js';
import { mobileOrEmpty, optionalText, text, uuid } from '../schemas.js';
import { date } from '../tenantRules.js';
import { BED_LABEL } from './dues.js';
import { amount, checkEntryDate, idempotencyKey } from './money.js';

export const COMPLAINT_CATEGORIES = [
  'plumbing',
  'electrical',
  'wifi',
  'cleaning',
  'furniture',
  'food',
  'ac',
  'other',
];
export const EXPENSE_CATEGORIES = [
  'food',
  'salary',
  'electricity',
  'water',
  'tanker',
  'internet',
  'repairs',
  'cleaning',
  'building_rent',
  'gas',
  'other',
];
const STATUS_ORDER = ['open', 'in_progress', 'resolved'];
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

const fieldError = (status, field, message) =>
  new AppError(status, status === 409 ? 'CONFLICT' : 'VALIDATION', message, {
    fields: [{ field: `body.${field}`, message }],
  });

const optionalId = z
  .union([uuid, z.literal(''), z.null()])
  .optional()
  .transform((v) => v || null);
const complaintBody = z.object({
  category: z.enum(COMPLAINT_CATEGORIES, { error: 'Choose what kind of problem' }),
  description: text('What is wrong', 500, { min: 3 }),
  room_id: optionalId,
  tenant_id: optionalId,
  assignee_id: optionalId,
});
const version = z.number({ error: 'Reload and try again' }).int().min(1);
const statusBody = z.object({
  version,
  status: z.enum(['in_progress', 'resolved'], { error: 'Choose in progress or resolved' }),
});
const assignBody = z.object({ version, assignee_id: optionalId });
const visitorBody = z.object({
  name: text('Visitor name', 80, { min: 2 }),
  mobile: mobileOrEmpty,
  tenant_id: optionalId,
});
const noticeBody = z.object({ text: text('Notice', 500, { min: 3 }) });
const expenseBody = z.object({
  date: date('Date'),
  category: z.enum(EXPENSE_CATEGORIES, { error: 'Choose a category' }),
  amount,
  note: optionalText('Note', 200),
  mode: z.enum(MODES, { error: 'Choose how it was paid' }).optional(),
  idempotency_key: idempotencyKey,
});
const voidBody = z.object({ reason: text('Reason', 300) });
const monthQuery = z.object({ month: z.string().regex(MONTH, 'Choose a month').optional() });

/** People who can be given a complaint: active staff of this PG, and the owner. */
async function assignees(db, p) {
  const { rows } = await db.query(
    `SELECT u.id, u.name,
            CASE WHEN u.role = 'owner' THEN 'owner'
                 ELSE (SELECT pa.role FROM property_access pa WHERE pa.user_id = u.id
                          AND (pa.property_id = $2 OR pa.property_id IS NULL)
                        ORDER BY pa.property_id NULLS LAST LIMIT 1) END AS role
       FROM users u
      WHERE u.account_id = $1 AND u.active
        AND (u.role = 'owner' OR EXISTS (SELECT 1 FROM property_access pa WHERE pa.user_id = u.id
                                          AND (pa.property_id = $2 OR pa.property_id IS NULL)))
      ORDER BY u.role = 'owner' DESC, lower(u.name)`,
    [p.account_id, p.id],
  );
  return rows;
}

async function checkAssignee(db, p, id) {
  if (!id) return;
  if (!(await assignees(db, p)).some((u) => u.id === id))
    throw fieldError(400, 'assignee_id', 'Choose someone who works at this PG');
}

async function checkTenant(db, p, id, { current = true } = {}) {
  if (!id) return null;
  const { rows } = await db.query(
    `SELECT id, name, status FROM tenants WHERE id = $1 AND property_id = $2${current ? " AND status = 'active'" : ''}`,
    [id, p.id],
  );
  if (!rows[0]) throw fieldError(400, 'tenant_id', 'Choose a tenant of this PG');
  return rows[0];
}

async function checkRoom(db, p, id) {
  if (!id) return null;
  const { rows } = await db.query(
    'SELECT id, room_no FROM rooms WHERE id = $1 AND property_id = $2 AND NOT archived',
    [id, p.id],
  );
  if (!rows[0]) throw fieldError(400, 'room_id', 'Choose a room of this PG');
  return rows[0];
}

const COMPLAINT_SQL =
  `SELECT c.*, r.room_no, t.name AS tenant_name, a.name AS assignee_name, cb.name AS created_by_name
  FROM complaints c LEFT JOIN rooms r ON r.id = c.room_id LEFT JOIN tenants t ON t.id = c.tenant_id
  LEFT JOIN users a ON a.id = c.assignee_id LEFT JOIN users cb ON cb.id = c.created_by`.replace(
    'SELECT c.*,',
    `SELECT c.*, (SELECT count(*)::int FROM complaint_messages m WHERE m.complaint_id = c.id) AS message_count,
  (SELECT count(*)::int FROM complaint_photos ph WHERE ph.complaint_id = c.id) AS photo_count,`,
  );

const publicComplaint = (c) => ({
  id: c.id,
  category: c.category,
  description: c.description,
  status: c.status,
  room: c.room_id ? { id: c.room_id, room_no: c.room_no } : null,
  tenant: c.tenant_id ? { id: c.tenant_id, name: c.tenant_name } : null,
  assignee: c.assignee_id ? { id: c.assignee_id, name: c.assignee_name } : null,
  // Raised by a staff member, or by the tenant in the tenant app.
  created_by: c.raised_by_tenant ? c.tenant_name : c.created_by_name,
  by_tenant: Boolean(c.raised_by_tenant),
  kind: c.kind,
  urgent: c.urgent,
  seen: Boolean(c.seen_at || !c.raised_by_tenant),
  message_count: c.message_count ?? 0,
  photo_count: c.photo_count ?? 0,
  created_at: c.created_at,
  started_at: c.started_at,
  resolved_at: c.resolved_at,
  version: c.version,
});

const publicExpense = (e) => ({
  id: e.id,
  date: e.expense_date,
  category: e.category,
  amount: Number(e.amount),
  note: e.note,
  mode: e.mode,
  created_by: e.created_by_name,
  created_at: e.created_at,
  voided: e.voided_at ? { at: e.voided_at, by: e.voided_by_name, reason: e.void_reason } : null,
});

export function deskRoutes({ pool }) {
  const r = express.Router({ mergeParams: true });
  const pg = (db, req) => loadProperty(db, req.user, req.params.propertyId);
  const tx = (fn) => withTransaction(pool, fn, { isolation: 'read committed' });

  // ── Desk: everything on one screen ────────────────────────────────────
  r.get('/desk', requirePermission('desk.view'), async (req, res) => {
    const p = await pg(pool, req);
    const today = todayIndia();
    const [complaints, visitors, notices, staff, rooms, tenants] = await inOrder([
      () =>
        pool.query(
          `${COMPLAINT_SQL} WHERE c.property_id = $1
             AND (c.status <> 'resolved' OR c.resolved_at > now() - interval '60 days')
           ORDER BY c.status = 'resolved', c.created_at DESC LIMIT 300`,
          [p.id],
        ),
      () =>
        pool.query(
          `SELECT v.*, t.name AS tenant_name FROM visitors v LEFT JOIN tenants t ON t.id = v.tenant_id
            WHERE v.property_id = $1 AND (v.out_at IS NULL OR v.in_at > now() - interval '7 days')
            ORDER BY v.out_at IS NOT NULL, v.in_at DESC LIMIT 300`,
          [p.id],
        ),
      () =>
        pool.query(
          `SELECT n.id, n.body, n.posted_at, u.name AS posted_by FROM board_notices n JOIN users u ON u.id = n.posted_by
            WHERE n.property_id = $1 AND n.removed_at IS NULL ORDER BY n.posted_at DESC LIMIT 50`,
          [p.id],
        ),
      () => assignees(pool, p),
      () => pool.query('SELECT id, room_no FROM rooms WHERE property_id = $1 AND NOT archived', [p.id]),
      () =>
        pool.query(
          `SELECT t.id, t.name, ${BED_LABEL} AS bed_label FROM tenants t
            WHERE t.property_id = $1 AND t.status = 'active' AND t.move_in <= $2 ORDER BY lower(t.name)`,
          [p.id, today],
        ),
    ]);
    res.json({
      complaints: complaints.rows.map(publicComplaint),
      visitors: visitors.rows.map((v) => ({
        id: v.id,
        name: v.name,
        mobile: v.mobile,
        tenant: v.tenant_id ? { id: v.tenant_id, name: v.tenant_name } : null,
        in_at: v.in_at,
        out_at: v.out_at,
      })),
      notices: notices.rows,
      staff,
      rooms: rooms.rows.sort((a, b) => a.room_no.localeCompare(b.room_no, 'en', { numeric: true })),
      tenants: tenants.rows,
    });
  });

  // ── Complaints ─────────────────────────────────────────────────────────
  r.post(
    '/complaints',
    requirePermission('desk.manage'),
    validate({ body: complaintBody }),
    async (req, res) => {
      const b = req.valid.body;
      const out = await tx(async (c) => {
        const p = await pg(c, req);
        const room = await checkRoom(c, p, b.room_id);
        await checkTenant(c, p, b.tenant_id);
        await checkAssignee(c, p, b.assignee_id);
        const { rows } = await c.query(
          `INSERT INTO complaints (property_id, room_id, tenant_id, category, description, assignee_id, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [p.id, b.room_id, b.tenant_id, b.category, b.description, b.assignee_id, req.user.id],
        );
        await audit(c, req, 'complaint.create', {
          propertyId: p.id,
          detail: { category: b.category, room_no: room?.room_no, text: b.description },
        });
        return (await c.query(`${COMPLAINT_SQL} WHERE c.id = $1`, [rows[0].id])).rows[0];
      });
      res.status(201).json(publicComplaint(out));
    },
  );

  const loadComplaint = async (c, p, id) => {
    const { rows } = await c.query('SELECT * FROM complaints WHERE id = $1 AND property_id = $2 FOR UPDATE', [
      parseId(id, 'Complaint'),
      p.id,
    ]);
    if (!rows[0]) throw notFound('Complaint');
    return rows[0];
  };
  const stale = () => conflict('Someone else changed this complaint. Reload and try again.');

  r.post(
    '/complaints/:complaintId/status',
    requirePermission('desk.manage'),
    validate({ body: statusBody }),
    async (req, res) => {
      const b = req.valid.body;
      const out = await tx(async (c) => {
        const p = await pg(c, req);
        const cp = await loadComplaint(c, p, req.params.complaintId);
        if (cp.version !== b.version) throw stale();
        if (STATUS_ORDER.indexOf(b.status) <= STATUS_ORDER.indexOf(cp.status))
          throw conflict(
            cp.status === 'resolved'
              ? 'This complaint is already resolved'
              : 'A complaint only moves forward',
          );
        await c.query(
          `UPDATE complaints SET status = $2, version = version + 1,
                  started_at = coalesce(started_at, now()),
                  resolved_at = CASE WHEN $2 = 'resolved' THEN now() END,
                  resolved_by = CASE WHEN $2 = 'resolved' THEN $3::uuid END,
                  seen_at = coalesce(seen_at, now()), seen_by = coalesce(seen_by, $3::uuid)
            WHERE id = $1`,
          [cp.id, b.status, req.user.id],
        );
        await audit(c, req, 'complaint.status', {
          propertyId: p.id,
          detail: { category: cp.category, status: b.status, text: cp.description },
        });
        return (await c.query(`${COMPLAINT_SQL} WHERE c.id = $1`, [cp.id])).rows[0];
      });
      res.json(publicComplaint(out));
    },
  );

  r.post(
    '/complaints/:complaintId/assign',
    requirePermission('desk.manage'),
    validate({ body: assignBody }),
    async (req, res) => {
      const b = req.valid.body;
      const out = await tx(async (c) => {
        const p = await pg(c, req);
        const cp = await loadComplaint(c, p, req.params.complaintId);
        if (cp.version !== b.version) throw stale();
        if (cp.status === 'resolved') throw conflict('This complaint is already resolved');
        await checkAssignee(c, p, b.assignee_id);
        await c.query('UPDATE complaints SET assignee_id = $2, version = version + 1 WHERE id = $1', [
          cp.id,
          b.assignee_id,
        ]);
        await audit(c, req, 'complaint.assign', { propertyId: p.id, detail: { category: cp.category } });
        return (await c.query(`${COMPLAINT_SQL} WHERE c.id = $1`, [cp.id])).rows[0];
      });
      res.json(publicComplaint(out));
    },
  );

  // ── Visitors ───────────────────────────────────────────────────────────
  r.post('/visitors', requirePermission('desk.manage'), validate({ body: visitorBody }), async (req, res) => {
    const b = req.valid.body;
    const out = await tx(async (c) => {
      const p = await pg(c, req);
      await checkTenant(c, p, b.tenant_id);
      const { rows } = await c.query(
        `INSERT INTO visitors (property_id, tenant_id, name, mobile, in_by) VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name, mobile, tenant_id, in_at, out_at`,
        [p.id, b.tenant_id, b.name, b.mobile ?? null, req.user.id],
      );
      await audit(c, req, 'visitor.in', { propertyId: p.id, detail: { name: b.name } });
      return rows[0];
    });
    res.status(201).json(out);
  });

  r.post('/visitors/:visitorId/out', requirePermission('desk.manage'), async (req, res) => {
    const out = await tx(async (c) => {
      const p = await pg(c, req);
      const { rows } = await c.query('SELECT * FROM visitors WHERE id = $1 AND property_id = $2 FOR UPDATE', [
        parseId(req.params.visitorId, 'Visitor'),
        p.id,
      ]);
      const v = rows[0];
      if (!v) throw notFound('Visitor');
      if (v.out_at) return { ...v, repeat: true }; // signed out already (double tap): nothing to do
      const { rows: done } = await c.query(
        'UPDATE visitors SET out_at = greatest(now(), in_at), out_by = $2 WHERE id = $1 RETURNING *',
        [v.id, req.user.id],
      );
      await audit(c, req, 'visitor.out', { propertyId: p.id, detail: { name: v.name } });
      return done[0];
    });
    res.json({ id: out.id, name: out.name, in_at: out.in_at, out_at: out.out_at });
  });

  // ── Notice board ───────────────────────────────────────────────────────
  r.post('/notices', requirePermission('desk.manage'), validate({ body: noticeBody }), async (req, res) => {
    const out = await tx(async (c) => {
      const p = await pg(c, req);
      const { rows: live } = await c.query(
        'SELECT count(*)::int AS n FROM board_notices WHERE property_id = $1 AND removed_at IS NULL',
        [p.id],
      );
      if (live[0].n >= 50) throw conflict('Take down an old notice first (50 at most)');
      const { rows } = await c.query(
        'INSERT INTO board_notices (property_id, body, posted_by) VALUES ($1, $2, $3) RETURNING id, body, posted_at',
        [p.id, req.valid.body.text, req.user.id],
      );
      await audit(c, req, 'notice.post', { propertyId: p.id, detail: { text: req.valid.body.text } });
      return rows[0];
    });
    res.status(201).json(out);
  });

  r.post('/notices/:noticeId/remove', requirePermission('desk.manage'), async (req, res) => {
    await tx(async (c) => {
      const p = await pg(c, req);
      const { rows } = await c.query(
        'SELECT * FROM board_notices WHERE id = $1 AND property_id = $2 FOR UPDATE',
        [parseId(req.params.noticeId, 'Notice'), p.id],
      );
      if (!rows[0]) throw notFound('Notice');
      if (rows[0].removed_at) return;
      await c.query('UPDATE board_notices SET removed_at = now(), removed_by = $2 WHERE id = $1', [
        rows[0].id,
        req.user.id,
      ]);
      await audit(c, req, 'notice.remove', { propertyId: p.id, detail: { text: rows[0].body } });
    });
    res.json({ removed: true });
  });

  // ── Expenses ───────────────────────────────────────────────────────────
  const EXPENSE_SQL = `SELECT e.*, u.name AS created_by_name, v.name AS voided_by_name
    FROM expenses e JOIN users u ON u.id = e.created_by LEFT JOIN users v ON v.id = e.voided_by`;

  r.get('/expenses', requirePermission('expense.view'), validate({ query: monthQuery }), async (req, res) => {
    const p = await pg(pool, req);
    const today = todayIndia();
    const ym = req.valid.query.month || today.slice(0, 7);
    if (ym > addMonthsYm(today.slice(0, 7), 1)) throw badRequest('Choose this month or an earlier one');
    const start = `${ym}-01`;
    const [entries, collected] = await inOrder([
      () =>
        pool.query(
          `${EXPENSE_SQL} WHERE e.property_id = $1 AND e.expense_date >= $2::date
             AND e.expense_date < ($2::date + interval '1 month')
           ORDER BY e.expense_date DESC, e.created_at DESC`,
          [p.id, start],
        ),
      () =>
        pool.query(
          `SELECT coalesce(sum(-l.amount), 0)::bigint AS total FROM ledger l
            WHERE l.property_id = $1 AND l.bucket = 'dues' AND l.kind = 'payment'
              AND NOT EXISTS (SELECT 1 FROM ledger x WHERE x.reverses_id = l.id)
              AND l.entry_date >= $2::date AND l.entry_date < ($2::date + interval '1 month')`,
          [p.id, start],
        ),
    ]);
    const list = entries.rows.map(publicExpense);
    const live = list.filter((e) => !e.voided);
    const byCat = new Map();
    for (const e of live) byCat.set(e.category, (byCat.get(e.category) || 0) + e.amount);
    const spent = live.reduce((s, e) => s + e.amount, 0);
    const got = Number(collected.rows[0].total);
    res.json({
      month: ym,
      month_name: monthName(ym),
      totals: { spent, collected: got, surplus: got - spent, count: live.length },
      by_category: [...byCat]
        .map(([category, amt]) => ({ category, amount: amt }))
        .sort((a, b) => b.amount - a.amount),
      entries: list,
    });
  });

  r.post(
    '/expenses',
    requirePermission('expense.manage'),
    validate({ body: expenseBody }),
    async (req, res) => {
      const b = req.valid.body;
      checkEntryDate(allowed(req, 'money.backdate'), b.date);
      const out = await tx(async (c) => {
        const p = await pg(c, req);
        // Same key again (a double tap or a retry after a timeout): give back the first one.
        await c.query("SELECT pg_advisory_xact_lock(hashtext('exp:' || $1 || ':' || $2))", [
          p.id,
          b.idempotency_key,
        ]);
        const { rows: seen } = await c.query(
          `${EXPENSE_SQL} WHERE e.property_id = $1 AND e.idempotency_key = $2`,
          [p.id, b.idempotency_key],
        );
        if (seen[0]) {
          const e = seen[0];
          if (Number(e.amount) !== b.amount || e.category !== b.category || e.expense_date !== b.date)
            throw conflict('This form was already saved with other details. Reload and try again.');
          return { row: e, repeat: true };
        }
        const { rows } = await c.query(
          `INSERT INTO expenses (account_id, property_id, expense_date, category, amount, note, mode, idempotency_key, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [
            p.account_id,
            p.id,
            b.date,
            b.category,
            b.amount,
            b.note || '',
            b.mode ?? null,
            b.idempotency_key,
            req.user.id,
          ],
        );
        await audit(c, req, 'expense.create', {
          propertyId: p.id,
          detail: { category: b.category, amount: b.amount, text: b.note || '' },
        });
        return {
          row: (await c.query(`${EXPENSE_SQL} WHERE e.id = $1`, [rows[0].id])).rows[0],
          repeat: false,
        };
      });
      res.status(out.repeat ? 200 : 201).json(publicExpense(out.row));
    },
  );

  r.post(
    '/expenses/:expenseId/void',
    requirePermission('expense.manage'),
    validate({ body: voidBody }),
    async (req, res) => {
      const out = await tx(async (c) => {
        const p = await pg(c, req);
        const { rows } = await c.query(
          'SELECT * FROM expenses WHERE id = $1 AND property_id = $2 FOR UPDATE',
          [parseId(req.params.expenseId, 'Expense'), p.id],
        );
        const e = rows[0];
        if (!e) throw notFound('Expense');
        if (e.voided_at) throw conflict('This expense is already voided');
        await c.query(
          'UPDATE expenses SET voided_at = now(), voided_by = $2, void_reason = $3 WHERE id = $1',
          [e.id, req.user.id, req.valid.body.reason],
        );
        await audit(c, req, 'expense.void', {
          propertyId: p.id,
          detail: { category: e.category, amount: Number(e.amount), reason: req.valid.body.reason },
        });
        return (await c.query(`${EXPENSE_SQL} WHERE e.id = $1`, [e.id])).rows[0];
      });
      res.json(publicExpense(out));
    },
  );

  return r;
}
