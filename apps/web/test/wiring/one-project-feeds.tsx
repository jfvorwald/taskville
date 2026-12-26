import { useEffect } from "react";
import { selectionStore } from "../../src/city/interaction/selection.ts";
import { projectSelection, useCurrentProjectId } from "../../src/data/project.ts";
import { dataStore } from "../../src/data/store.ts";
import { startSync } from "../../src/data/sync.ts";
import { attentionStore, startAttentionSync } from "../../src/overlays/header/attentionSync.ts";
import { useSession } from "../../src/pairing/session.tsx";

/**
 * Fills the app's stores for an overlay layer mounted alone: one project's stream and the global
 * attention feed. In the app the live city does this (wiring/liveCity.ts). Mount it after the
 * layer, so that the layer's own effects run first.
 */
export function OneProjectFeeds() {
  const secret = useSession();
  const projectId = useCurrentProjectId();
  useEffect(() => {
    const sync = startSync({ store: dataStore, projectId, secret });
    const timer = setInterval(() => dataStore.getState().refreshAttention(), 15_000);
    return () => {
      clearInterval(timer);
      void sync.stop();
    };
  }, [projectId, secret]);
  // The selected agent belongs to the project that was shown; it is not in the next one.
  useEffect(
    () =>
      projectSelection.subscribe((state, before) => {
        if (state.projectId !== before.projectId) selectionStore.select(null);
      }),
    [],
  );
  useEffect(() => {
    const sync = startAttentionSync({ store: attentionStore, secret });
    return () => {
      void sync.stop();
    };
  }, [secret]);
  return null;
}
