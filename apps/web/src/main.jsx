import '@fontsource-variable/archivo/wdth.css';
import { render } from 'preact';
import { App } from './App.jsx';
import { ErrorBoundary } from './ErrorBoundary.jsx';
import { applyTheme } from './theme.js';
import './styles.css';

applyTheme();

render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
  document.getElementById('app'),
);
