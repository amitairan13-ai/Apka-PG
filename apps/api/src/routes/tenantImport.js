// Import existing tenants from Excel / CSV (owner only, brief §6). The phone or laptop reads the
// file and sends its cells as text; every rule is checked here, with the same rules as "add tenant".
// All-or-nothing: one bad row → nothing is saved, and every problem is listed by row number.
import express from 'express';
import { loadServices, MAX_SERVICE, monthlyAmount, priceOf } from '../services.js';
import { z } from 'zod';
import { audit } from '../audit.js';
import { parseDateText, todayIndia } from '../dates.js';
import { withTransaction } from '../db/tx.js';
import { AppError } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { loadProperty, requirePermission } from '../auth/middleware.js';
import { resolveTenant, tenantFields } from '../tenantRules.js';
import { insertTenant } from './tenants.js';

export const MAX_IMPORT_ROWS = 1000;

const cell = z.union([z.string().max(300, 'A cell is too long (over 300 characters)'), z.number(), z.null()]);
const body = z.object({
  headers: z.array(z.string().max(100), { error: 'The file has no header row' }).min(1).max(60),
  rows: z
    .array(z.array(cell).max(60), { error: 'The file has no tenant rows' })
    .min(1, 'The file has no tenant rows')
    .max(MAX_IMPORT_ROWS, `Import up to ${MAX_IMPORT_ROWS} tenants at a time`),
  dry_run: z.boolean().default(true),
});

const COLUMNS = {
  name: ['name', 'tenantname', 'fullname', 'tenant'],
  mobile: ['mobile', 'mobileno', 'mobilenumber', 'phone', 'phoneno', 'phonenumber', 'contact'],
  room: ['room', 'roomno', 'roomnumber'],
  bed: ['bed', 'bedno', 'bednumber'],
  move_in: ['movein', 'moveindate', 'joiningdate', 'dateofjoining', 'doj', 'checkin'],
  rent: ['rent', 'monthlyrent', 'rentpermonth'],
  deposit_agreed: ['deposit', 'depositagreed', 'securitydeposit'],
  agreement_type: ['agreement', 'agreementtype'],
  agreement_start: ['agreementstart', 'agreementstartdate'],
  agreement_end: ['agreementend', 'agreementenddate'],
  lock_in_months: ['lockin', 'lockinmonths'],
  notice_days: ['notice', 'noticedays', 'noticeperiod', 'noticeperioddays'],
  occupation: ['occupation'],
  org: ['org', 'college', 'company', 'collegeorcompany', 'collegecompany'],
  permanent_address: ['address', 'permanentaddress', 'homeaddress'],
  guardian_name: ['guardian', 'guardianname', 'fathername', 'parentname'],
  guardian_mobile: ['guardianmobile', 'guardianphone', 'parentmobile', 'fathermobile'],
  emergency_name: ['emergencycontact', 'emergencyname', 'emergencycontactname'],
  emergency_mobile: ['emergencymobile', 'emergencyphone', 'emergencycontactmobile'],
  id_type: ['idtype'],
  id_number: ['idnumber', 'idno'],
  food_charge: ['food', 'foodcharge'],
  laundry_charge: ['laundry', 'laundrycharge'],
  parking_charge: ['parking', 'parkingcharge'],
  monthly_discount: ['discount', 'monthlydiscount'],
};
/** Import columns that set a PG service for this tenant (different from the PG: an exception). */
const SERVICE_COLUMNS = ['food_charge', 'laundry_charge', 'parking_charge'];
const COLUMN_OF = { food: 'food_charge', laundry: 'laundry_charge', parking: 'parking_charge' };
const REQUIRED = ['name', 'mobile', 'room', 'bed', 'move_in'];
const LABEL = {
  name: 'Name',
  mobile: 'Mobile',
  room: 'Room',
  bed: 'Bed',
  move_in: 'Move-in date',
  rent: 'Rent',
  deposit_agreed: 'Deposit',
  agreement_type: 'Agreement',
  agreement_start: 'Agreement start',
  agreement_end: 'Agreement end',
  lock_in_months: 'Lock-in months',
  notice_days: 'Notice days',
  id_type: 'ID type',
  id_number: 'ID number',
};
const label = (k) => LABEL[k] || k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

