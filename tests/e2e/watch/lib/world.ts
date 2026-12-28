// The invented world of the rehearsal: the Everyday (or Busy) moment fed to a real engine through
// its own ingest routes, with canary text in every place that text can be. Every canary holds the
// mark `zq.x`, which nothing that may be sent can contain: IDs are hex, and the names the owner
// chooses below hold none.

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadMoment, type Moment, type MomentName } from "../../../../fixtures/moments/index.ts";
import { type MomentSource, OWNER_NAME, PROJECTS } from "../../../../fixtures/moments/sources.ts";
import type { Engine } from "./engine.ts";
import { childEnv } from "./proc.ts";

/** A dot: nothing in base64url, so no key and no token holds the mark by chance. */
export const MARK = "zq.x";
/** What the engine takes for the account and the computer. */
export const USER = `${MARK}-username`;
export const HOST = `${MARK}-hostname`;
/** A cost, which is no text: searched as a number. */
export const COST = 4242.4242;

/** The names the owner chose. They may be sent, so they hold no mark. */
export const CHOSEN = {
  projects: ["Reed Harbor", "Amber Weir"],
  session: "Otter",
  simulated: "Heron",
} as const satisfies Names;

/** The names of the approved picture (the fixture's own), for the page to be compared with it. */
export const APPROVED: Names = {
  projects: [PROJECTS[0].name, PROJECTS[1].name],
  session: OWNER_NAME,
  simulated: "Velvetrush",
};

/** The names an owner chose: two projects and the session, and the first simulated rig's. */
export interface Names {
  projects: readonly [string, string];
  session: string;
  simulated: string;
}

/**
 * Where each canary goes into the engine. `kept` says whether the engine holds it afterwards:
 * what it drops at the door was sent to it all the same.
 */
export const CANARIES = {
  userName: USER,
  hostName: HOST,
  // A project ID takes no dot. Ten characters or more are no chance in a key.
  projectId: "zqx-projid",
  projectName: `${MARK}-projname`,
  projectRoot: `${MARK}-rootdir`,
  sessionId: `${MARK}-session`,
  agentId: `${MARK}-agentid`,
  agentType: `${MARK}-agenttype`,
  callId: `${MARK}-callid`,
  promptId: `${MARK}-promptid`,
  command: `${MARK}-command`,
  description: `${MARK}-description`,
  folder: `${MARK}-folder`,
  fileName: `${MARK}-filename`,
  code: `${MARK}-code`,
  toolOutput: `${MARK}-tooloutput`,
  reply: `${MARK}-reply`,
  errorDetail: `${MARK}-errordetail`,
  transcript: `${MARK}-transcript`,
  sessionTitle: `${MARK}-sessiontitle`,
  promptLine: `${MARK}-promptline`,
  rawPrompt: `${MARK}-rawprompt`,
  taskTitle: `${MARK}-tasktitle`,
  taskText: `${MARK}-tasktext`,
  teamName: `${MARK}-teamname`,
  mateName: `${MARK}-matename`,
  messageTo: `${MARK}-messageto`,
  messageSummary: `${MARK}-messagesummary`,
  messageBody: `${MARK}-messagebody`,
  notice: `${MARK}-notice`,
  question: `${MARK}-question`,
  toolName: `${MARK}-toolname`,
  serverName: `${MARK}-servername`,
  url: `${MARK}-url.example.invalid`,
  branch: `${MARK}-branch`,
  commitMessage: `${MARK}-commitmsg`,
  model: `${MARK}-model`,
  email: `${MARK}-email@example.invalid`,
  outcome: `${MARK}-outcome`,
  summary: `${MARK}-summary`,
  note: `${MARK}-note`,
  reason: `${MARK}-reason`,
  activity: `${MARK}-activity`,
  status: `${MARK}-status`,
  kind: `${MARK}-kind`,
  role: `${MARK}-role`,
  displayName: `${MARK}-displayname`,
  sourceId: `${MARK}-sourceid`,
  correlation: `${MARK}-correlation`,
  taskId: `${MARK}-taskid`,
  requestId: `${MARK}-requestid`,
  evidenceId: `${MARK}-evidenceid`,
  inputPreview: `${MARK}-preview`,
  refName: `${MARK}-refname`,
  repoPath: `${MARK}-repopath`,
} as const;

