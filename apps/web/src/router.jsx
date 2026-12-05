// Tiny router on the browser's History API: every screen has its own address, the phone's
// Back button works, and links can be shared or bookmarked. The server answers every page
// address with the app (SPA fallback), so a reload on /tenants opens Tenants.
import { useEffect, useState } from 'preact/hooks';

const listeners = new Set();
const current = () => window.location.pathname.replace(/\/+$/, '') || '/';

export function navigate(path, { replace = false } = {}) {
  if (path === current()) return;
  if (replace) window.history.replaceState(null, '', path);
  else window.history.pushState(null, '', path);
  listeners.forEach((fn) => fn(current()));
}

export function useRoute() {
  const [path, setPath] = useState(current());
  useEffect(() => {
    const onPop = () => setPath(current());
    listeners.add(setPath);
    window.addEventListener('popstate', onPop);
    return () => {
      listeners.delete(setPath);
      window.removeEventListener('popstate', onPop);
    };
  }, []);
  return path;
}

/** A normal link that switches screens without reloading. Ctrl/⌘-click still opens a new tab. */
export function Link({ href, onClick, children, ...rest }) {
  const handle = (e) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(href);
  };
  return (
    <a href={href} onClick={handle} {...rest}>
      {children}
    </a>
  );
}
