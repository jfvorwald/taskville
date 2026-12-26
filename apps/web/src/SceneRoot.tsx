import { Canvas } from "@react-three/fiber";
import { useMemo } from "react";
import { CityRoot } from "./city/index.tsx";
import { RenderPacer } from "./city/runtime/index.ts";
import { HistoryControls, useHistoryPresentation } from "./history/index.ts";
import { AnchorBridge, worldAnchors } from "./overlays/host/index.ts";
import { OverlayRoot } from "./overlays/index.tsx";
import styles from "./SceneRoot.module.css";
import { readCssToken } from "./themes/index.ts";
import { useCityPreview } from "./wiring/cityPreview.ts";

/**
 * The paired app: a WebGL canvas with the DOM overlay layer on top. Later tickets mount into
 * `CityRoot` (3D) and `OverlayRoot` (DOM); this file should not need to change.
 */
export function SceneRoot() {
  const history = useHistoryPresentation();
  const { mode, time } = history;
  const preview = useCityPreview(mode === "history");
  // The preview shows every project at once; a recording is still of one.
  const store = preview !== null && mode === "live" ? preview.scene : history.store;
  const wordsFrom = preview !== null && mode === "live" ? preview.projects : undefined;
  const projectOf = useMemo(
    () =>
      preview !== null && mode === "live"
        ? (agentId: string) => preview.ref(agentId)?.projectId
        : undefined,
    [preview, mode],
  );
  return (
    <div className={styles.root} data-testid="scene-root">
      <Canvas camera={{ position: [16, 14, 16], fov: 45 }} dpr={[1, 2]} frameloop="demand">
        <color attach="background" args={[readCssToken("--tv-scene-bg", "#11141a")]} />
        <AnchorBridge source={worldAnchors} />
        <CityRoot
          store={store}
          mode={mode}
          historyTime={time}
          projectOf={projectOf}
          wordsFrom={wordsFrom}
        />
        <RenderPacer />
      </Canvas>
      <OverlayRoot store={store} mode={mode} preview={preview} />
      <HistoryControls />
    </div>
  );
}
