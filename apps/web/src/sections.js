// Every screen of the app, in one place. `primary` ones sit in the phone's bottom bar (max 5 incl. More).
// Screens arrive milestone by milestone (CLAUDE.md §7); until then each shows what it will do.
export const SECTIONS = [
  {
    path: '/',
    label: 'Home',
    icon: 'home',
    primary: true,
    group: 'Daily',
    ready: true,
  },
  {
    path: '/beds',
    label: 'Beds',
    title: 'Bed map',
    icon: 'bed',
    primary: true,
    group: 'Daily',
    ready: true,
  },
  {
    path: '/tenants',
    label: 'Tenants',
    icon: 'users',
    primary: true,
    group: 'Daily',
    ready: true,
  },
  {
    path: '/payments',
    label: 'Payments',
    icon: 'wallet',
    primary: true,
    group: 'Money',
    ready: true,
  },
  {
    path: '/deposits',
    label: 'Deposits',
    title: 'Deposit register',
    icon: 'shield',
    group: 'Money',
    ready: true,
  },
  {
    path: '/billing',
    label: 'Billing',
    title: 'Monthly billing',
    icon: 'bill',
    group: 'Money',
    ready: true,
  },
  {
    path: '/dues',
    label: 'Dues',
    title: 'Dues & reminders',
    icon: 'bell',
    group: 'Money',
    ready: true,
  },
  {
    path: '/move-out',
    label: 'Move-out',
    title: 'Notice & move-out',
    icon: 'door',
    group: 'Manage',
    ready: true,
  },
  {
    path: '/desk',
    label: 'Desk',
    title: 'Front desk',
    icon: 'desk',
    group: 'Manage',
    ready: true,
  },
  {
    path: '/expenses',
    label: 'Expenses',
    icon: 'receipt',
    group: 'Manage',
    permission: 'expense.view', // owner and manager
    ready: true,
  },
  {
    path: '/reports',
    label: 'Reports',
    icon: 'chart',
    group: 'Manage',
    permission: 'reports.view',
    ready: true,
  },
  {
    path: '/activity',
    label: 'Activity',
    title: 'Activity log',
    icon: 'clock',
    group: 'Manage',
    permission: 'activity.view',
    ready: true,
  },
  {
    path: '/settings',
    label: 'Settings',
    title: 'PG, team & settings',
    icon: 'settings',
    group: 'Manage',
    // Shown to anyone who can change something there (any one of these is enough).
    permission: ['property.create', 'property.edit', 'rooms.manage', 'team.manage'],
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
  { path: '/settings/team', label: 'Team & access', parent: '/settings' },
  { path: '/settings/team/new', label: 'Add a person', parent: '/settings' },
  { path: /^\/settings\/(team|staff)\/[^/]+$/, label: 'Team member', parent: '/settings' },
  { path: '/settings/rooms', label: 'Rooms & beds', parent: '/settings' },
  { path: '/settings/services', label: 'Services', parent: '/settings' },
  { path: '/welcome', label: 'What does your PG offer?', parent: '/' },
  { path: '/tenants/new', label: 'Add tenant', parent: '/tenants' },
  { path: '/tenants/import', label: 'Import tenants', parent: '/tenants' },
  { path: /^\/tenants\/[^/]+\/edit$/, label: 'Edit tenant', parent: '/tenants' },
  { path: /^\/tenants\/[^/]+\/shift$/, label: 'Shift bed', parent: '/tenants' },
  { path: /^\/tenants\/[^/]+\/move-out$/, label: 'Move out', parent: '/tenants' },
  { path: /^\/settlements\/[^/]+$/, label: 'Settlement', parent: '/move-out' },
  { path: /^\/tenants\/[^/]+$/, label: 'Tenant', parent: '/tenants' },
  { path: '/settings/rooms/new', label: 'Add rooms', parent: '/settings' },
  { path: '/payments/new', label: 'Collect payment', parent: '/payments' },
  { path: /^\/receipts\/[^/]+$/, label: 'Receipt', parent: '/payments' },
  { path: /^\/invoices\/[^/]+$/, label: 'Bill', parent: '/billing' },
  { path: /^\/settings\/rooms\/[^/]+$/, label: 'Room', parent: '/settings' },
];

export function findSection(path) {
  if (path === MORE.path) return MORE;
  const s = SECTIONS.find((x) => x.path === path);
  if (s) return s;
  const e = EXTRA.find((x) => (typeof x.path === 'string' ? x.path === path : x.path.test(path)));
  return e ? { ...e, extra: true } : null;
}
