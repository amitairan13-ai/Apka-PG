// Who is signed in, which PGs they can open, and which PG is selected right now.
import { useEffect, useState } from 'preact/hooks';
import { api, onSignedOut } from './api.js';

let state = { status: 'loading', profile: null, propertyId: null, allMode: false, error: null };
const listeners = new Set();
const emit = () => listeners.forEach((fn) => fn(state));
const set = (patch) => {
  state = { ...state, ...patch };
  emit();
};

const pickKey = (userId) => `apka-pg:${userId}`;

const readSaved = (userId, suffix = '') => {
  try {
    return localStorage.getItem(pickKey(userId) + suffix);
  } catch {
    return null; // storage blocked
  }
};
const save = (userId, value, suffix = '') => {
  try {
    localStorage.setItem(pickKey(userId) + suffix, value);
  } catch {
    /* still chosen for this visit */
  }
};

/** PGs that count for "All PGs" (archived ones are only looked at one by one). */
export const activePgs = (s) => s.profile?.properties.filter((p) => !p.archived) || [];

function choosePropertyId(profile) {
  const ids = profile.properties.map((p) => p.id);
  const active = profile.properties.filter((p) => !p.archived).map((p) => p.id);
  const saved = readSaved(profile.user.id);
  if (saved && ids.includes(saved)) return saved;
  if (state.propertyId && ids.includes(state.propertyId)) return state.propertyId;
  return active[0] || ids[0] || null;
}

/** "All PGs" stays chosen on this phone (brief B1), and only makes sense with 2 or more PGs. */
function chooseAllMode(profile) {
  if (profile.properties.filter((p) => !p.archived).length < 2) return false;
  const saved = readSaved(profile.user.id, ':all');
  if (saved !== null) return saved === '1';
  return state.profile?.user.id === profile.user.id ? state.allMode : false;
}

export function signedIn(profile) {
  set({
    status: 'in',
    profile,
    propertyId: choosePropertyId(profile),
    allMode: chooseAllMode(profile),
    error: null,
  });
}

export function signedOut() {
  set({ status: 'out', profile: null, propertyId: null, allMode: false, error: null });
}

/** Ask the server who we are (on app start, and after changes to PGs). */
export async function refresh() {
  const r = await api('GET', '/auth/me');
  if (r.ok) signedIn(r.data);
  else if (r.status === 401) signedOut();
  else set({ status: state.profile ? 'in' : 'error', error: r.error }); // offline: keep what we had
  return r;
}

export function selectProperty(id) {
  if (!state.profile || !state.profile.properties.some((p) => p.id === id)) return;
  save(state.profile.user.id, id);
  save(state.profile.user.id, '0', ':all');
  set({ propertyId: id, allMode: false });
}

/** Look at every PG together. Read-only: anything that changes data asks "Which PG?" first. */
export function selectAll() {
  if (!state.profile || activePgs(state).length < 2) return;
  save(state.profile.user.id, '1', ':all');
  set({ allMode: true });
}

export async function signOut(all = false) {
  const r = await api('POST', all ? '/auth/logout-all' : '/auth/logout');
  if (r.ok || r.status === 401) signedOut();
  return r;
}

onSignedOut(signedOut);

export function useSession() {
  const [s, setS] = useState(state);
  useEffect(() => {
    listeners.add(setS);
    setS(state);
    return () => listeners.delete(setS);
  }, []);
  return s;
}

/** May the person do this — in the PG they are working in, or account-wide (e.g. add a PG)? */
export const can = (s, permission) =>
  Boolean(
    s.profile?.permissions?.includes(permission) ||
    s.profile?.properties.find((p) => p.id === s.propertyId)?.permissions?.includes(permission),
  );
export const currentProperty = (s) => s.profile?.properties.find((p) => p.id === s.propertyId) || null;
