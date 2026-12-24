import type { DataStore } from "../../data/store.ts";
import type { AgentCounts, Selector } from "../../overlays/host/types.ts";
import { agentCounts } from "./models.ts";

/** The header's `counts` selector over the data store; same reference until the counts change. */
export function countsSelector(store: DataStore): Selector<AgentCounts> {
  let state = store.getState().state;
  let counts = store.getState().counts;
  let value = agentCounts(state, counts);
  return {
    subscribe: (listener) => store.subscribe(listener),
    getSnapshot() {
      const s = store.getState();
      if (s.state !== state || s.counts !== counts) {
        state = s.state;
        counts = s.counts;
        const next = agentCounts(state, counts);
        if (next.active !== value.active || next.needsYou !== value.needsYou) value = next;
      }
      return value;
    },
  };
}
