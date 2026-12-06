// Who may do what (brief Part 1 A3). The ONE place permissions are decided; the server checks every
// request against these lists, per PG. A role is only a preset of switches: the owner can tick or
// untick any switch, and the person then shows as "Custom".
//
// The primary owner has every switch in every PG, plus the owner-only actions below.

/** Every switch, grouped as the Team & access screen shows them. Order is the screen's order. */
export const SWITCH_GROUPS = [
  {
    group: 'See',
    items: [
      ['rooms.view', 'Bed map, rooms and beds'],
      ['tenant.view', 'Tenants and their details'],
      ['tenant.kyc', 'Tenant ID photos (Aadhaar etc.)'],
      ['money.view', 'Payments, receipts and deposits'],
      ['billing.view', 'Monthly bills'],
      ['dues.view', 'Dues list'],
      ['desk.view', 'Front desk: complaints, visitors, notices'],
      ['expense.view', 'Expenses'],
      ['reports.view', 'Money totals and reports'],
      ['activity.view', 'Activity log'],
    ],
  },
  {
    group: 'Tenants',
    items: [
      ['tenant.manage', 'Add and edit tenants, bookings, bed shift, notice'],
      ['tenant.rent', 'Set a different rent or a discount'],
      ['tenant.agreement', 'Renew or change agreements'],
    ],
  },
  {
    group: 'Money',
    items: [
      ['money.collect', 'Collect payments and deposits'],
      ['money.backdate', 'Enter payments up to 60 days back (otherwise today or yesterday)'],
      ['money.adjust', 'Charges, credits, refunds, deposit refunds'],
      ['money.reverse', 'Reverse a payment'],
      ['billing.meter', 'Meter readings'],
      ['billing.generate', 'Generate bills and late fees'],
      ['tenant.settle', 'Move-out settlement'],
      ['tenant.unsettle', 'Undo a settlement'],
      ['expense.manage', 'Add expenses'],
    ],
  },
  {
    group: 'Front desk',
    items: [
      ['desk.manage', 'Complaints, visitors and notices'],
      ['dues.remind', 'Send rent reminders'],
    ],
  },
  {
    group: 'Setup',
    items: [
      ['property.edit', 'PG settings'],
      ['rooms.manage', 'Add and change rooms and beds'],
      ['tenant.import', 'Import tenants from Excel'],
    ],
  },
  {
    group: 'Team',
    items: [['team.manage', 'Team & access: add people, change what they can do']],
  },
];

/** Every per-PG switch, in screen order. */
export const SWITCHES = SWITCH_GROUPS.flatMap((g) => g.items.map(([k]) => k));
const SWITCH_SET = new Set(SWITCHES);

/** Only the primary owner, never a switch: adding / archiving PGs (and making admins). */
export const OWNER_ONLY = ['property.create', 'property.archive'];

/** Seeing a PG at all comes with any access to it. */
export const ALWAYS = 'property.view';

/** A switch that needs another one to be useful: ticking it ticks those too. */
export const NEEDS = {
  'tenant.kyc': ['tenant.view'],
  'tenant.manage': ['tenant.view', 'rooms.view'],
  'tenant.rent': ['tenant.manage'],
  'tenant.agreement': ['tenant.view'],
  'tenant.import': ['tenant.manage'],
  'money.collect': ['money.view', 'tenant.view'],
  'money.backdate': ['money.collect'],
  'money.adjust': ['money.view', 'tenant.view'],
  'money.reverse': ['money.view', 'tenant.view'],
  'billing.meter': ['billing.view'],
  'billing.generate': ['billing.view'],
  'tenant.settle': ['tenant.view', 'money.view'],
  'tenant.unsettle': ['tenant.settle'],
  'expense.manage': ['expense.view'],
  'desk.manage': ['desk.view'],
  'dues.remind': ['dues.view'],
  'rooms.manage': ['rooms.view'],
};

/** Adds every switch the chosen ones need, and returns them in screen order (unknown keys dropped). */
export function withNeeds(list) {
  const set = new Set(list);
  let grew = true;
  while (grew) {
    grew = false;
    for (const k of [...set])
      for (const n of NEEDS[k] || [])
        if (!set.has(n)) {
          set.add(n);
          grew = true;
        }
  }
  return SWITCHES.filter((k) => set.has(k));
}

const SETUP_ONLY = ['property.edit', 'rooms.manage', 'tenant.import', 'team.manage', 'tenant.unsettle'];

export const PRESETS = {
  admin: SWITCHES,
  // Everything except setup (brief §4).
  manager: SWITCHES.filter((k) => !SETUP_ONLY.includes(k)),
  // Overview, beds, tenants, collect payments, reminders, desk, notice (brief §4).
  caretaker: withNeeds([
    'rooms.view',
    'tenant.view',
    'tenant.kyc',
    'tenant.manage',
    'money.view',
    'money.collect',
    'billing.view',
    'billing.meter',
    'dues.view',
    'dues.remind',
    'desk.view',
    'desk.manage',
  ]),
};

export const ROLES = ['admin', 'manager', 'caretaker', 'custom'];

const same = (a, b) => a.length === b.length && a.every((k, i) => k === b[i]);

/**
 * The role and switches to store: the chosen switches (or the role's preset), with what they need.
 * A preset that was changed becomes "custom"; switches that match the manager or caretaker preset
 * exactly take its name. "Admin" is only ever kept as chosen (only the primary owner can choose it).
 */
export function normalizeAccess(role, permissions) {
  const perms = withNeeds(permissions ?? PRESETS[role] ?? []);
  if (role !== 'custom' && PRESETS[role] && same(perms, PRESETS[role])) return { role, permissions: perms };
  for (const r of ['manager', 'caretaker'])
    if (same(perms, PRESETS[r])) return { role: r, permissions: perms };
  return { role: 'custom', permissions: perms };
}

export const isSwitch = (k) => SWITCH_SET.has(k);

/** Throws on a typo, so a wrong name fails loudly in tests instead of silently refusing. */
export function checkAction(action) {
  if (action !== ALWAYS && !SWITCH_SET.has(action) && !OWNER_ONLY.includes(action))
    throw new Error(`Unknown permission "${action}"`);
}
