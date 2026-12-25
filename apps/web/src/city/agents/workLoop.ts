import type { ActivityView, AgentView } from "./types.ts";

// What a body does at the workstation (ARCHITECTURE 2.2): hammering at the Workshop, a beaker at
// the Test Lab, reading in the Archives. The robot's rig turns the area into a pose.

export type WorkArea = "workshop" | "testLab" | "archives";

/** Seconds per loop. */
export const LOOP_SECONDS = 1.2;

export function areaFor(activity: ActivityView): WorkArea | undefined {
  switch (activity) {
    case "implementing":
      return "workshop";
    case "testing":
      return "testLab";
    case "researching":
    case "documenting":
      return "archives";
    default:
      return undefined;
  }
}

/**
 * The loop a body acts out: none unless the agent is at work. A helper never acts out a guess,
 * because nothing beside it says that it is one. The crew layer keeps the same rule.
 */
export const workAreaOf = (
  view: Pick<AgentView, "activity" | "atWork" | "activityHeuristic"> &
    Partial<Pick<AgentView, "kind">>,
): WorkArea | undefined =>
  view.atWork === false || (view.kind === "subagent" && view.activityHeuristic === true)
    ? undefined
    : areaFor(view.activity);
