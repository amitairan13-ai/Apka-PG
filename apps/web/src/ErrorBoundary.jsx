// If any screen has a bug, show a calm message with a reload button instead of a blank page.
import { Component } from 'preact';
import { reportError } from './report.js';

export class ErrorBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(err) {
    console.warn('Screen error caught', err);
    reportError(err);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div class="wrap fatal" role="alert">
        <h1>Something went wrong on this screen</h1>
        <p class="mut">Your data is safe. Reload the page to continue.</p>
        <button class="btn" type="button" onClick={() => location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}
