import { Component, type ReactNode } from "react";

/**
 * M11.18: whether the city can be drawn is what its real renderer says. One that cannot start, or
 * that fails, takes the canvas with it and nothing else: the overlays and their data stand.
 */
export class CanvasBoundary extends Component<
  { onFail: () => void; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch() {
    this.props.onFail();
  }

  override render() {
    return this.state.failed ? null : this.props.children;
  }
}