const ID_TYPES = {
  aadhaar: 'aadhaar',
  aadhar: 'aadhaar',
  pan: 'pan',
  pancard: 'pan',
  dl: 'driving_licence',
  drivinglicence: 'driving_licence',
  drivinglicense: 'driving_licence',
  passport: 'passport',
  voterid: 'voter_id',
  voter: 'voter_id',
  collegeid: 'college_id',
  studentid: 'college_id',
};

const squash = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

/** "₹8,000.50" → 800050; blank → undefined; bad → NaN. Text only, no float maths. */
function rupees(v) {
  const t = String(v ?? '').replace(/[₹,\s]|rs\.?|inr/gi, '');
  if (t === '') return undefined;
  const m = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return NaN;
  return Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0'));
}
function wholeNumber(v) {
  const t = String(v ?? '').trim();
  if (t === '') return undefined;
  return /^\d{1,4}$/.test(t) ? Number(t) : NaN;
}

/** One row's cells → the "add tenant" input, plus room and bed. Problems go to `errors`. */
function readRow(get, errors) {
  const input = {};
  const str = (k) => {
    const v = get(k);
    return v === undefined || v === null ? '' : String(v).trim();
  };
  for (const k of [
    'name',
    'mobile',
    'occupation',
    'org',
    'permanent_address',
    'guardian_name',
    'emergency_name',
  ])
    if (str(k) !== '' || k === 'name' || k === 'mobile') input[k] = str(k);
  for (const k of ['guardian_mobile', 'emergency_mobile']) if (str(k) !== '') input[k] = str(k);

  for (const k of ['move_in', 'agreement_start', 'agreement_end']) {
    if (str(k) === '') continue;
    const d = parseDateText(str(k));
    if (!d) errors.push({ column: k, message: `${label(k)}: use a date like 31-01-2026` });
    else input[k] = d;
  }
  for (const k of [
    'rent',
    'deposit_agreed',
    'food_charge',
    'laundry_charge',
    'parking_charge',
    'monthly_discount',
  ]) {
    const v = rupees(get(k));
    if (Number.isNaN(v))
      errors.push({ column: k, message: `${label(k)}: enter an amount like 8000 or 8000.50` });
    else if (v !== undefined) input[k] = v;
  }
  for (const k of ['lock_in_months', 'notice_days']) {
    const v = wholeNumber(get(k));
    if (Number.isNaN(v)) errors.push({ column: k, message: `${label(k)}: enter a whole number` });
    else if (v !== undefined) input[k] = v;
  }
  const agreement = squash(get('agreement_type'));
  if (agreement) {
    if (['monthly', 'month'].includes(agreement)) input.agreement_type = 'monthly';
    else if (['yearly', 'year', 'annual', '11months', '11month'].includes(agreement))
      input.agreement_type = 'yearly';
    else errors.push({ column: 'agreement_type', message: 'Agreement: write monthly or yearly' });
  }
  const idType = squash(get('id_type'));
  if (idType) {
    if (ID_TYPES[idType]) input.id_type = ID_TYPES[idType];
    else
      errors.push({
        column: 'id_type',
        message: 'ID type: Aadhaar, PAN, DL, Passport, Voter ID or College ID',
      });
  }
  if (str('id_number') !== '') {
    input.id_number = str('id_number');
    if (!input.id_type) errors.push({ column: 'id_type', message: 'ID type: say which ID this number is' });
  }
  return { input, room: str('room').replace(/\s+/g, '').toUpperCase(), bed: str('bed') };
}

const schema = z.object(
  Object.fromEntries(
    Object.entries(tenantFields).map(([k, v]) => [
      k,
      ['name', 'mobile', 'move_in'].includes(k) ? v : v.optional(),
    ]),
  ),
);

