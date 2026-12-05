// Load data for a screen: { loading, data, error, reload }. Ignores answers that arrive after the
// screen was left (no flicker of old data). A null path loads nothing.
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { api } from './api.js';

export function useLoad(path) {
  const [st, setSt] = useState({ loading: true, data: null, error: null });
  const live = useRef(0);
  const reload = useCallback(async () => {
    const ticket = ++live.current;
    if (!path) {
      setSt({ loading: false, data: null, error: null });
      return;
    }
    setSt((o) => ({ ...o, loading: true, error: null }));
    const r = await api('GET', path);
    if (ticket !== live.current) return;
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
