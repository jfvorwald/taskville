import { useEffect } from "react";
import type { Surface } from "./data/capabilities.ts";
import { HistoryProvider } from "./history/index.ts";
import { useForgetAnnounced } from "./overlays/settings/privacy.ts";
import { PairingNotice } from "./pairing/PairingNotice.tsx";
import { sessionMark } from "./pairing/pair.ts";
import { SessionEndProvider, SessionProvider, usePairing } from "./pairing/session.tsx";
import { SceneRoot } from "./SceneRoot.tsx";
import { startWiring } from "./wiring/index.ts";

/** Pairs first. Nothing that asks the engine for data renders until the page is paired. */
export function App({ surface = "browser" }: { surface?: Surface }) {
  const { state, retry, end } = usePairing();
  useEffect(startWiring, []);
  useForgetAnnounced();
  useEffect(() => {
    document.documentElement.dataset.session = sessionMark(state);
  }, [state]);
  if (state.status === "checking") return null;
  if (state.status === "paired") {
    return (
      <SessionEndProvider value={end}>
        <SessionProvider value={state.secret}>
          <HistoryProvider>
            <SceneRoot surface={surface} />
          </HistoryProvider>
        </SessionProvider>
      </SessionEndProvider>
    );
  }
  return <PairingNotice state={state} onRetry={retry} />;
}
