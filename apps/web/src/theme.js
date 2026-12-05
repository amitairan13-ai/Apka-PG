// Light / dark / follow-the-phone theme, remembered on this device.
import { useState } from 'preact/hooks';

const KEY = 'apka-theme';
const ORDER = ['system', 'light', 'dark'];

function read() {
  try {
    const v = localStorage.getItem(KEY);
    return ORDER.includes(v) ? v : 'system';
  } catch {
    return 'system'; // private mode / storage blocked
  }
}

export function applyTheme(theme = read()) {
  const root = document.documentElement;
  if (theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', theme);
}

export function useTheme() {
  const [theme, setTheme] = useState(read);
  const next = () => {
    const t = ORDER[(ORDER.indexOf(theme) + 1) % ORDER.length];
    try {
      localStorage.setItem(KEY, t);
    } catch {
      /* not saved, still applied for this visit */
    }
    applyTheme(t);
    setTheme(t);
  };
  return [theme, next];
}
