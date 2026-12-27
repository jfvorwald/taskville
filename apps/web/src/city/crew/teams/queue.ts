import type { ProjectState } from "../../../data/domain.ts";

export type QueueState =
  | "pending"
  | "claimed"
  | "completed"
  | "awaiting_input"
  | "reviewing"
  | "failed"
  | "cancelled"
  | "blocked"
  | "unknown";
/** The IDs of the tasks that carry the team's name: the source writes it into both. */
export function tasksByName(state: Pick<ProjectState, "tasks">, teamId: string): string[] {
  const marker = teamId.indexOf(":team:");
  if (marker < 0) return [];
  const prefix = `${teamId.slice(0, marker)}:task:${teamId.slice(marker + 6)}:`;
  return Object.values(state.tasks).flatMap(({ id }) => (id.startsWith(prefix) ? [id] : []));
}

/** By the tasks of a state put together from several projects', which a copy of it keeps. */
const matched = new WeakMap<object, (teamId: string) => readonly string[]>();

/**
 * For a state of several projects, whose IDs are its own: how to tell which tasks carry a team's
 * name. Each project's names are its own, and another's team may go by the same.
 */
export function matchByName(
  tasks: ProjectState["tasks"],
  by: (teamId: string) => readonly string[],
): void {
  matched.set(tasks, by);
}

export function dispatchQueue(state: Pick<ProjectState, "teams" | "tasks">, teamId: string) {
  const team = Object.hasOwn(state.teams, teamId) ? state.teams[teamId] : undefined;
  if (team === undefined) return [];
  const members = new Set([...team.memberAgentIds, team.leadAgentId]);
  const by = matched.get(state.tasks);
  const named = new Set(by ? by(teamId) : tasksByName(state, teamId));
  return Object.values(state.tasks)
    .filter((task) => named.has(task.id) || task.assignedAgentIds.some((id) => members.has(id)))
    .sort((a, b) => {
      const at = a.createdAt ?? "";
      const bt = b.createdAt ?? "";
      return at < bt ? -1 : at > bt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .map((task) => ({
      taskId: task.id,
      ...(task.title === undefined ? {} : { title: task.title }),
      state: (task.status === "completed"
        ? "completed"
        : task.status === "assigned" || task.status === "running"
          ? "claimed"
          : task.status === "queued"
            ? "pending"
            : task.status === "failed" ||
                task.status === "cancelled" ||
                task.status === "blocked" ||
                task.status === "awaiting_input" ||
                task.status === "reviewing"
              ? task.status
              : "unknown") as QueueState,
      claimedBy: task.assignedAgentIds,
      ...(task.completedByAgentId === undefined
        ? {}
        : { completedByAgentId: task.completedByAgentId }),
    }));
}
export function teamProgress(state: Pick<ProjectState, "teams" | "tasks">, teamId: string) {
  const queue = dispatchQueue(state, teamId);
  return { completed: queue.filter((t) => t.state === "completed").length, total: queue.length };
}

/** What a team is called: its recorded name is free text, so privacy leaves what kind it is. */
export const teamTitle = (name: string | undefined, privacy: boolean): string =>
  privacy || name === undefined ? "Team tasks" : name;

/** And a task, whose title (or the ID shown for want of one) is its source's own words. */
export const taskTitle = (task: { taskId: string; title?: string }, privacy: boolean): string =>
  privacy ? "Task" : (task.title ?? task.taskId);
