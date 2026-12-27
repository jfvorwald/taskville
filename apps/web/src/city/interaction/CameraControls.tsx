import { useSyncExternalStore } from "react";
import { InteractiveRegion } from "../../overlays/host/InteractiveRegion.tsx";
import type { OverlayDefinition, OverlayProps } from "../../overlays/host/types.ts";
import styles from "./camera-controls.module.css";
import { cameraRig } from "./cameraRig.ts";

const ORBIT_STEP = 15;
const ZOOM_STEP = 1.25;

/**
 * The city with a way around it, its arrow at the end it turns to. A curved arrow alone reads as
 * undo.
 */
function TurnIcon({ left = false }: { readonly left?: boolean }) {
  return (
    <svg className={styles.turn} viewBox="0 0 24 24" aria-hidden="true">
      <g transform={left ? "matrix(-1 0 0 1 24 0)" : undefined}>
        <path data-part="city" d="M12 3.5 18 7l-6 3.5L6 7z" />
        <path data-part="way" d="M3 12c0 3.6 4 6.5 9 6.5s9-2.9 9-6.5" />
        <path data-part="head" d="M17.8 14.4 21 11.8l1.9 3.6" />
      </g>
    </svg>
  );
}

/**
 * Turn, zoom and reset buttons for the city camera. The wrapper also carries the current view and
 * the selected id as data attributes, so automation can read them without reaching into the canvas.
 */
export function CameraControls({ selection }: OverlayProps) {
  const view = useSyncExternalStore(
    cameraRig.subscribe,
    cameraRig.getSnapshot,
    cameraRig.getSnapshot,
  );
  const isDefault =
    view.azimuthOffset === 0 && view.zoom === 1 && view.panX === 0 && view.panZ === 0;
  return (
    <InteractiveRegion
      className={styles.bar}
      role="group"
      aria-label="Camera"
      data-testid="camera-controls"
      data-azimuth-offset={view.azimuthOffset}
      data-zoom={view.zoom}
      data-selected-id={selection.selectedId ?? ""}
    >
      <button
        type="button"
        className={styles.button}
        aria-label="Turn left"
        onClick={() => cameraRig.orbitBy(-ORBIT_STEP)}
      >
        <TurnIcon left />
      </button>
      <button
        type="button"
        className={styles.button}
        aria-label="Turn right"
        onClick={() => cameraRig.orbitBy(ORBIT_STEP)}
      >
        <TurnIcon />
      </button>
      <button
        type="button"
        className={styles.button}
        aria-label="Zoom in"
        onClick={() => cameraRig.zoomBy(ZOOM_STEP)}
      >
        +
      </button>
      <button
        type="button"
        className={styles.button}
        aria-label="Zoom out"
        onClick={() => cameraRig.zoomBy(1 / ZOOM_STEP)}
      >
        {"−"}
      </button>
      <button
        type="button"
        className={styles.button}
        disabled={isDefault}
        onClick={() => cameraRig.reset()}
      >
        Reset view
      </button>
    </InteractiveRegion>
  );
}

export const cameraControlsOverlay: OverlayDefinition = {
  id: "camera-controls",
  slot: "header",
  modes: ["live", "history"],
  Component: CameraControls,
};
