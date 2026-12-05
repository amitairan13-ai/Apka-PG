// Who is signed in, which PGs they can open, and which PG is selected right now.
import { useEffect, useState } from 'preact/hooks';
import { api, onSignedOut } from './api.js';

let state = { status: 'loading', profile: null, propertyId: null, error: null };
const listeners = new Set();
const emit = () => listeners.forEach((fn) => fn(state));
const set = (patch) => {
  state = { ...state, ...patch };
  emit();
};

const pickKey = (userId) => `apka-pg:${userId}`;

function choosePropertyId(profile) {
  const ids = profile.properties.map((p) => p.id);
  let saved;
  try {
    saved = localStorage.getItem(pickKey(profile.user.id));
  } catch {
    saved = null; // storage blocked
  }
  if (saved && ids.includes(saved)) return saved;
  if (state.propertyId && ids.includes(state.propertyId)) return state.propertyId;
  return ids[0] || null;
}

export function signedIn(profile) {
  set({ status: 'in', profile, propertyId: choosePropertyId(profile), error: null });
}

export function signedOut() {
  set({ status: 'out', profile: null, propertyId: null, error: null });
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
  try {
    localStorage.setItem(pickKey(state.profile.user.id), id);
  } catch {
    /* still selected for this visit */
  }
  set({ propertyId: id });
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

export const can = (s, permission) => !!s.profile?.permissions?.includes(permission);
export const currentProperty = (s) => s.profile?.properties.find((p) => p.id === s.propertyId) || null;
