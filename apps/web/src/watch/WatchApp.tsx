import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { getSoundSettingsStore } from "../audio/settings.ts";
import { Page, type PageParts } from "../overlays/page.ts";
import { forgetAnnounced, useForgetAnnounced } from "../overlays/settings/privacy.ts";
import { SceneRoot } from "../SceneRoot.tsx";
import { startWiring } from "../wiring/index.ts";
import { Panel } from "./Panel.tsx";
import { Feeding, Foot, More, Rigs, Trouble } from "./parts.tsx";
import type { ViewSource } from "./source.ts";

export interface WatchAppProps {
  readonly source: ViewSource;
  /** The wordmark. */
  readonly name?: string;
  /** Where the sign-in is gone: loading the page again leads to it. */
  readonly signIn?: () => void;
}

const reload = () => window.location.reload();

/**
 * Where nobody may look any more, the names a screen reader was told leave the page too, and any
 * it is still told of those who go.
 */
function useForgetOnSignOut({ status }: ViewSource): void {
  const gone = useSyncExternalStore(status.subscribe, () => {
    const { link } = status.getSnapshot();
    return link.state === "lost" && link.why === "signed_out";
  });
  useEffect(() => {
    if (!gone) return;
    forgetAnnounced();
    const observer = new MutationObserver(forgetAnnounced);
    observer.observe(document.body, { subtree: true, childList: true });
    return () => observer.disconnect();
  }, [gone]);
}

/** The city of every rig, to be watched: no pairing, no History and nothing to answer. */
export function WatchApp({ source, name = "Taskville", signIn = reload }: WatchAppProps) {
  useEffect(startWiring, []);
  // Chimes are made in the browser; the loop behind them would be asked of the relay's origin.
  useLayoutEffect(() => getSoundSettingsStore().set("chimeOnly", true), []);
  useForgetAnnounced();
  useForgetOnSignOut(source);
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
        <SceneRoot surface="watch" source={source} />
      </Page.Provider>
    </Feeding.Provider>
  );
}
