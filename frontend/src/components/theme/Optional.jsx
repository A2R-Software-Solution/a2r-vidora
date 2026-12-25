import { Component, Suspense } from "react";

// A failed download or a bug in an animation removes that animation, not the
// site. `instead` is shown in its place.
export default class Optional extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    const { children, instead = null } = this.props;
    return this.state.failed ? instead : <Suspense fallback={null}>{children}</Suspense>;
  }
}
