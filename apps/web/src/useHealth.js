// Server + database status. Re-checks by itself when the phone comes back online or the app is
// opened again, so the offline banner clears without the user doing anything.
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { api } from './api.js';

export function useHealth() {
  const [state, setState] = useState({
    checking: true,
    checked: false,
    online: navigator.onLine !== false,
  });
  const busy = useRef(false);

  const check = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setState((s) => ({ ...s, checking: true }));
    const r = await api('GET', '/health');
    busy.current = false;
    setState({
      checking: false,
      checked: true,
      online: navigator.onLine !== false,
      server: r.status > 0,
      db: r.data?.db === 'ok',
      version: r.data?.version || null,
      error: r.ok ? null : r.error,
    });
  }, []);

  useEffect(() => {
    check();
    const onOnline = () => check();
    const onOffline = () => setState((s) => ({ ...s, online: false }));
    const onVisible = () => document.visibilityState === 'visible' && check();
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [check]);

  return [state, check];
}

/** One plain-language line for the current status. */
export function describe(h) {
  if (!h.checked) return { level: 'wait', text: 'Checking connection…' };
  if (!h.online || !h.server) return { level: 'bad', text: 'You’re offline. Changes can’t be saved yet.' };
  if (!h.db) return { level: 'bad', text: 'Server can’t reach its database. Try again shortly.' };
  return { level: 'good', text: 'All systems working' };
}