const C = CANARIES;

export interface World {
  moment: Moment;
  /** The two project IDs in the engine, and their roots. */
  projects: { id: string; fixtureId: string; root: string; chosen: string }[];
  env: Record<string, string>;
}

/** A hex ID of 16 characters, for states made without the publisher. */
export const hexId = (n: number): string => n.toString(16).padStart(16, "0");

/** A real repository at `root` with a branch and a commit that hold canaries. */
function repository(root: string, dir: string): void {
  const env = childEnv(dir, {
    GIT_AUTHOR_NAME: C.userName,
    GIT_AUTHOR_EMAIL: C.email,
    GIT_COMMITTER_NAME: C.userName,
    GIT_COMMITTER_EMAIL: C.email,
  });
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { env });
  git("init", "-q", "-b", C.branch);
  writeFileSync(join(root, `${C.fileName}.ts`), `export const x = "${C.code}";\n`);
  git("add", ".");
  git("commit", "-q", "-m", `${C.commitMessage} ${C.description}`);
}

/** Registers the moment's projects under canary IDs, names and folders, each a real repository. */
export async function world(
  engine: Engine,
  dir: string,
  name: MomentName = "everyday",
  names: Names = CHOSEN,
): Promise<World> {
  const moment = loadMoment(name);
  const projects = [];
  for (const [index, project] of moment.projects.entries()) {
    const id = `${C.projectId}-${index}`;
    const root = join(dir, `${C.projectRoot}-${index}`);
    mkdirSync(root);
    repository(root, dir);
    await engine.api("POST", "/v1/projects", {
      id,
      name: `${C.projectName} ${index}`,
      roots: [root],
    });
    projects.push({ id, fixtureId: project.id, root, chosen: names.projects[index] as string });
  }
  return { moment, projects, env: {} };
}

const sessionOf = (id: string, tag: string): string => `${C.sessionId}-${id.slice(-4)}${tag}`;

/**
 * One raw hook of the fixture with canaries in its free text and in its IDs. The words that decide
 * what the engine makes of it (the hook, the tool, a test command's start) stay.
 */
function laced(payload: Record<string, unknown>, root: string, tag: string) {
  const out: Record<string, unknown> = { ...payload, cwd: root };
  out.session_id = sessionOf(String(payload.session_id), tag);
  const text = (value: unknown, mark: string) => `${String(value)} # ${mark}`;
  const file = (value: unknown) =>
    `${root}/${C.folder}/${C.fileName}-${String(value).split("/").at(-1)}`;
  const agent = (id: unknown) => `${C.agentId}-${String(id)}${tag}`;
  if (payload.agent_id !== undefined) out.agent_id = agent(payload.agent_id);
  if (payload.agent_type !== undefined) out.agent_type = C.agentType;
  if (payload.tool_use_id !== undefined) {
    out.tool_use_id = `${C.callId}-${String(payload.tool_use_id)}${tag}`;
  }
  if (payload.prompt_id !== undefined) out.prompt_id = C.promptId;
  if (payload.transcript_path !== undefined) {
    out.transcript_path = `/synthetic/${C.transcript}/one.jsonl`;
  }
  if (payload.scratchpad_dir !== undefined) out.scratchpad_dir = `/synthetic/${C.transcript}`;
  if (payload.last_assistant_message !== undefined) {
    out.last_assistant_message = text(payload.last_assistant_message, C.reply);
  }
  if (payload.error_details !== undefined) {
    out.error_details = text(payload.error_details, C.errorDetail);
  }
  if (payload.hook_event_name === "Notification") out.message = text("Waiting", C.notice);
  const input = payload.tool_input as Record<string, unknown> | undefined;
  if (input !== undefined) {
    const changed: Record<string, unknown> = { ...input };
    if (input.command !== undefined) changed.command = text(input.command, C.command);
    if (input.description !== undefined) {
      changed.description = text(input.description, C.description);
    }
    if (input.file_path !== undefined) changed.file_path = file(input.file_path);
    for (const key of ["old_string", "new_string", "content", "pattern"]) {
      if (input[key] !== undefined) changed[key] = text(input[key], C.code);
    }
    if (input.subagent_type !== undefined) changed.subagent_type = C.agentType;
    out.tool_input = changed;
  }
  const response = payload.tool_response as Record<string, unknown> | undefined;
  if (response !== undefined) {
    out.tool_response = {
      ...response,
      ...(response.agentId === undefined ? {} : { agentId: agent(response.agentId) }),
      ...(response.agentType === undefined ? {} : { agentType: C.agentType }),
      stdout: C.toolOutput,
    };
  }
  // A title travels only as the installed hook sends it: with nothing else in the payload.
  if (payload.hook_event_name === "SessionStart") out.title = C.sessionTitle;
  return out;
}

