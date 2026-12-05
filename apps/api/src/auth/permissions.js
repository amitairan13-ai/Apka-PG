// Who may do what (brief §4). The ONE place roles are decided; the server checks every request
// against this list. Later milestones add their actions here, with a test for each role.
export const ROLES = ['owner', 'manager', 'caretaker'];

const ALL = new Set(ROLES);
const OWNER = new Set(['owner']);

export const PERMISSIONS = {
  'property.view': ALL,
  'property.create': OWNER,
  'property.edit': OWNER,
  'staff.view': OWNER,
  'staff.manage': OWNER,
  'rooms.view': ALL, // bed map, floors, rooms
  'rooms.manage': OWNER, // add / edit / remove floors, rooms and beds ("setup", brief §4)
};

export function can(role, action) {
  const allowed = PERMISSIONS[action];
  if (!allowed) throw new Error(`Unknown permission "${action}"`); // a typo must fail loudly in tests
  return allowed.has(role);
}

export const permissionsFor = (role) => Object.keys(PERMISSIONS).filter((a) => PERMISSIONS[a].has(role));
