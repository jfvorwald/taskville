import { useEffect, useLayoutEffect, useMemo, useReducer, useRef } from "react";
import { buildLabelEntries } from "../../city/agents/labelEntries.ts";
import { useAttributedView } from "../../city/crew/strict-attribution/index.ts";
import {
  crewLabelEntries,
  type LabelStore,
  labelRows,
  movementLabels,
} from "../../city/movement/labels.ts";
import { buildModels, listEntries } from "../../city/movement/models.ts";
import { loadActivityAreas } from "../../city/movement/settings.ts";
import type { Surface } from "../../data/capabilities.ts";
import { useData } from "../../data/react.ts";
import type { DataStore } from "../../data/store.ts";
import { createAgentWords, type ProjectsSource, storeProjects } from "../../wiring/agentWords.ts";
import { getSettingsStore } from "../settings/store.ts";

// M11.18: where the city cannot be drawn there is no city to say who is in it. These are the same
// rows from the same model and the same words, with nobody walking anywhere. The list also takes
// them where a filter leaves someone out of the city (M11.19).

const nowhere = () => ({ x: 0, y: 0, z: 0, heading: 0 });

function areas() {
  try {
    return loadActivityAreas(window.localStorage);
  } catch {
    return loadActivityAreas(null);
  }
}

export function UndrawnRows({
  store,
  projects,
  labels = movementLabels,
  surface,
}: {
  store: DataStore;
  projects?: ProjectsSource | undefined;
  /** What the page is: a watch is given no recorded text. */
  surface: Surface;
  /** Where the rows are published; the page's own unless someone else keeps them. */
  labels?: LabelStore | undefined;
}) {
  const state = useData((s) => s.state, store);
  const agents = useData((s) => s.agents, store);
  const recorded = useData((s) => s.attention, store);
  const slice = useMemo(
    () => ({ agents: state?.agents ?? {}, teams: state?.teams ?? {}, attention: recorded }),
    [state, recorded],
  );
  const { attention } = useAttributedView(slice);
  const [painted, repaint] = useReducer((n: number) => n + 1, 0);
  const describer = useMemo(() => {
    const read = projects ?? storeProjects(store);
    return createAgentWords({ read, now: store.now, repaint, surface });
  }, [projects, store, surface]);
  useEffect(() => () => describer.dispose(), [describer]);
  useEffect(() => projects?.subscribe?.(repaint), [projects]);
  const table = useMemo(areas, []);

  /** Writes the rows as they stand, in the words of this moment. */
  const publish = useRef(() => {});
  publish.current = () => {
    if (state === null || state.activity === undefined) {
      labels.set([]);
      return;
    }
    const { activity, tasks, sessions, toolCalls, teams } = state;
    const { views, crew, closed } = buildModels(
      { agents, activity, attention, tasks, sessions, toolCalls, teams },
      table,
      nowhere,
    );
    labels.set(
      labelRows(
        listEntries(
          buildLabelEntries(views),
          crewLabelEntries(crew),
          buildLabelEntries([...closed.views, ...closed.crew]),
        ),
        () => undefined,
        new Set(attention.filter((one) => one.level === "needs_you").map((one) => one.agentId)),
        new Set([...crew, ...closed.crew].map((view) => view.id)),
        new Set(),
        describer.words(),
      ),
    );
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: `painted` says the words are due.
  useEffect(() => publish.current(), [state, agents, attention, table, describer, painted, labels]);
  // Privacy must not leave a name on screen: rewritten at once, not a render later.
  useLayoutEffect(() => getSettingsStore().subscribe(() => publish.current()), []);
  useEffect(() => () => labels.set([]), [labels]);
  return null;
}
