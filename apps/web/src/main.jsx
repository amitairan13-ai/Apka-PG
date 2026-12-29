import '@fontsource-variable/archivo/wdth.css';
import { render } from 'preact';
import { App } from './App.jsx';
import { ErrorBoundary } from './ErrorBoundary.jsx';
import { init as startLanguage } from './i18n.js';
import { startServiceWorker } from './install.js';
import { watchErrors } from './report.js';
import { applyTheme } from './theme.js';
import './styles.css';

watchErrors();
applyTheme();
startServiceWorker();
// The founder panel stays in English.
if (!/^\/founder(\/|$)/.test(location.pathname)) startLanguage();

render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
  document.getElementById('app'),
);
