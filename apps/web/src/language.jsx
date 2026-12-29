// Language of the screens on this device. Bills, receipts and saved data are not affected.
import { useEffect, useState } from 'preact/hooks';
import { LANGS, onChange, saved, setLanguage } from './i18n.js';

export function LanguagePicker() {
  const [lang, setLang] = useState(saved);
  const [failed, setFailed] = useState(false);
  useEffect(() => onChange(() => setLang(saved())), []);
  const pick = async (code) => {
    setLang(code);
    const ok = await setLanguage(code);
    setFailed(!ok);
    if (!ok) setLang(saved());
  };
  return (
    <>
      <select
        class="input lang-pick"
        aria-label="Language"
        value={lang}
        onChange={(e) => pick(e.currentTarget.value)}
      >
        {LANGS.map(([code, name]) => (
          <option key={code} value={code} lang={code} translate="no">
            {name}
          </option>
        ))}
      </select>
      {failed && (
        <span class="small" role="alert">
          Could not load this language. Check your internet and try again.
        </span>
      )}
    </>
  );
}