/**
 * Sends one moment source to the engine through the route a real one takes. `tag` tells the
 * sessions of one play of the moment from those of the next.
 */
export async function send(
  engine: Engine,
  w: World,
  source: MomentSource,
  tag = "",
): Promise<void> {
  const project = w.projects.find((one) => one.fixtureId === source.projectId);
  if (project === undefined) throw new Error(`No project for ${source.projectId}`);
  if (source.kind === "git") {
    const event = source.event;
    await engine.batch([
      {
        ...event,
        projectId: project.id,
        sourceEventId: `${event.sourceEventId}${tag}`,
        occurredAt: new Date().toISOString(),
        payload: {
          ...event.payload,
          repo: project.root,
          subject: `${event.payload.subject} ${C.commitMessage}`,
        },
      },
    ]);
  } else if (source.kind === "bridge") {
    const response = await engine.permission(
      laced(source.payload as unknown as Record<string, unknown>, project.root, tag),
    );
    await response.arrayBuffer();
    // With no window open the bridge sends it back to the terminal, which is a 200.
    if (response.status !== 200) {
      throw new Error(`The bridge refused the permission hook: ${response.status}`);
    }
  } else {
    await engine.hook(source.kind, laced(source.payload, project.root, tag));
  }
}

/**
 * Leaves hooks where the shim leaves them while no engine runs, each with the time it ran: the
 * engine takes them at its next start and dates them then. `startedMs` is the moment's start.
 */
export function spool(
  home: string,
  w: World,
  sources: readonly MomentSource[],
  startedMs: number,
): void {
  const lines = new Map<string, string[]>();
  for (const source of sources) {
    if (source.kind !== "claude-code" && source.kind !== "codex") continue;
    const root = w.projects.find((one) => one.fixtureId === source.projectId)?.root as string;
    const line = {
      sourceEventId: randomUUID(),
      spooledAt: new Date(startedMs + source.atMs).toISOString(),
      payload: laced(source.payload, root, ""),
    };
    lines.set(source.kind, [...(lines.get(source.kind) ?? []), JSON.stringify(line)]);
  }
  mkdirSync(join(home, "spool"), { recursive: true, mode: 0o700 });
  for (const [kind, spooled] of lines) {
    writeFileSync(join(home, "spool", `${kind}.jsonl`), `${spooled.join("\n")}\n`, {
      mode: 0o600,
    });
  }
}

/** The end of every session that one play of the moment started. */
export async function endSessions(engine: Engine, w: World, tag: string): Promise<void> {
  const sessions = new Map<string, { kind: "claude-code" | "codex"; root: string; id: string }>();
  for (const source of w.moment.sources) {
    if (source.kind === "git" || source.kind === "bridge") continue;
    const root = w.projects.find((one) => one.fixtureId === source.projectId)?.root as string;
    const id = sessionOf(source.payload.session_id, tag);
    sessions.set(id, { kind: source.kind, root, id });
  }
  for (const { kind, root, id } of sessions.values()) {
    await engine.hook(kind, {
      hook_event_name: "SessionEnd",
      session_id: id,
      cwd: root,
      reason: "other",
    });
  }
}

