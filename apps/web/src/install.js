// "Install the app": on Android (Chrome) it adds Apka PG to the home screen, full screen like any
// app; on Windows and Mac (Chrome or Edge) it becomes a desktop app with its own window and icon.
import { useEffect, useState } from 'preact/hooks';

let promptEvent = null;
const listeners = new Set();
const tell = () => listeners.forEach((fn) => fn());

export function startServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {}); // the app works without it, only slower
  });
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // show our own button instead of the browser's banner
    promptEvent = e;
    tell();
  });
  window.addEventListener('appinstalled', () => {
    promptEvent = null;
    tell();
  });
}

const installed = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;

/** { can: the browser offers installing now, installed: already running as the app, install() } */
export function useInstall() {
  const [, bump] = useState(0);
  useEffect(() => {
    const fn = () => bump((n) => n + 1);
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, []);
  return {
    can: Boolean(promptEvent),
    installed: installed(),
    install: async () => {
      if (!promptEvent) return false;
      const e = promptEvent;
      promptEvent = null;
      tell();
      await e.prompt();
      const { outcome } = await e.userChoice;
      return outcome === 'accepted';
    },
  };
}
