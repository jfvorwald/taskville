import { useEffect, useLayoutEffect, useMemo } from "react";
import { getSoundSettingsStore } from "../audio/settings.ts";
import { Page, type PageParts } from "../overlays/page.ts";
import { useForgetAnnounced } from "../overlays/settings/privacy.ts";
import { SceneRoot } from "../SceneRoot.tsx";
import { startWiring } from "../wiring/index.ts";
import { Panel } from "./Panel.tsx";
import { Feeding, Foot, More, Rigs, Trouble } from "./parts.tsx";
import type { ViewSource } from "./source.ts";
import styles from "./watch.module.css";

export interface WatchAppProps {
  readonly source: ViewSource;
  /** The wordmark. */
  readonly name?: string;
  /** Where the sign-in is gone: loading the page again leads to it. */
  readonly signIn?: () => void;
}

const reload = () => window.location.reload();

/** The city of every rig, to be watched: no pairing, no History and nothing to answer. */
export function WatchApp({ source, name = "Taskville", signIn = reload }: WatchAppProps) {
  useEffect(startWiring, []);
  // Chimes are made in the browser; the loop behind them would be asked of the relay's origin.
  useLayoutEffect(() => getSoundSettingsStore().set("chimeOnly", true), []);
  useForgetAnnounced();
  const feeding = useMemo(() => ({ source, signIn }), [source, signIn]);
  const parts = useMemo(
    (): PageParts => ({
      name,
      troubled: {
        subscribe: source.status.subscribe,
        getSnapshot: () => source.status.getSnapshot().link.state !== "live",
      },
      Sources: Rigs,
      Trouble,
      Foot,
      More,
      Panel,
    }),
    [source, name],
  );
  return (
    <Feeding.Provider value={feeding}>
      <Page.Provider value={parts}>
        {/* No History stands in the header, so no room is kept for it. */}
        <div className={styles.watch}>
          <SceneRoot surface="watch" source={source} />
        </div>
      </Page.Provider>
    </Feeding.Provider>
  );
}
