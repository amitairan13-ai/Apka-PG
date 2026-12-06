import '@fontsource-variable/archivo/wdth.css';
import { render } from 'preact';
import { App } from './App.jsx';
import { ErrorBoundary } from './ErrorBoundary.jsx';
import { startServiceWorker } from './install.js';
import { watchErrors } from './report.js';
import { applyTheme } from './theme.js';
import './styles.css';

watchErrors();
applyTheme();
startServiceWorker();

render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
  document.getElementById('app'),
);