/** Checks every row; returns { errors, ready } — ready rows carry what insertTenant needs. */
async function check(db, p, headers, rows) {
  const errors = [];
  const colOf = {};
  const unknown = [];
  headers.forEach((h, i) => {
    const key = Object.keys(COLUMNS).find((k) => COLUMNS[k].includes(squash(h)));
    if (key && colOf[key] === undefined) colOf[key] = i;
    else if (!key && squash(h)) unknown.push(String(h).trim());
  });
  const missing = REQUIRED.filter((k) => colOf[k] === undefined);
  if (missing.length) {
    return {
      errors: [
        {
          row: 1,
          column: null,
          message: `Missing columns: ${missing.map(label).join(', ')}. Use the template.`,
        },
      ],
      ready: [],
      unknown,
    };
  }

  const { rows: beds } = await db.query(
    `SELECT b.id, b.bed_no, r.room_no, r.rent_per_bed FROM beds b JOIN rooms r ON r.id = b.room_id
      WHERE b.property_id = $1 AND NOT b.archived AND NOT r.archived`,
    [p.id],
  );
  const bedByKey = new Map(beds.map((b) => [`${b.room_no}|${b.bed_no}`, b]));
  const roomNos = new Set(beds.map((b) => b.room_no));
  const { rows: stays } = await db.query(
    'SELECT bed_id, from_date, to_date FROM bed_stays WHERE property_id = $1 AND NOT voided',
    [p.id],
  );
  const { rows: current } = await db.query(
    "SELECT mobile FROM tenants WHERE property_id = $1 AND status = 'active'",
    [p.id],
  );
  const mobilesTaken = new Set(current.map((t) => t.mobile));
  const services = await loadServices(db, p.id);
  const byColumn = new Map(services.filter((x) => COLUMN_OF[x.key]).map((x) => [COLUMN_OF[x.key], x]));
  const seenBeds = new Map();
  const seenMobiles = new Map();
  const ready = [];
  const today = todayIndia();

  rows.forEach((cells, i) => {
    const rowNo = i + 2; // the header is row 1 in the spreadsheet
    if (cells.every((c) => c === null || String(c).trim() === '')) return; // blank line
    const rowErrors = [];
    const get = (k) => (colOf[k] === undefined ? undefined : cells[colOf[k]]);
    const { input, room, bed: bedText } = readRow(get, rowErrors);
    const failed = new Set(rowErrors.map((e) => e.column));
    // Food / laundry / parking columns: the PG price, or this tenant's exception (below).
    const own = {};
    for (const k of SERVICE_COLUMNS)
      if (k in input) {
        if (!failed.has(k)) own[k] = input[k];
        delete input[k];
      }
    const parsed = schema.safeParse(
      Object.fromEntries(Object.entries(input).filter(([k]) => !failed.has(k))),
    );
    let value = null;
    if (parsed.success) value = parsed.data;
    else
      for (const issue of parsed.error.issues) {
        const k = String(issue.path[0]);
        if (!failed.has(k)) rowErrors.push({ column: k, message: `${label(k)}: ${issue.message}` });
      }

    let bed = null;
    if (!room) rowErrors.push({ column: 'room', message: 'Room is required' });
    else if (!roomNos.has(room))
      rowErrors.push({ column: 'room', message: `Room ${room} doesn’t exist in this PG` });
    else if (!/^\d{1,2}$/.test(bedText))
      rowErrors.push({ column: 'bed', message: 'Bed: the bed number in the room, like 1 or 2' });
    else {
      bed = bedByKey.get(`${room}|${Number(bedText)}`);
      if (!bed) rowErrors.push({ column: 'bed', message: `Room ${room} has no bed ${Number(bedText)}` });
    }

    if (value) {
      const { row, errors: rule } = resolveTenant(value, { pg: p, today });
      for (const e of rule) rowErrors.push({ column: e.field, message: `${label(e.field)}: ${e.message}` });
      if (bed && row.move_in) {
        const label2 = `${bed.room_no}-${bed.bed_no}`;
        const busy = stays.some(
          (s) => s.bed_id === bed.id && (s.to_date === null || s.to_date > row.move_in),
        );
        if (busy) rowErrors.push({ column: 'bed', message: `Bed ${label2} is already taken on that date` });
        else if (seenBeds.has(bed.id))
          rowErrors.push({
            column: 'bed',
            message: `Bed ${label2} is also given in row ${seenBeds.get(bed.id)}`,
          });
        seenBeds.set(bed.id, seenBeds.get(bed.id) ?? rowNo);
      }
      if (row.mobile) {
        if (mobilesTaken.has(row.mobile))
          rowErrors.push({
            column: 'mobile',
            message: 'A current tenant of this PG already has this mobile number',
          });
        else if (seenMobiles.has(row.mobile))
          rowErrors.push({
            column: 'mobile',
            message: `Same mobile number as row ${seenMobiles.get(row.mobile)}`,
          });
        seenMobiles.set(row.mobile, seenMobiles.get(row.mobile) ?? rowNo);
      }
      // An amount for a service differs from the PG's: an exception. Not offered: refused.
      const exceptions = [];
      for (const [k, amount] of Object.entries(own)) {
        const svc = byColumn.get(k);
        if (!svc) continue;
        if (amount > MAX_SERVICE) {
          rowErrors.push({ column: k, message: `${svc.name}: at most ₹50,000 a month` });
          continue;
        }
        if (svc.mode === 'off') {
          if (amount > 0)
            rowErrors.push({
              column: k,
              message: `${svc.name} is not offered in this PG. Turn it on in Settings → Services, or leave this empty.`,
            });
          continue;
        }
        const price = priceOf(svc);
        if (svc.mode === 'optin')
          // Tenant chooses: the file says who takes it (at the PG price, or their own amount).
          exceptions.push(
            amount && amount === price
              ? { service: svc, mode: 'optin', amount: 0 }
              : { service: svc, mode: amount ? 'amount' : 'none', amount },
          );
        else if (amount !== monthlyAmount(svc, null)) {
          const plan = amount ? svc.plans.find((pl) => pl.amount === amount) : null;
          exceptions.push(
            plan
              ? { service: svc, mode: 'plan', amount: 0, plan_code: plan.code }
              : { service: svc, mode: amount ? 'amount' : 'none', amount },
          );
        }
      }
      if (!rowErrors.length) {
        const rent = value.rent ?? bed.rent_per_bed;
        ready.push({
          rowNo,
          row,
          bed,
          rent,
          exceptions,
          preview: {
            row: rowNo,
            name: row.name,
            mobile: row.mobile,
            bed: `${bed.room_no}-${bed.bed_no}`,
            move_in: row.move_in,
            rent,
            agreement_type: row.agreement_type,
            booked: row.move_in > today,
          },
        });
      }
    }
    for (const e of rowErrors) errors.push({ row: rowNo, ...e });
  });
  if (!ready.length && !errors.length)
    errors.push({ row: null, column: null, message: 'The file has no tenant rows' });
  return { errors, ready, unknown };
}

