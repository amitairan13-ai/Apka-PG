// "All PGs" (brief Part 1 B2): every PG this person can open, added up, on one phone screen; plus a
// tenant search across all of them. Read-only: anything that changes data needs one PG picked first
// (B4.1), so nothing can land in the wrong PG.
//
// Each PG's numbers come from the same function as that PG's own Home screen, and the totals are
// their sum, so "All PGs" always equals the PGs added up, to the paisa (B4.2, tested).
import express from 'express';
import { z } from 'zod';
import { todayIndia } from '../dates.js';
import { validate } from '../http/validate.js';
import { accessFor, listProperties, requireUser } from '../auth/middleware.js';
import { BED_LABEL, pgOverview } from './dues.js';

const searchQuery = z.object({
  q: z.string().trim().min(2, 'Type at least 2 letters or digits').max(60, 'Type at most 60 characters'),
});

const BEDS = ['total', 'occupied', 'booked', 'vacant', 'on_notice'];
const MONEY = ['collected', 'billed', 'outstanding', 'deposits_held', 'overdue', 'with_dues', 'expenses'];

export function allPgRoutes({ pool }) {
  const r = express.Router();

  r.get('/', requireUser, async (req, res) => {
    const today = todayIndia();
    const ym = today.slice(0, 7);
    const pgs = (await listProperties(pool, req.user)).filter((p) => !p.archived_at);
    const ids = pgs.map((p) => p.id);
    // Two grouped queries for everything the per-PG Home doesn't already count.
    const [extra, spent] = await Promise.all([
      pool.query(
        `SELECT property_id,
                count(*) FILTER (WHERE kyc_status <> 'verified' OR police_status <> 'verified')::int AS paperwork
           FROM tenants WHERE property_id = ANY($1::uuid[]) AND status = 'active' GROUP BY property_id`,
        [ids],
      ),
      pool.query(
        `SELECT property_id, coalesce(sum(amount), 0)::bigint AS spent FROM expenses
          WHERE property_id = ANY($1::uuid[]) AND voided_at IS NULL
            AND expense_date >= $2::date AND expense_date < ($2::date + interval '1 month')
          GROUP BY property_id`,
        [ids, `${ym}-01`],
      ),
    ]);
    const paperwork = new Map(extra.rows.map((x) => [x.property_id, x.paperwork]));
    const expenses = new Map(spent.rows.map((x) => [x.property_id, Number(x.spent)]));
    const cards = [];
    // One PG after the other (not all at once), so a big account can't use up the database.
    for (const p of pgs) {
      const a = accessFor(req.user, p.id);
      const money = a.perms.has('reports.view');
      const o = await pgOverview(pool, p, money, today);
      cards.push({
        id: p.id,
        name: p.name,
        city: p.city,
        role: a.role,
        beds: o.beds,
        money: money ? { ...o.money, expenses: expenses.get(p.id) || 0 } : null,
        alerts: {
          overdue: money ? o.money.overdue : null,
          leaving: o.counts.leaving,
          moving_in: o.counts.moving_in,
          agreement_ends: o.counts.agreement_ends,
          complaints: o.open_complaints.count,
          paperwork: paperwork.get(p.id) || 0,
        },
      });
    }
    const sum = (list, k) => list.reduce((s, x) => s + x[k], 0);
    const withMoney = cards.filter((c) => c.money);
    const beds = Object.fromEntries(
      BEDS.map((k) => [
        k,
        sum(
          cards.map((c) => c.beds),
          k,
        ),
      ]),
    );
    beds.pct = beds.total ? Math.round((beds.occupied / beds.total) * 100) : 0;
    const money = withMoney.length
      ? Object.fromEntries(
          MONEY.map((k) => [
            k,
            sum(
              withMoney.map((c) => c.money),
              k,
            ),
          ]),
        )
      : null;
    if (money) money.net = money.collected - money.expenses;
    res.json({
      today,
      month: ym,
      totals: { pgs: cards.length, beds, money, money_pgs: withMoney.length },
      pgs: cards,
    });
  });

  r.get('/search', requireUser, validate({ query: searchQuery }), async (req, res) => {
    const q = req.valid.query.q;
    const pgs = (await listProperties(pool, req.user)).filter((p) =>
      accessFor(req.user, p.id).perms.has('tenant.view'),
    );
    const digits = q.replace(/\D/g, '');
    const { rows } = await pool.query(
      `SELECT t.id, t.name, t.mobile, t.status, t.property_id, p.name AS property_name, ${BED_LABEL} AS bed_label
         FROM tenants t JOIN properties p ON p.id = t.property_id
        WHERE t.property_id = ANY($1::uuid[]) AND t.status <> 'cancelled'
          AND (lower(t.name) LIKE '%' || $2 || '%' OR ($3 <> '' AND length($3) >= 3 AND t.mobile LIKE '%' || $3 || '%'))
        ORDER BY t.status = 'active' DESC, lower(t.name)
        LIMIT 30`,
      [pgs.map((p) => p.id), q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`), digits],
    );
    res.json({ results: rows });
  });

  return r;
}
