import { Canvas } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import { CityRoot } from "./city/index.tsx";
import { createLabelStore, movementLabels, withDrawn } from "./city/movement/labels.ts";
import { RenderPacer } from "./city/runtime/index.ts";
import type { Surface } from "./data/capabilities.ts";
import type { CitySource } from "./data/citySource.ts";
import { useProjectFilter } from "./data/project.ts";
import { useData } from "./data/react.ts";
import type { DataStore } from "./data/store.ts";
import { HistoryControls, useHistoryPresentation } from "./history/index.ts";
import { AnchorBridge, worldAnchors } from "./overlays/host/index.ts";
import { OverlayRoot } from "./overlays/index.tsx";
import { CanvasBoundary } from "./overlays/miniature/CanvasBoundary.tsx";
import { drawing, watchDrawing } from "./overlays/miniature/drawing.ts";
import { UndrawnRows } from "./overlays/miniature/UndrawnRows.tsx";
import styles from "./SceneRoot.module.css";
import { readCssToken, themeController } from "./themes/index.ts";
import { useLiveCity } from "./wiring/liveCity.ts";

/**
 * Marks the city while the engine is offline, for the veil the style draws over the canvas. Alone,
 * so that losing the engine redraws nothing of the city.
 */
function Offline({ engine }: { engine: DataStore }) {
  const connection = useData((s) => s.connection, engine);
  return connection === "stale" ? <span data-offline="" hidden /> : null;
}

/**
 * The paired app: a WebGL canvas with the DOM overlay layer on top. Later tickets mount into
 * `CityRoot` (3D) and `OverlayRoot` (DOM); this file should not need to change. A page fed by
 * another source than the engine gives it, and needs no pairing (M12.02).
 */
export function SceneRoot({ surface, source }: { surface: Surface; source?: CitySource }) {
  const history = useHistoryPresentation();
  const { mode, time } = history;
  const live = mode === "live";
  const { city, old } = useLiveCity(!live, surface, source);
  const filter = useProjectFilter();
  // Live, the city holds every project; a recording is of one.
  const store = live ? city.drawn : history.store;
  const wordsFrom = live ? city.projects : undefined;
  const projectOf = useMemo(
    () => (live ? (agentId: string) => city.ref(agentId)?.projectId : undefined),
    [city, live],
  );
  // Under a filter the city draws less than the list holds: its rows come from everyone, those
  // drawn as the city says them.
  const [everyone] = useState(createLabelStore);
  const [listed] = useState(() => withDrawn(everyone, movementLabels));
  const limited = live && filter !== null;
  // Where the renderer cannot start there is no canvas; while a canvas has lost its drawing it is
  // kept, out of sight, to get it back.
  const [able, setAble] = useState(true);
  useEffect(() => {
    drawing.set(able);
    return () => drawing.set(true);
  }, [able]);
  // The city gives the page its theme; with no city, that is done here.
  const canvas = able && !old;
  useLayoutEffect(
    () => (canvas ? undefined : themeController.attach(document.documentElement)),
    [canvas],
  );
  const drawn = useSyncExternalStore(drawing.subscribe, drawing.getSnapshot) && able;
  if (old) {
    return (
      <div className={styles.root} data-testid="scene-root">
        <p className={styles.old} role="alert">
          This Taskville engine is too old to show the city. Update it and start it again, then
          reload this page.
        </p>
      </div>
    );
  }
  return (
    <div className={styles.root} data-testid="scene-root">
      {able && (
        <div className={styles.city} style={drawn ? undefined : { visibility: "hidden" }}>
          {/* A recording is not what was last known of the live city. */}
          {live && <Offline engine={city.scene} />}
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
                view={live ? (filter ?? "") : undefined}
                surface={surface}
              />
              <RenderPacer />
            </Canvas>
          </CanvasBoundary>
        </div>
      )}
      {!able && <UndrawnRows store={store} projects={wordsFrom} surface={surface} />}
      {limited && (
        <UndrawnRows
          store={city.scene}
          projects={city.projects}
          labels={everyone}
          surface={surface}
        />
      )}
      <OverlayRoot
        store={store}
        mode={mode}
        surface={surface}
        city={city}
        everyone={limited ? listed : undefined}
      />
      <HistoryControls surface={surface} />
    </div>
  );
}