/** The hooks that reach the places the fixture's do not: titles, teams, messages, tool names. */
export async function extraHooks(engine: Engine, w: World): Promise<void> {
  const root = w.projects[1]?.root as string;
  const session = `${C.sessionId}-extra`;
  const base = { session_id: session, cwd: root };
  const claude = (more: Record<string, unknown>) =>
    engine.hook("claude-code", { ...base, permission_mode: "default", ...more });

  await engine.hook("claude-code", {
    ...base,
    hook_event_name: "SessionStart",
    source: "startup",
    title: C.sessionTitle,
  });
  await engine.hook("claude-code", {
    ...base,
    hook_event_name: "UserPromptSubmit",
    promptLine: C.promptLine,
  });
  await claude({ hook_event_name: "UserPromptSubmit", prompt: C.rawPrompt, prompt_id: "p1" });
  await claude({
    hook_event_name: "PreToolUse",
    tool_use_id: `${C.callId}-mcp`,
    tool_name: `mcp__${C.serverName}__${C.toolName}`,
    tool_input: { query: C.url },
  });
  await claude({
    hook_event_name: "PreToolUse",
    tool_use_id: `${C.callId}-fetch`,
    tool_name: "WebFetch",
    tool_input: { url: `https://${C.url}/`, prompt: C.rawPrompt },
  });
  await claude({
    hook_event_name: "PostToolUseFailure",
    tool_use_id: `${C.callId}-fetch`,
    tool_name: "WebFetch",
    error: C.errorDetail,
  });
  await claude({
    hook_event_name: "PostToolUse",
    tool_use_id: `${C.callId}-spawn`,
    tool_name: "Agent",
    tool_input: { description: C.description, prompt: C.rawPrompt },
    tool_response: {
      status: "teammate_spawned",
      team_name: C.teamName,
      is_splitpane: false,
      agent_id: `a${C.mateName}-0123456789abcdef`,
      name: C.mateName,
    },
  });
  await claude({
    hook_event_name: "TaskCreated",
    task_id: `${C.taskId}-1`,
    task_subject: C.taskTitle,
    task_description: C.taskText,
    teammate_name: C.mateName,
    team_name: C.teamName,
  });
  await claude({
    hook_event_name: "PostToolUse",
    tool_use_id: `${C.callId}-message`,
    tool_name: "SendMessage",
    tool_input: { to: C.messageTo, summary: C.messageSummary, message: C.messageBody },
    tool_response: { success: true, message: C.messageBody },
  });
  await claude({
    hook_event_name: "Elicitation",
    mcp_server_name: C.serverName,
    message: C.question,
    prompt_id: C.promptId,
  });
  await engine.hook("codex", {
    session_id: `${C.sessionId}-codexextra`,
    cwd: root,
    hook_event_name: "SessionStart",
    source: "startup",
  });
  await engine.hook("codex", {
    session_id: `${C.sessionId}-codexextra`,
    cwd: root,
    hook_event_name: "PreToolUse",
    turn_id: C.correlation,
    tool_use_id: `${C.callId}-patch`,
    tool_name: "apply_patch",
    tool_input: { command: `*** Add File: ${C.fileName}.ts\n+// ${C.code}` },
  });
}

/**
 * One event of every kind a producer may send, with a canary in every text and ID field. They go
 * in by the batch route, as a producer's do.
 */
