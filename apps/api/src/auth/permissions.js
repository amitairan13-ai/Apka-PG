// Who may do what (brief §4). The ONE place roles are decided; the server checks every request
// against this list. Later milestones add their actions here, with a test for each role.
export const ROLES = ['owner', 'manager', 'caretaker'];

const ALL = new Set(ROLES);
const OWNER = new Set(['owner']);
const OWNER_MANAGER = new Set(['owner', 'manager']);

export const PERMISSIONS = {
  'property.view': ALL,
  'property.create': OWNER,
  'property.edit': OWNER,
  'staff.view': OWNER,
  'staff.manage': OWNER,
  'rooms.view': ALL, // bed map, floors, rooms
  'rooms.manage': OWNER, // add / edit / remove floors, rooms and beds ("setup", brief §4)
  'tenant.view': ALL,
  'tenant.manage': ALL, // add, edit, shift bed, cancel a booking, ID photos
  'tenant.rent': OWNER_MANAGER, // a rent other than the room's, discounts (caretakers can't, §4)
  'tenant.import': OWNER,
  'money.view': ALL, // accounts, statements, receipts, payments list, deposit register
  'money.collect': ALL, // collect payments and deposits, share receipts
  'money.adjust': OWNER_MANAGER, // charges, credits, refund an advance, opening balances, deposit refund / keep
  'money.reverse': OWNER_MANAGER, // reversals (caretakers can't, brief §4)
  'billing.view': ALL, // billing screen, bills
  'billing.meter': ALL, // meter readings (locked once billed)
  'billing.generate': OWNER_MANAGER, // generate bills, apply late fees (caretakers can't, brief §4)
  'tenant.settle': OWNER_MANAGER, // move-out settlement (caretakers can't, brief §4)
  'tenant.unsettle': OWNER, // undo a settlement made by mistake
  'tenant.agreement': OWNER_MANAGER, // renew or change an agreement
  'dues.view': ALL, // dues list and pending paperwork
  'dues.remind': ALL, // WhatsApp reminder, mark reminded
  'desk.view': ALL, // complaints, visitors, notice board
  'desk.manage': ALL,
  'expense.view': OWNER_MANAGER, // caretakers can't (brief §4)
  'expense.manage': OWNER_MANAGER, // add, void with a reason
  'reports.view': OWNER_MANAGER,
  'activity.view': OWNER_MANAGER,
};

export function can(role, action) {
  const allowed = PERMISSIONS[action];
  if (!allowed) throw new Error(`Unknown permission "${action}"`); // a typo must fail loudly in tests
  return allowed.has(role);
}

export const permissionsFor = (role) => Object.keys(PERMISSIONS).filter((a) => PERMISSIONS[a].has(role));
