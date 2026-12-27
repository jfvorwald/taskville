import { useEffect } from "react";
import type { Surface } from "../data/capabilities.ts";
import { useData } from "../data/react.ts";
import { type DataStore, dataStore } from "../data/store.ts";
import { useHistoryPresentation } from "../history/ui/HistoryProvider.tsx";
import { ThemedCity } from "../themes/core/index.ts";
import type { ProjectsSource } from "../wiring/agentWords.ts";
import { useReducedMotion } from "../wiring/index.ts";
import { EnvelopeLayer } from "./crew/envelopes/EnvelopeLayer.tsx";
import { CrewHighlight } from "./crew/highlight/index.ts";
import { SubagentCrew } from "./crew/subagents/index.ts";
import { Celebrations } from "./effects/index.ts";
import { InteractionLayer } from "./interaction/index.ts";
import { DayNightLighting, lightingController } from "./lighting/index.ts";
import { CityAgents } from "./movement/index.ts";

/**
 * The 3D city, mounted inside the scene's `<Canvas>`. Later tickets add their component here
 * with a one-line edit (an import and one element). `DayNightLighting` comes after `ThemedCity`
 * on purpose: it owns the lights and the sky, and its background write must run second.
 */
export function CityRoot({
  store = dataStore,
  mode = "live",
  historyTime = null,
  projectOf,
  wordsFrom,
  view,
  surface,
}: {
  store?: DataStore;
  mode?: "live" | "history";
  historyTime?: number | null;
  /** Where the city shows several projects: the project of each of its agents. */
  projectOf?: ((agentId: string) => string | undefined) | undefined;
  /** And the projects its labels' words are read from. */
  wordsFrom?: ProjectsSource | undefined;
  /** Which part of them is shown: the header's filter. */
  view?: string | undefined;
  /** What the page is: a watch is given no recorded text. */
  surface: Surface;
}) {
  const reducedMotion = useReducedMotion();
  const presentation = useHistoryPresentation();
  useEffect(() => {
    lightingController.setTime(mode === "history" ? historyTime : null);
    return () => lightingController.setTime(null);
  }, [mode, historyTime]);
  const historySequence = useData(
    (state) => (mode === "history" ? state.state?.head : undefined),
    store,
  );
  return (
    <>
      <ThemedCity />
      <DayNightLighting />
      {/* Another filter is another city: everyone stands where they are, and nobody walks in. */}
      <CityAgents
        key={mode === "history" ? `history:${historySequence}` : `live:${view ?? ""}`}
        store={store}
        projectOf={projectOf}
        wordsFrom={wordsFrom}
        reducedMotion={reducedMotion}
        surface={surface}
      />
      <SubagentCrew
        key={mode === "history" ? `crew:history:${historySequence}` : "crew:live"}
        store={store}
        projectOf={projectOf}
        reducedMotion={reducedMotion || mode === "history"}
      />
      <CrewHighlight
        store={store}
        projectOf={projectOf}
        reducedMotion={reducedMotion || mode === "history"}
      />
      {mode === "live" && (
        <EnvelopeLayer
          store={store}
          projects={wordsFrom}
          reducedMotion={reducedMotion}
          surface={surface}
        />
      )}
      <Celebrations
        key={`${mode}:${mode === "history" ? presentation.fidelity.epoch : "live"}`}
        store={store}
        mode={mode}
        fidelity={presentation.fidelity}
        rate={mode === "history" ? presentation.rate : 1}
        reducedMotion={reducedMotion}
      />
      <InteractionLayer reducedMotion={reducedMotion} />
    </>
  );
}
