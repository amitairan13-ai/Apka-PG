// The tenant app's API (/api/tenant). A tenant signed in with their personal link sees only their
// own records, and can only: raise requests and complaints (with photos), reply in their thread,
// mark notices seen, ask to correct their details, ask to move out. Nothing here ever writes to
// money (ledger, bills, settlements) or changes the tenant's details: the PG decides.
import express from 'express';
import { z } from 'zod';
import { audit } from '../audit.js';
import { addDays, isRealDate, todayIndia } from '../dates.js';
import { inOrder, withTransaction } from '../db/tx.js';
import { AppError, badRequest, conflict, notFound } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { MAX_IMAGE_BYTES } from '../images.js';
import { parseId } from '../auth/middleware.js';
import {
  clearTenantCookie,
  createTenantSession,
  findLink,
  isLocked,
  LOCK_MINUTES,
  loadTenant,
  mobileHint,
  READ_ONLY_DAYS,
  recordAttempt,
  requireTenant,
  requireWritable,
  setTenantCookie,
  TENANT_COOKIE,
} from '../auth/tenantSessions.js';
import { readCookie } from '../auth/sessions.js';
import { createHash } from 'node:crypto';
import { lockInUntil, noticeFigures } from '../settlement.js';
import { text } from '../schemas.js';
import { COMPLAINT_CATEGORIES } from './desk.js';
import { accountOf, loadEntry, receiptOf } from './money.js';
import { invoiceOf } from './billing.js';
import { tenantServices } from './services.js';
import {
  addAlert,
  firstName,
  sendPhoto,
  storePhoto,
  TENANT_MESSAGES_PER_DAY,
  TENANT_REQUESTS_PER_DAY,
  threadOf,
  MAX_PHOTOS,
} from '../tenantApp.js';

const tokenBody = z.object({ token: z.string({ error: 'Open the link your PG sent you' }).max(100) });
const verifyBody = tokenBody.extend({
  last4: z
    .string({ error: 'Type the last 4 digits' })
    .regex(/^\d{4}$/, 'Type the last 4 digits of your mobile number'),
});
const requestBody = z.object({
  kind: z.enum(['complaint', 'request'], { error: 'Choose request or complaint' }),
  category: z.enum(COMPLAINT_CATEGORIES, { error: 'Choose what it is about' }),
  description: text('What do you need', 500, { min: 3 }),
  urgent: z.boolean().default(false),
});
const messageBody = z.object({ body: text('Message', 500) });
const correctionBody = z.object({ details: text('What should be corrected', 500, { min: 3 }) });
const moveOutBody = z.object({
  move_out_date: z.string({ error: 'Choose your last day' }).refine(isRealDate, 'Choose a real date'),
  dry_run: z.boolean().default(false),
});

const KIND_TITLE = { complaint: 'Complaint', request: 'Request' };
const CATEGORY_LABEL = {
  plumbing: 'Plumbing',
  electrical: 'Electrical',
  wifi: 'Wi-Fi',
  cleaning: 'Cleaning',
  furniture: 'Furniture',
  food: 'Food',
  ac: 'AC',
  other: 'Other',
};
// What a tenant may see of their own money: payments and refunds (never staff notes or names).
const MONEY_KINDS_SHOWN = new Set(['payment', 'depin', 'refund', 'deprefund']);

/** For the activity log: the tenant did it (no staff user). */
const asTenant = (req) => ({ accountId: req.tenant.accountId, id: null, role: 'tenant' });
const tenantAudit = (c, req, action, detail = {}) =>
  audit(c, req, action, {
    propertyId: req.tenant.propertyId,
    user: asTenant(req),
    detail: { tenant_id: req.tenant.tenant.id, name: req.tenant.tenant.name, ...detail },
  });

const publicRequest = (c) => ({
  id: c.id,
  kind: c.kind,
  category: c.category,
  category_label: CATEGORY_LABEL[c.category],
  description: c.description,
  urgent: c.urgent,
  status: c.status,
  raised_by_me: Boolean(c.raised_by_tenant),
  created_at: c.created_at,
  started_at: c.started_at,
  resolved_at: c.resolved_at,
  seen: Boolean(c.seen_at),
  last_reply_at: c.last_reply_at ?? null,
});

