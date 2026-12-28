import {
  WATCH_MAX_AGENTS,
  type WatchActivity,
  type WatchAgent,
} from "../../../../packages/protocol/src/index.ts";
import type { CityStore } from "../data/city.ts";
import { type Placed, projectState } from "./city.ts";
import { forgetUntold } from "./forget.ts";
import { MAX_RIGS, type RigView } from "./view.ts";

// M12.06: the views of one page put into the city, one after another. What the page remembers
// between them is here: a key for each rig, since when each word has been said, and which request
// is which.

/** How many who are not told of are remembered: as many as every rig could tell of at once. */
const LEFT_OUT_MAX = MAX_RIGS * WATCH_MAX_AGENTS;

/** One rig as the header lists it. */
export interface RigLine {
  /** Stands for the rig in every ID, and for as long as the page lives. */
  readonly key: string;
  readonly place: number;
  readonly name: string | undefined;
  readonly state: RigView["state"];
  readonly lastHeard?: string | undefined;
  readonly more: boolean;
}

/** What is remembered of an agent, and the project it was last told of in. */
interface Remembered {
  readonly project: string;
}

interface Said extends Remembered {
  readonly word: WatchActivity;
  readonly since: string;
  readonly start: string | undefined;
}

interface Asked extends Remembered {
  readonly since: string | undefined;
  readonly id: string;
}

export function createFeed(now: () => number) {
  const keys = new Map<string, string>();
  /** By the agent's scoped ID, whoever was told of last at the end. */
  const words = new Map<string, Said>();
  const asking = new Map<string, Asked>();
  /** What was last put of each project, so that the same view changes nothing. */
  const put = new Map<string, string>();
  /** The rigs that were online in the last view. */
  let followed = new Set<string>();
  let requests = 0;
  let head = 0;

  function keyOf(rig: RigView, taken: Set<string>): string {
    let identity = rig.name ?? `#${rig.place}`;
    // A relay that names two rigs alike still gets two.
    while (taken.has(identity)) identity += `#${rig.place}`;
    taken.add(identity);
    let key = keys.get(identity);
    if (key === undefined) {
      key = `r${keys.size + 1}`;
      keys.set(identity, key);
    }
    return key;
  }

  /**
   * One ID while one request goes on; another where the rig said it was gone, or asks later. An
   * earlier time only puts the first one right. A rig that is silent says neither.
   */
  function requestOf(
    id: string,
    project: string,
    { activity, needsSince }: WatchAgent,
  ): string | undefined {
    if (activity !== "needs_you") {
      asking.delete(id);
      return undefined;
    }
    const held = asking.get(id);
    const later = held?.since !== undefined && needsSince !== undefined && needsSince > held.since;
    const next = held !== undefined && !later ? held.id : `ask ${id} ${++requests}`;
    asking.set(id, { project, since: needsSince ?? held?.since, id: next });
    return next;
  }

  /** Since when the word has been said without a break, so far as the page has heard. */
  function sinceOf(id: string, project: string, { activity: word, start }: WatchAgent): string {
    const held = words.get(id);
    const since = held?.word === word ? held.since : new Date(now()).toISOString();
    words.delete(id);
    words.set(id, { project, word, since, start });
    return since;
  }

  /**
   * Forgets who a rig no longer tells of. A silent rig tells of nobody, and is kept; so is one
   * left out of a list that was cut, until a whole list is without them. Of too many the longest
   * gone are forgotten.
   */
  function forget(told: ReadonlySet<string>, mayBeThere: (id: string, project: string) => boolean) {
    const out = [...words].filter(([id]) => !told.has(id));
    const kept = out.filter(([id, { project }]) => mayBeThere(id, project)).slice(-LEFT_OUT_MAX);
    const stay = new Set(kept.map(([id]) => id));
    for (const [id] of out) {
      if (stay.has(id)) continue;
      words.delete(id);
      asking.delete(id);
    }
  }

  return {
    show(store: CityStore, rigs: readonly RigView[]): readonly RigLine[] {
      const city = store.getState();
      const taken = new Set<string>();
      const online = new Set<string>();
      /** Rigs that are listed and say nothing: what is held of them stays. */
      const silent = new Set<string>();
      const shown = new Set<string>();
      const told = new Set<string>();
      /** Who has another start than before: it may have been what tells them from a namesake. */
      const restarted = new Set<string>();
      /** Projects whose agents, and rigs whose projects, a bound cut. */
      const cut = new Set<string>();
      const lines = rigs.map((rig): RigLine => {
        const key = keyOf(rig, taken);
        if (rig.state === "online") online.add(key);
        else silent.add(key);
        if (rig.projectsCut === true) cut.add(key);
        for (const project of rig.projects) {
          const projectId = `${key}:${project.id}`;
          shown.add(projectId);
          if (project.more === true) cut.add(projectId);
          const agents = project.agents.map((agent): Placed => {
            const id = `${key}:${agent.id}`;
            told.add(id);
            const before = words.get(id);
            if (before !== undefined && before.start !== agent.start) restarted.add(id);
            const parent = agent.parent === undefined ? undefined : `${key}:${agent.parent}`;
            const since = sinceOf(id, projectId, agent);
            return { agent, id, parent, since, request: requestOf(id, projectId, agent) };
          });
          const name = rig.name ?? `Rig ${rig.place}`;
          const sessionName = rig.sessionName ?? "Session";
          const signature = JSON.stringify([name, sessionName, project.name, agents]);
          // New on a rig that was being followed: what it asks is news.
          const born = !city.projects.has(projectId) && followed.has(key);
          city.addProject(projectId, project.name, false, born);
          if (put.get(projectId) !== signature) {
            put.set(projectId, signature);
            head += 1;
            city.loadProject(projectId, {
              state: projectState(projectId, sessionName, name, agents, head),
              observedAt: null,
              recent: { status: "unavailable", events: [] },
            });
          }
          city.setProjectConnection(projectId, "live");
        }
        const { place, name, state, lastHeard, more } = rig;
        return { key, place, name, state, lastHeard, more };
      });
      for (const projectId of [...store.getState().projects.keys()]) {
        if (shown.has(projectId)) continue;
        put.delete(projectId);
        city.removeProject(projectId);
      }
      const rigOf = (id: string) => id.slice(0, id.indexOf(":"));
      const mayBeThere = (id: string, project: string) =>
        silent.has(rigOf(id)) || cut.has(shown.has(project) ? project : rigOf(id));
      forget(told, mayBeThere);
      forgetUntold({
        agent: (project, id) => words.get(id)?.project === project && !restarted.has(id),
        project: (id) => shown.has(id) || silent.has(rigOf(id)) || cut.has(rigOf(id)),
      });
      followed = online;
      return lines;
    },
    /** Takes everybody out: nobody may look any more. Which request is which is kept. */
    clear(store: CityStore): void {
      for (const projectId of [...store.getState().projects.keys()]) {
        store.getState().removeProject(projectId);
      }
      put.clear();
      followed = new Set();
    },
  };
}
