import { Canvas } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import { CityRoot } from "./city/index.tsx";
import { RenderPacer } from "./city/runtime/index.ts";
import { HistoryControls, useHistoryPresentation } from "./history/index.ts";
import { AnchorBridge, worldAnchors } from "./overlays/host/index.ts";
import { OverlayRoot } from "./overlays/index.tsx";
import { CanvasBoundary } from "./overlays/miniature/CanvasBoundary.tsx";
import { drawing, watchDrawing } from "./overlays/miniature/drawing.ts";
import { UndrawnRows } from "./overlays/miniature/UndrawnRows.tsx";
import styles from "./SceneRoot.module.css";
import { readCssToken, themeController } from "./themes/index.ts";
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
  // Where the renderer cannot start there is no canvas; while a canvas has lost its drawing it is
  // kept, out of sight, to get it back.
  const [able, setAble] = useState(true);
  useEffect(() => {
    drawing.set(able);
    return () => drawing.set(true);
  }, [able]);
  // The city gives the page its theme; with no city, that is done here.
  useLayoutEffect(
    () => (able ? undefined : themeController.attach(document.documentElement)),
    [able],
  );
  const drawn = useSyncExternalStore(drawing.subscribe, drawing.getSnapshot) && able;
  return (
    <div className={styles.root} data-testid="scene-root">
      {able && (
        <div className={styles.city} style={drawn ? undefined : { visibility: "hidden" }}>
          <CanvasBoundary onFail={() => setAble(false)}>
            <Canvas
              camera={{ position: [16, 14, 16], fov: 45 }}
              dpr={[1, 2]}
              frameloop="demand"
              onCreated={({ gl }) => watchDrawing(gl.domElement)}
            >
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
          </CanvasBoundary>
        </div>
      )}
      {!able && <UndrawnRows store={store} projects={wordsFrom} />}
      <OverlayRoot store={store} mode={mode} preview={preview} />
      <HistoryControls />
    </div>
  );
}
