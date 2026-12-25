import { Component } from "react";
import "./LoadBoundary.css";

// Parts of the app download only when they are opened. If that fails (a dropped
// connection, or a tab left open across an update), or the part crashes, this
// says so in its place. Without it React would remove the whole page.
// A changed `resetKey` tries again.
export default class LoadBoundary extends Component {
  state = { failed: false, resetKey: this.props.resetKey };

  static getDerivedStateFromError() { return { failed: true }; }

  static getDerivedStateFromProps({ resetKey }, state) {
    return resetKey === state.resetKey ? null : { failed: false, resetKey };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const message = (
      <div className="load-failed" role="alert">
        <strong>This part didn&apos;t load.</strong>
        <p>Refresh the page to get the latest version and try again.</p>
        <button type="button" onClick={() => window.location.reload()}>Refresh</button>
      </div>
    );
    return this.props.overlay ? <div className="auth-backdrop">{message}</div> : message;
  }
}
