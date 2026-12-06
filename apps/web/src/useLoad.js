// Load data for a screen: { loading, data, error, reload }. Ignores answers that arrive after the
// screen was left (no flicker of old data). A null path loads nothing.
// A screen seen a moment ago shows its last data at once while the fresh copy loads (see api.js:
// those copies are forgotten on every save, so nothing out of date is shown after a change).
// Screens with a form pass { fresh: true }: a form is filled in from the server's current answer
// only, never from a remembered copy (another phone may have changed something a moment ago).
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { api, currentGeneration, remember, rememberedGet } from './api.js';

export function useLoad(path, { fresh = false } = {}) {
  const [st, setSt] = useState(() => ({
    loading: true,
    data: path && !fresh ? rememberedGet(path) : null,
    error: null,
  }));
  const live = useRef(0);
  const reload = useCallback(async () => {
    const ticket = ++live.current;
    if (!path) {
      setSt({ loading: false, data: null, error: null });
      return;
    }
    setSt((o) => ({ ...o, loading: true, error: null }));
    const gen = currentGeneration();
    const r = await api('GET', path);
    if (ticket !== live.current) return;
    if (r.ok) remember(path, r.data, gen);
    setSt({ loading: false, data: r.ok ? r.data : null, error: r.ok ? null : r.error, status: r.status });
  }, [path]);
  useEffect(() => {
    reload();
    return () => {
      live.current++;
    };
  }, [reload]);
  return { ...st, reload };
}
