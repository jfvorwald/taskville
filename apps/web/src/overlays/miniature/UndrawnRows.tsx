import { useEffect, useMemo, useReducer } from "react";
import { buildLabelEntries } from "../../city/agents/labelEntries.ts";
import { useAttributedView } from "../../city/crew/strict-attribution/index.ts";
import { crewLabelEntries, labelRows, movementLabels } from "../../city/movement/labels.ts";
import { buildModels, listEntries } from "../../city/movement/models.ts";
import { loadActivityAreas } from "../../city/movement/settings.ts";
import { useData } from "../../data/react.ts";
import type { DataStore } from "../../data/store.ts";
import { createAgentWords, type ProjectsSource, storeProjects } from "../../wiring/agentWords.ts";
import { getSettingsStore } from "../settings/store.ts";

// M11.18: where the city cannot be drawn there is no city to say who is in it. These are the same
// rows from the same model and the same words, with nobody walking anywhere.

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
}: {
  store: DataStore;
  projects?: ProjectsSource | undefined;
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
  const describer = useMemo(
    () => createAgentWords({ read: projects ?? storeProjects(store), now: store.now, repaint }),
    [projects, store],
  );
  useEffect(() => () => describer.dispose(), [describer]);
  useEffect(() => projects?.subscribe?.(repaint), [projects]);
  // Privacy must not leave a name on screen.
  useEffect(() => getSettingsStore().subscribe(repaint), []);
  const table = useMemo(areas, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `painted` says the words are due.
  useEffect(() => {
    if (state === null || state.activity === undefined) {
      movementLabels.set([]);
      return;
    }
    const { activity, tasks, sessions, toolCalls, teams } = state;
    const { views, crew, closed } = buildModels(
      { agents, activity, attention, tasks, sessions, toolCalls, teams },
      table,
      nowhere,
    );
    movementLabels.set(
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
  }, [state, agents, attention, table, describer, painted]);
  useEffect(() => () => movementLabels.set([]), []);
  return null;
}