export function tenantImportRoutes({ pool }) {
  const r = express.Router({ mergeParams: true });
  r.post('/tenants/import', requirePermission('tenant.import'), validate({ body }), async (req, res) => {
    const { headers, rows, dry_run: dryRun } = req.valid.body;
    if (dryRun) {
      const p = await loadProperty(pool, req.user, req.params.propertyId);
      const { errors, ready, unknown } = await check(pool, p, headers, rows);
      return res.json({
        ok: !errors.length,
        count: ready.length,
        errors,
        unknown_columns: unknown,
        preview: ready.map((x) => x.preview),
      });
    }
    try {
      const count = await withTransaction(pool, async (c) => {
        const p = await loadProperty(c, req.user, req.params.propertyId);
        await c.query('SELECT id FROM properties WHERE id = $1 FOR UPDATE', [p.id]);
        const { errors, ready } = await check(c, p, headers, rows);
        if (errors.length)
          throw new AppError(400, 'IMPORT_ERRORS', 'Nothing was imported. Fix these rows and try again.', {
            rows: errors,
          });
        for (const x of ready) {
          const t = await insertTenant(c, req, p, x.row, { bed: x.bed, rent: x.rent });
          for (const e of x.exceptions)
            await c.query(
              `INSERT INTO tenant_service_exceptions (account_id, property_id, tenant_id, service_id, mode, amount, plan_code, reason, created_by)
               VALUES ($1, $2, $3, $4, $5, $6, $7, 'From the import file', $8)`,
              [p.account_id, p.id, t.id, e.service.id, e.mode, e.amount, e.plan_code ?? null, req.user.id],
            );
        }
        await audit(c, req, 'tenant.import', { propertyId: p.id, detail: { count: ready.length } });
        return ready.length;
      });
      res.status(201).json({ ok: true, count });
    } catch (err) {
      if (err.code === '23P01' || err.code === '23505')
        throw new AppError(
          409,
          'CONFLICT',
          'Someone added a tenant to one of these beds meanwhile. Check again.',
        );
      throw err;
    }
  });
  return r;
}