export async function extraEvents(engine: Engine, w: World): Promise<void> {
  const project = w.projects[0] as World["projects"][number];
  const agent = `${C.agentId}-batch`;
  const other = `${C.agentId}-batch2`;
  const session = `${C.sessionId}-batch`;
  const at = new Date().toISOString();
  let n = 0;
  const event = (type: string, payload: unknown, more: Record<string, unknown> = {}) => ({
    schemaVersion: 1,
    projectId: project.id,
    sourceId: C.sourceId,
    sourceEventId: `${C.sourceId}-event-${n++}`,
    occurredAt: at,
    agentId: agent,
    sessionId: session,
    correlationId: C.correlation,
    type,
    payload,
    provenance: "live",
    ...more,
  });
  const task = `${C.taskId}-2`;
  const call = `${C.callId}-batch`;
  const request = `${C.requestId}-batch`;
  const events = [
    event("agent.registered", {
      sourceAgentId: agent,
      displayName: C.displayName,
      role: C.role,
      kind: "session",
    }),
    event(
      "agent.registered",
      { sourceAgentId: other, displayName: C.displayName, role: C.role, kind: C.kind },
      { agentId: other },
    ),
    event("session.started", {
      workingDirectory: `${project.root}/${C.folder}`,
      title: C.sessionTitle,
    }),
    event("session.prompt_submitted", { promptLine: C.promptLine }),
    event("team.started", { teamId: `${C.teamName}-id`, leadAgentId: agent, name: C.teamName }),
    event("team.message", { to: C.messageTo, kind: "message", summary: C.messageSummary }),
    event("task.created", { title: C.taskTitle }, { taskId: task }),
    event("task.assigned", { agentIds: [agent] }, { taskId: task }),
    event("task.handoff", { fromAgentId: agent, toAgentId: other, note: C.note }, { taskId: task }),
    event("task.status_changed", { status: C.status, reason: C.reason }, { taskId: task }),
    event("activity.started", { activity: C.activity }),
    event("tool_call.started", {
      toolCallId: call,
      toolName: C.toolName,
      filePaths: [`${project.root}/${C.folder}/${C.fileName}.ts`],
      summary: C.summary,
    }),
    event("tool_call.finished", { toolCallId: call, phase: "succeeded", summary: C.summary }),
    event("test.result", { passed: 1, failed: 0, skipped: 0, summary: C.summary }),
    event("git.commit", {
      repo: `${project.root}/${C.repoPath}`,
      sha: "bb22000000000000000000000000000000000001",
      parents: [],
      subject: C.commitMessage,
    }),
    event("git.ref_moved", {
      repo: `${project.root}/${C.repoPath}`,
      ref: `refs/heads/${C.refName}`,
      to: "bb22000000000000000000000000000000000001",
    }),
    event("request.opened", {
      requestId: request,
      kind: "input",
      toolName: C.toolName,
      inputPreview: C.inputPreview,
      reason: C.reason,
    }),
    event("session.turn_failed", { reason: C.reason }),
    event("agent.finished", { outcome: C.outcome, summary: C.summary }, { agentId: other }),
    event("session.ended", { outcome: C.outcome }, { evidenceIds: [C.evidenceId] }),
  ];
  const results = await engine.batch(events);
  const refused = results.filter((result) => result.status !== "accepted");
  if (refused.length > 0) throw new Error(`Refused: ${JSON.stringify(refused)}`);
}

/** Tokens and a cost, as Claude Code's own telemetry sends them: a model name and an address. */
export async function telemetry(engine: Engine): Promise<void> {
  const attribute = (key: string, value: string) => ({ key, value: { stringValue: value } });
  await engine.api("POST", "/v1/otlp/v1/metrics", {
    resourceMetrics: [
      {
        resource: { attributes: [attribute("host.name", C.hostName)] },
        scopeMetrics: [
          {
            metrics: [
              {
                name: "claude_code.cost.usage",
                sum: {
                  dataPoints: [
                    {
                      asDouble: COST,
                      timeUnixNano: `${Date.now()}000000`,
                      attributes: [
                        attribute("session.id", `${C.sessionId}-extra`),
                        attribute("model", C.model),
                        attribute("user.email", C.email),
                      ],
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    ],
  });
}

/** Every byte of every file in the engine's home, to see what it holds. */
export function engineHolds(home: string): string {
  const parts: string[] = [];
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) parts.push(readFileSync(path).toString("latin1"));
    }
  };
  walk(home);
  return parts.join("\n");
}
