// Every screen of the app, in one place. `primary` ones sit in the phone's bottom bar (max 5 incl. More).
// Screens arrive milestone by milestone (CLAUDE.md §7); until then each shows what it will do.
export const SECTIONS = [
  {
    path: '/',
    label: 'Home',
    icon: 'home',
    primary: true,
    group: 'Daily',
  },
  {
    path: '/beds',
    label: 'Beds',
    title: 'Bed map',
    icon: 'bed',
    primary: true,
    group: 'Daily',
    milestone: 2,
    blurb:
      'Every bed as a tile, floor by floor — see at a glance what is vacant, occupied, on notice or booked.',
    points: [
      'Set up floors, rooms (1–15 sharing, AC, balcony, bathroom) and beds',
      'Filter by AC, balcony, sharing or vacant only',
      'A marker on every bed with dues',
    ],
  },
  {
    path: '/tenants',
    label: 'Tenants',
    icon: 'users',
    primary: true,
    group: 'Daily',
    milestone: 3,
    blurb: 'Everyone staying with you, with their bed, rent, deposit, agreement and documents.',
    points: [
      'Add a tenant with guardian, emergency contact and ID photo',
      'Future move-ins as bookings',
      'Shift bed, revise rent, import your existing tenants from Excel',
    ],
  },
  {
    path: '/payments',
    label: 'Payments',
    icon: 'wallet',
    primary: true,
    group: 'Money',
    milestone: 4,
    blurb:
      'Collect rent and deposits by cash, UPI, bank, card or cheque, with a receipt to share on WhatsApp.',
    points: [
      'A receipt with your PG name for every payment',
      'A wrong entry is reversed with a reason — never deleted',
      'Deposits kept separate from rent',
    ],
  },
  {
    path: '/billing',
    label: 'Billing',
    title: 'Monthly billing',
    icon: 'bill',
    group: 'Money',
    milestone: 5,
    blurb: 'Generate every tenant’s monthly bill in one go: rent, food, laundry, parking and electricity.',
    points: [
      'Meter readings per room, split fairly by days stayed',
      'Running it twice never makes double bills',
      'Late fees only after the due date and grace days',
    ],
  },
  {
    path: '/dues',
    label: 'Dues',
    title: 'Dues & reminders',
    icon: 'bell',
    group: 'Money',
    milestone: 7,
    blurb: 'Who owes what, oldest first, with a ready WhatsApp reminder that includes your UPI ID.',
    points: ['Mark who you reminded and when', 'Pending paperwork: KYC, police verification, agreement'],
  },
  {
    path: '/move-out',
    label: 'Move-out',
    title: 'Notice & move-out',
    icon: 'door',
    group: 'Manage',
    milestone: 6,
    blurb: 'Notice, final settlement and deposit refund — worked out for you, step by step.',
    points: [
      'Short-notice and lock-in warnings',
      'Live preview of the settlement before you confirm',
      'Agreement end-date alerts and renewals',
    ],
  },
  {
    path: '/desk',
    label: 'Desk',
    title: 'Front desk',
    icon: 'desk',
    group: 'Manage',
    milestone: 7,
    blurb: 'Complaints, visitor log and the notice board.',
    points: ['Assign complaints and track them to resolved', 'Visitor in and out times'],
  },
  {
    path: '/expenses',
    label: 'Expenses',
    icon: 'receipt',
    group: 'Manage',
    milestone: 7,
    blurb: 'What the PG spends, by category.',
    points: ['A wrong expense is voided with a reason, never deleted'],
  },
  {
    path: '/reports',
    label: 'Reports',
    icon: 'chart',
    group: 'Manage',
    milestone: 7,
    blurb: 'Billed vs collected, profit and loss, occupancy and the deposit register.',
    points: ['Last 6 months at a glance', 'Collection by payment mode'],
  },
  {
    path: '/settings',
    label: 'Settings',
    title: 'PG, staff & settings',
    icon: 'settings',
    group: 'Manage',
    permission: 'staff.view', // owner only
    ready: true,
  },
];

export const MORE = { path: '/more', label: 'More', icon: 'more' };
export const GROUPS = ['Daily', 'Money', 'Manage'];

/** Screens that aren't in the menu, for page titles. */
const EXTRA = [
  { path: '/account', label: 'Your account' },
  { path: '/settings/pgs/new', label: 'Add a PG', parent: '/settings' },
  { path: /^\/settings\/pgs\/[^/]+$/, label: 'Edit PG', parent: '/settings' },
  { path: '/settings/staff/new', label: 'Add staff', parent: '/settings' },
  { path: /^\/settings\/staff\/[^/]+$/, label: 'Staff member', parent: '/settings' },
];

export function findSection(path) {
  if (path === MORE.path) return MORE;
  const s = SECTIONS.find((x) => x.path === path);
  if (s) return s;
  const e = EXTRA.find((x) => (typeof x.path === 'string' ? x.path === path : x.path.test(path)));
  return e ? { ...e, extra: true } : null;
}
