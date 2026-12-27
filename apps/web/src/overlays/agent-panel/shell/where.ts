import type { Surface } from "../../../data/capabilities.ts";
import { describeAgent } from "../../../data/describe.ts";
import type { ProjectState } from "../../../data/domain.ts";
import { identityIn, plainAgents, RUNTIMES } from "../../../data/naming.ts";
import { shownName } from "../../../data/privacy.ts";

/** Where somebody works, a line each. What is not recorded has no line. */
export interface Where {
  /** Project, runtime and start time. */
  readonly line?: string;
  readonly folder?: string;
  readonly title?: string;
  readonly parent?: string;
}

/**
 * The whole folder, masked. Its own spaces stay, for two folders can differ in those alone, but
 * only when nothing else is different in what the mask lets through: then nothing was hidden.
 */
function shownFolder(folder: string | undefined): string | undefined {
  const shown = shownName(folder, Number.POSITIVE_INFINITY);
  return folder?.replace(/ +/gu, " ").replace(/^ | $/gu, "") === shown ? folder : shown;
}

/**
 * In the presenter's words and under its masks (design "Short discriminator"). All of it is
 * recorded text or says whose work this is: ask it only for a viewer who may read that.
 */
export function whereOf(
  state: ProjectState,
  agentId: string,
  known: {
    now: number;
    surface: Surface;
    projectName: string | undefined;
    /** A teammate's recorded lead, by the family rule. */
    leadAgentId: string | undefined;
  },
): Where {
  const scoped = plainAgents(state).find((one) => one.agentId === agentId);
  if (scoped === undefined) return {};
  const { agent } = scoped;
  // The session of their latest activity, else the last one they opened themselves, else the one
  // their newest tool call ran in: a helper works in its parent's session, and only that says so.
  const newest = <T extends { readonly startSeq: number }>(some: readonly T[]) =>
    [...some].sort((a, b) => a.startSeq - b.startSeq).at(-1);
  const sessions = state.sessions ?? {};
  const ran = newest(scoped.tools.filter((call) => call.sessionId !== undefined))?.sessionId;
  const session =
    scoped.session ??
    newest(Object.values(sessions).filter((one) => one.agentId === agentId)) ??
    (ran !== undefined && Object.hasOwn(sessions, ran) ? sessions[ran] : undefined);
  const parentId = agent.kind === "teammate" ? known.leadAgentId : agent.parentAgentId;
  const identities = new Map(
    [agentId, parentId].flatMap((id) => {
      const identity = id === undefined ? undefined : identityIn(state, id);
      return identity === undefined
        ? []
        : [[JSON.stringify([state.projectId, id]), identity] as const];
    }),
  );
  const said = describeAgent(
    { ...scoped, ...(session === undefined ? {} : { session }) },
    {
      now: known.now,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      privacy: false,
      surface: known.surface,
      identities,
      ...(known.projectName === undefined ? {} : { projectName: known.projectName }),
      ...(known.leadAgentId === undefined ? {} : { leadAgentId: known.leadAgentId }),
    },
  );
  // A helper, or whoever shares a session, did not start it: it says whose time this is.
  const started =
    said.started === undefined
      ? undefined
      : `${session?.agentId === agentId ? "Started" : "Session started"} ${said.started}`;
  const folder = said.folder === undefined ? undefined : shownFolder(session?.workingDirectory);
  const line = [said.project, RUNTIMES.get(agent.sourceId), started]
    .filter((part) => part !== undefined)
    .join(" · ");
  return {
    ...(line === "" ? {} : { line }),
    // Whole, where a card cuts a long one: two worktrees can differ in their last part alone.
    ...(folder === undefined ? {} : { folder }),
    ...(said.title === undefined ? {} : { title: said.title }),
    // Without a recorded lead a teammate is only "Teammate", which the panel says already.
    ...(said.parent === undefined || parentId === undefined ? {} : { parent: said.parent }),
  };
}
