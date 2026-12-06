// The permission switches, as the Team & access screen shows them. The server decides
// (apps/api/src/auth/permissions.js); a test keeps these lists exactly the same as its lists.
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

export const SWITCHES = SWITCH_GROUPS.flatMap((g) => g.items.map(([k]) => k));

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

export const PRESETS = {
  admin: [
    'rooms.view',
    'tenant.view',
    'tenant.kyc',
    'money.view',
    'billing.view',
    'dues.view',
    'desk.view',
    'expense.view',
    'reports.view',
    'activity.view',
    'tenant.manage',
    'tenant.rent',
    'tenant.agreement',
    'money.collect',
    'money.backdate',
    'money.adjust',
    'money.reverse',
    'billing.meter',
    'billing.generate',
    'tenant.settle',
    'tenant.unsettle',
    'expense.manage',
    'desk.manage',
    'dues.remind',
    'property.edit',
    'rooms.manage',
    'tenant.import',
    'team.manage',
  ],
  manager: [
    'rooms.view',
    'tenant.view',
    'tenant.kyc',
    'money.view',
    'billing.view',
    'dues.view',
    'desk.view',
    'expense.view',
    'reports.view',
    'activity.view',
    'tenant.manage',
    'tenant.rent',
    'tenant.agreement',
    'money.collect',
    'money.backdate',
    'money.adjust',
    'money.reverse',
    'billing.meter',
    'billing.generate',
    'tenant.settle',
    'expense.manage',
    'desk.manage',
    'dues.remind',
  ],
  caretaker: [
    'rooms.view',
    'tenant.view',
    'tenant.kyc',
    'money.view',
    'billing.view',
    'dues.view',
    'desk.view',
    'tenant.manage',
    'money.collect',
    'billing.meter',
    'desk.manage',
    'dues.remind',
  ],
};

export const ROLE_INFO = {
  admin: ['Admin', 'Partner or family: everything in their PGs, including settings, rooms and team'],
  manager: ['Manager', 'Runs the PG day to day: everything except settings, rooms, team and imports'],
  caretaker: ['Caretaker', 'On-site: beds, tenants, collecting payments, reminders and the front desk'],
  custom: ['Custom', 'You choose each thing they can do'],
};
export const roleName = (r) => ROLE_INFO[r]?.[0] || (r === 'owner' ? 'Owner' : r === 'mixed' ? 'Mixed' : r);

/** Adds every switch the chosen ones need, in screen order. */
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

/** Switches that need this one (so unticking it unticks them too). */
export function dependents(key) {
  return SWITCHES.filter((k) => withNeeds([k]).includes(key) && k !== key);
}

const same = (a, b) => a.length === b.length && a.every((k, i) => k === b[i]);

/** The role name these switches show as (a preset's name if they match it exactly). */
export function roleFor(role, permissions) {
  if (role === 'admin') return 'admin';
  for (const r of ['manager', 'caretaker']) if (same(permissions, PRESETS[r])) return r;
  return 'custom';
}
