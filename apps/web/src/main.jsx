import { render } from 'preact';
import { App } from './App.jsx';
import { ErrorBoundary } from './ErrorBoundary.jsx';
import './styles.css';

render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
  document.getElementById('app'),
);
