import { Component, type ReactNode } from 'react';
import './incident.css';

/** If the screen breaks, say so and offer a way back. The session survives a reload. */
export class Crashed extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="page page-narrow" role="alert">
        <h1>This screen stopped working</h1>
        <p>You are still in the incident. Reload to get the live picture back.</p>
        <button type="button" className="primary" onClick={() => window.location.reload()}>
          Reload
        </button>
      </main>
    );
  }
}
