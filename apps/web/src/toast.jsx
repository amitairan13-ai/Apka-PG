// Short "Saved" messages at the bottom of the screen. Read aloud by screen readers.
import { useEffect, useState } from 'preact/hooks';

let items = [];
let seq = 0;
const listeners = new Set();
const emit = () => listeners.forEach((fn) => fn(items));

export function toast(text, { tone = 'ok', ms = 3500 } = {}) {
  const id = ++seq;
  items = [...items.slice(-2), { id, text, tone }];
  emit();
  setTimeout(() => {
    items = items.filter((t) => t.id !== id);
    emit();
  }, ms);
}

export function Toasts() {
  const [list, setList] = useState(items);
  useEffect(() => {
    listeners.add(setList);
    return () => listeners.delete(setList);
  }, []);
  return (
    <div class="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} class={`toast toast-${t.tone}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}