const REQUEST_SQL = `SELECT c.*, (SELECT max(m.created_at) FROM complaint_messages m
                       WHERE m.complaint_id = c.id AND m.from_user IS NOT NULL) AS last_reply_at
                     FROM complaints c`;

const publicStayRequest = (r) => ({
  id: r.id,
  kind: r.kind,
  details: r.details,
  move_out_date: r.move_out_date,
  status: r.status,
  created_at: r.created_at,
  closed_at: r.closed_at,
  close_note: r.close_note,
});

export function tenantAppRoutes({ pool, config, storage }) {
  const r = express.Router();
  const cookie = { secure: config.cookieSecure };
  const tx = (fn) => withTransaction(pool, fn, { isolation: 'read committed' });
  const me = (req) => req.tenant.tenant;

  r.use(loadTenant(pool));

  // ── Sign in with the link ─────────────────────────────────────────────
  // Step 1: who is this link for? Shows the PG, first name and a hint of the number — never more.
  r.post('/auth/start', validate({ body: tokenBody }), async (req, res) => {
    const l = await findLink(pool, req.valid.body.token);
    if (!l) throw new AppError(404, 'LINK_DEAD', 'This link no longer works. Ask your PG to send a new one.');
    res.json({
      pg_name: l.pg_name,
      first_name: firstName(l.tenant_name),
      mobile_hint: mobileHint(l.mobile),
      locked: await isLocked(pool, l.id),
    });
  });

  // Step 2: the last 4 digits of their mobile. 5 wrong tries lock the link for 15 minutes.
  r.post('/auth/verify', validate({ body: verifyBody }), async (req, res) => {
    const b = req.valid.body;
    const out = await tx(async (c) => {
      const l = await findLink(c, b.token, { lock: true });
      if (!l)
        throw new AppError(404, 'LINK_DEAD', 'This link no longer works. Ask your PG to send a new one.');
      if (await isLocked(c, l.id)) return { locked: true };
      const ok = l.mobile.slice(-4) === b.last4;
      await recordAttempt(c, l.id, req.ip, ok);
      if (!ok) return { wrong: true, locked: await isLocked(c, l.id) };
      const token = await createTenantSession(c, l, { userAgent: req.get('user-agent'), ip: req.ip });
      await c.query(
        'UPDATE tenant_app_links SET first_used_at = coalesce(first_used_at, now()) WHERE id = $1',
        [l.id],
      );
      const { rows: acc } = await c.query('SELECT account_id FROM properties WHERE id = $1', [l.property_id]);
      await audit(c, req, 'tenant_app.sign_in', {
        propertyId: l.property_id,
        user: { accountId: acc[0].account_id, id: null, role: 'tenant' },
        detail: { tenant_id: l.tenant_id, name: l.tenant_name },
      });
      return { token };
    });
    // Saved before answering, so a wrong try always counts, even when the answer is "no".
    if (out.locked)
      throw new AppError(
        429,
        'LINK_LOCKED',
        `Too many wrong tries. Wait ${LOCK_MINUTES} minutes, or ask your PG to send a new link.`,
      );
    if (out.wrong)
      throw new AppError(
        400,
        'WRONG_DIGITS',
        'Those are not the last 4 digits of the mobile number your PG has.',
      );
    setTenantCookie(res, out.token, cookie);
    res.json({ ok: true });
  });

  r.post('/auth/logout', async (req, res) => {
    const token = readCookie(req.headers.cookie, TENANT_COOKIE);
    if (token)
      await pool.query(
        'UPDATE tenant_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL',
        [createHash('sha256').update(token).digest('hex')],
      );
    clearTenantCookie(res, cookie);
    res.json({ ok: true });
  });

  r.use(requireTenant);

  // ── Home ───────────────────────────────────────────────────────────────
  r.get('/me', async (req, res) => {
    const t = me(req);
    const [acct, notices, seen, requests, stayReqs, pg] = await inOrder([
      () => accountOf(pool, t),
      () =>
        pool.query(
          `SELECT id, body, posted_at FROM board_notices
            WHERE property_id = $1 AND removed_at IS NULL ORDER BY posted_at DESC LIMIT 20`,
          [t.property_id],
        ),
      () => pool.query('SELECT notices_seen_at FROM tenant_app_seen WHERE tenant_id = $1', [t.id]),
      () =>
        pool.query(
          `${REQUEST_SQL} WHERE c.tenant_id = $1 AND c.property_id = $2
             AND (c.status <> 'resolved' OR c.resolved_at > now() - interval '7 days')
           ORDER BY c.status = 'resolved', c.created_at DESC LIMIT 20`,
          [t.id, t.property_id],
        ),
      () =>
        pool.query(
          `SELECT * FROM tenant_requests WHERE tenant_id = $1 AND (status = 'open' OR closed_at > now() - interval '30 days')
            ORDER BY created_at DESC`,
          [t.id],
        ),
      () => pool.query('SELECT name, phone, upi_id FROM properties WHERE id = $1', [t.property_id]),
    ]);
    const seenAt = seen.rows[0]?.notices_seen_at ?? null;
    const unpaid = acct.bills
      .filter((b) => b.due > 0 && b.status !== 'cancelled')
      .sort((a, b) => (a.due_date < b.due_date ? -1 : 1));
    res.json({
      tenant: { first_name: firstName(t.name), name: t.name },
      pg: { name: pg.rows[0].name, phone: pg.rows[0].phone, upi_id: pg.rows[0].upi_id },
      read_only: req.tenant.readOnly,
      moved_out:
        t.status === 'left' ? { on: t.move_out, records_until: addDays(t.move_out, READ_ONLY_DAYS) } : null,
      dues: Math.max(acct.dues, 0),
      advance: Math.max(-acct.dues, 0),
      overdue: acct.overdue,
      next_due: unpaid[0]
        ? { due_date: unpaid[0].due_date, amount: unpaid[0].due, invoice_no: unpaid[0].invoice_no }
        : null,
      deposit_held: acct.deposit_held,
      notices: notices.rows.map((n) => ({ ...n, new: !seenAt || new Date(n.posted_at) > new Date(seenAt) })),
      requests: requests.rows.map(publicRequest),
      stay_requests: stayReqs.rows.map(publicStayRequest),
    });
  });

  r.post('/notices/seen', async (req, res) => {
    await pool.query(
      `INSERT INTO tenant_app_seen (tenant_id, notices_seen_at) VALUES ($1, now())
       ON CONFLICT (tenant_id) DO UPDATE SET notices_seen_at = now()`,
      [me(req).id],
    );
    res.json({ ok: true });
  });

  // ── Bills and payments (read-only) ────────────────────────────────────
  r.get('/bills', async (req, res) => {
    const t = me(req);
    const acct = await accountOf(pool, t);
    res.json({
      dues: Math.max(acct.dues, 0),
      advance: Math.max(-acct.dues, 0),
      overdue: acct.overdue,
      deposit_held: acct.deposit_held,
      deposit_agreed: acct.deposit_agreed,
      bills: acct.bills.map((b) => ({
        id: b.id,
        invoice_no: b.invoice_no,
        month: b.month,
        due_date: b.due_date,
        total: b.total,
        status: b.status,
        paid: b.paid,
        due: b.due,
      })),
      payments: acct.entries
        .filter((e) => MONEY_KINDS_SHOWN.has(e.kind) && !e.opening)
        .map((e) => ({
          id: e.id,
          label: e.label,
          amount: Math.abs(e.amount),
          date: e.date,
          mode_label: e.mode_label,
          receipt_no: e.receipt_no,
          reversed: Boolean(e.reversed),
        })),
    });
  });

  r.get('/bills/:invoiceId', async (req, res) => {
    const t = me(req);
    const { rows } = await pool.query('SELECT * FROM invoices WHERE id = $1 AND tenant_id = $2', [
      parseId(req.params.invoiceId, 'Bill'),
      t.id,
    ]);
    if (!rows[0]) throw notFound('Bill');
    res.json(await invoiceOf(pool, rows[0]));
  });

  r.get('/payments/:entryId', async (req, res) => {
    const t = me(req);
    const e = await loadEntry(pool, t.property_id, req.params.entryId);
    if (e.tenant_id !== t.id || !e.receipt_no) throw notFound('Receipt');
    const receipt = await receiptOf(pool, e);
    const { rows: link } = await pool.query(
      'SELECT token FROM receipt_links WHERE ledger_id = $1 AND disabled_at IS NULL',
      [e.id],
    );
    res.json({ ...receipt, share_path: link[0] ? `/r/${link[0].token}` : null });
  });

  // ── Requests and complaints ───────────────────────────────────────────
  r.get('/requests', async (req, res) => {
    const t = me(req);
    const { rows } = await pool.query(
      `${REQUEST_SQL} WHERE c.tenant_id = $1 AND c.property_id = $2 ORDER BY c.status = 'resolved', c.created_at DESC LIMIT 200`,
      [t.id, t.property_id],
    );
    res.json({ requests: rows.map(publicRequest) });
  });

  const loadOwn = async (c, req, { lock = false } = {}) => {
    const t = me(req);
    const { rows } = await c.query(
      `${REQUEST_SQL} WHERE c.id = $1 AND c.tenant_id = $2 AND c.property_id = $3 ${lock ? 'FOR UPDATE OF c' : ''}`,
      [parseId(req.params.requestId, 'Request'), t.id, t.property_id],
    );
    if (!rows[0]) throw notFound('Request');
    return rows[0];
  };

  r.get('/requests/:requestId', async (req, res) => {
    const cp = await loadOwn(pool, req);
    res.json({
      ...publicRequest(cp),
      ...(await threadOf(pool, cp.id, { forTenant: true, pgName: req.tenant.pgName })),
    });
  });

  r.post('/requests', requireWritable, validate({ body: requestBody }), async (req, res) => {
    const b = req.valid.body;
    const t = me(req);
    const out = await tx(async (c) => {
      await c.query('SELECT id FROM tenants WHERE id = $1 FOR UPDATE', [t.id]); // one at a time per tenant
      const { rows: n } = await c.query(
        `SELECT count(*)::int AS n FROM complaints WHERE raised_by_tenant = $1 AND created_at > now() - interval '1 day'`,
        [t.id],
      );
      if (n[0].n >= TENANT_REQUESTS_PER_DAY)
        throw new AppError(
          429,
          'TOO_MANY',
          `You can send up to ${TENANT_REQUESTS_PER_DAY} a day. Call your PG if it is urgent.`,
        );
      const { rows: room } = await c.query(
        `SELECT b.room_id FROM bed_stays s JOIN beds b ON b.id = s.bed_id
          WHERE s.tenant_id = $1 AND NOT s.voided AND s.to_date IS NULL LIMIT 1`,
        [t.id],
      );
      const { rows } = await c.query(
        `INSERT INTO complaints (property_id, room_id, tenant_id, category, description, raised_by_tenant, kind, urgent)
         VALUES ($1, $2, $3, $4, $5, $3, $6, $7) RETURNING id`,
        [t.property_id, room[0]?.room_id ?? null, t.id, b.category, b.description, b.kind, b.urgent],
      );
      await addAlert(c, {
        propertyId: t.property_id,
        kind: b.kind,
        complaintId: rows[0].id,
        tenantId: t.id,
        title: `${b.urgent ? 'Urgent ' : ''}${KIND_TITLE[b.kind].toLowerCase()} from ${t.name}: ${CATEGORY_LABEL[b.category]} — ${b.description}`,
        urgent: b.urgent,
      });
      await tenantAudit(c, req, 'tenant_app.request', {
        kind: b.kind,
        category: b.category,
        urgent: b.urgent,
        text: b.description,
      });
      return (await c.query(`${REQUEST_SQL} WHERE c.id = $1`, [rows[0].id])).rows[0];
    });
    res.status(201).json(publicRequest(out));
  });

  r.post(
    '/requests/:requestId/messages',
    requireWritable,
    validate({ body: messageBody }),
    async (req, res) => {
      const t = me(req);
      await tx(async (c) => {
        const cp = await loadOwn(c, req, { lock: true });
        if (cp.status === 'resolved')
          throw conflict('This is resolved. If it is still not right, raise a new one.');
        const { rows: n } = await c.query(
          `SELECT count(*)::int AS n FROM complaint_messages WHERE from_tenant = $1 AND created_at > now() - interval '1 day'`,
          [t.id],
        );
        if (n[0].n >= TENANT_MESSAGES_PER_DAY)
          throw new AppError(
            429,
            'TOO_MANY',
            'You have sent a lot of messages today. Call your PG if it is urgent.',
          );
        await c.query(
          'INSERT INTO complaint_messages (complaint_id, property_id, body, from_tenant) VALUES ($1, $2, $3, $4)',
          [cp.id, cp.property_id, req.valid.body.body, t.id],
        );
        await addAlert(c, {
          propertyId: cp.property_id,
          kind: 'reply',
          complaintId: cp.id,
          tenantId: t.id,
          title: `${t.name} replied: ${req.valid.body.body}`,
          urgent: cp.urgent,
        });
        await tenantAudit(c, req, 'tenant_app.message', { complaint_id: cp.id, text: req.valid.body.body });
      });
      const cp = await loadOwn(pool, req);
      res.status(201).json({
        ...publicRequest(cp),
        ...(await threadOf(pool, cp.id, { forTenant: true, pgName: req.tenant.pgName })),
      });
    },
  );

  r.post(
    '/requests/:requestId/photos',
    requireWritable,
    express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: MAX_IMAGE_BYTES }),
    async (req, res) => {
      const t = me(req);
      const { rows: p } = await pool.query('SELECT * FROM properties WHERE id = $1', [t.property_id]);
      const photo = await tx(async (c) => {
        const cp = await loadOwn(c, req, { lock: true });
        if (cp.status === 'resolved') throw conflict('This is resolved. Photos can’t be added any more.');
        const ph = await storePhoto(c, storage, {
          p: p[0],
          complaint: cp,
          bytes: req.body,
          contentType: req.get('content-type'),
          tenantId: t.id,
        });
        await tenantAudit(c, req, 'tenant_app.photo', { complaint_id: cp.id, photo_id: ph.id });
        return ph;
      });
      res.status(201).json({ id: photo.id, at: photo.created_at, max: MAX_PHOTOS });
    },
  );

  r.get('/requests/:requestId/photos/:photoId', async (req, res) => {
    const cp = await loadOwn(pool, req);
    await sendPhoto(pool, storage, res, cp.id, parseId(req.params.photoId, 'Photo'));
  });

  // ── My stay ────────────────────────────────────────────────────────────
  r.get('/stay', async (req, res) => {
    const t = me(req);
    const today = todayIndia();
    const [stay, rents, services, reqs] = await inOrder([
      () =>
        pool.query(
          `SELECT r.room_no, b.bed_no, s.from_date FROM bed_stays s JOIN beds b ON b.id = s.bed_id
             JOIN rooms r ON r.id = b.room_id
            WHERE s.tenant_id = $1 AND NOT s.voided ORDER BY s.to_date IS NULL DESC, s.from_date DESC LIMIT 1`,
          [t.id],
        ),
      () =>
        pool.query('SELECT from_month, rent FROM rent_history WHERE tenant_id = $1 ORDER BY from_month', [
          t.id,
        ]),
      () => tenantServices(pool, t),
      () =>
        pool.query('SELECT * FROM tenant_requests WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 20', [
          t.id,
        ]),
    ]);
    const month = today.slice(0, 7);
    const rent = rents.rows.filter((x) => x.from_month <= month).pop() || rents.rows[0];
    res.json({
      name: t.name,
      mobile_hint: mobileHint(t.mobile),
      room: stay.rows[0] ? { room_no: stay.rows[0].room_no, bed_no: stay.rows[0].bed_no } : null,
      move_in: t.move_in,
      booked: t.move_in > today,
      status: t.status,
      move_out: t.move_out,
      agreement: {
        type: t.agreement_type,
        start: t.agreement_start,
        end: t.agreement_end,
        lock_in_until: lockInUntil(t),
        notice_days: t.notice_days,
      },
      notice: t.notice_date ? { given_on: t.notice_date, last_day: t.expected_out } : null,
      rent: rent?.rent ?? null,
      next_rent: rents.rows.find((x) => x.from_month > month) ?? null,
      deposit_agreed: t.deposit_agreed,
      services: services
        .filter((s) => s.take || s.key === 'electricity')
        .map((s) => ({ key: s.key, name: s.name, monthly: s.monthly })),
      requests: reqs.rows.map(publicStayRequest),
    });
  });

  const openStayRequest = async (c, req, kind, fields) => {
    const t = me(req);
    await c.query('SELECT id FROM tenants WHERE id = $1 FOR UPDATE', [t.id]);
    const { rows: open } = await c.query(
      "SELECT id FROM tenant_requests WHERE tenant_id = $1 AND kind = $2 AND status = 'open'",
      [t.id, kind],
    );
    if (open[0])
      throw conflict(
        kind === 'move_out'
          ? 'Your move-out request is already with the PG. Withdraw it first to change the date.'
          : 'Your earlier correction request is still with the PG.',
      );
    const { rows } = await c.query(
      `INSERT INTO tenant_requests (property_id, tenant_id, kind, details, move_out_date)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [t.property_id, t.id, kind, fields.details ?? null, fields.move_out_date ?? null],
    );
    return rows[0];
  };

  r.post('/stay/correction', requireWritable, validate({ body: correctionBody }), async (req, res) => {
    const t = me(req);
    const out = await tx(async (c) => {
      const row = await openStayRequest(c, req, 'correction', { details: req.valid.body.details });
      await addAlert(c, {
        propertyId: t.property_id,
        kind: 'correction',
        requestId: row.id,
        tenantId: t.id,
        title: `${t.name} asks to correct their details: ${row.details}`,
      });
      await tenantAudit(c, req, 'tenant_app.correction', { text: row.details });
      return row;
    });
    res.status(201).json(publicStayRequest(out));
  });

  // Only a request: the PG confirms the date, and gives notice in the app as usual.
  r.post('/stay/move-out', requireWritable, validate({ body: moveOutBody }), async (req, res) => {
    const b = req.valid.body;
    const today = todayIndia();
    const out = await tx(async (c) => {
      const { rows } = await c.query('SELECT * FROM tenants WHERE id = $1 FOR UPDATE', [me(req).id]);
      const t = rows[0];
      if (t.status !== 'active') throw conflict('You have already moved out');
      if (t.move_in > today) throw conflict('Your stay has not started yet. Please talk to your PG.');
      if (t.notice_date)
        throw conflict(
          `Your PG has already noted your notice: last day ${t.expected_out}. Talk to them to change it.`,
        );
      if (b.move_out_date < today) throw badRequest('Choose today or a later date');
      if (b.move_out_date > addDays(today, 365)) throw badRequest('Choose a date within a year');
      const f = await noticeFigures(c, { ...t, notice_date: today }, b.move_out_date);
      const warnings = {
        notice_days: f.notice_days,
        short_days: f.short,
        short_notice_charge: f.charge,
        lock_in_until: f.lock_in_until,
        lock_in_broken: f.lock_in_broken,
      };
      if (b.dry_run) return { warnings };
      const row = await openStayRequest(c, req, 'move_out', { move_out_date: b.move_out_date });
      await addAlert(c, {
        propertyId: t.property_id,
        kind: 'move_out',
        requestId: row.id,
        tenantId: t.id,
        title: `${t.name} asks to move out on ${b.move_out_date}`,
      });
      await tenantAudit(c, req, 'tenant_app.move_out_request', {
        move_out_date: b.move_out_date,
        ...warnings,
      });
      return { request: publicStayRequest(row), warnings };
    });
    res.status(b.dry_run ? 200 : 201).json(out);
  });

  r.post('/stay/requests/:id/withdraw', requireWritable, async (req, res) => {
    const out = await tx(async (c) => {
      const { rows } = await c.query(
        `UPDATE tenant_requests SET status = 'withdrawn', closed_at = now()
          WHERE id = $1 AND tenant_id = $2 AND status = 'open' RETURNING *`,
        [parseId(req.params.id, 'Request'), me(req).id],
      );
      if (!rows[0]) throw notFound('Open request');
      await tenantAudit(c, req, 'tenant_app.request_withdrawn', {
        request_id: rows[0].id,
        kind: rows[0].kind,
      });
      return rows[0];
    });
    res.json(publicStayRequest(out));
  });

  r.use((req, _res, next) =>
    next(new AppError(404, 'NOT_FOUND', `No such API route: ${req.method} ${req.path}`)),
  );
  return r;
}
