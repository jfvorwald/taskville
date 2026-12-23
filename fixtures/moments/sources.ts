import { shortHash } from "../../apps/engine/src/sources/git/watcher.ts";
import type { InputEventWire } from "../../packages/protocol/src/index.ts";

export const STARTS_AT = "2026-01-15T12:00:00.000Z";
export const OWNER_NAME = "Brindlefin";
export const PROJECTS = [
  { id: "kite-fen", name: "Kite Fen", root: "/synthetic/kite-fen" },
  { id: "lantern-shoal", name: "Lantern Shoal", root: "/synthetic/lantern-shoal" },
] as const;

export type MomentName = "quiet" | "everyday" | "busy";
export const WATCH_PROJECT = {
  id: "glimmer-inlet",
  name: "Glimmer Inlet",
  root: "/synthetic/glimmer-inlet",
} as const;
type Project = (typeof PROJECTS)[number] | typeof WATCH_PROJECT;
type HookKind = "claude-code" | "codex";

interface HookPayload extends Record<string, unknown> {
  hook_event_name: string;
  session_id: string;
  cwd: string;
}

export interface PermissionPayload extends HookPayload {
  hook_event_name: "PermissionRequest";
  prompt_id: string;
  tool_name: "Bash";
  tool_input: { command: string; description: string };
}

type TimedHook = {
  atMs: number;
  projectId: Project["id"];
  kind: HookKind;
  payload: HookPayload;
};

type TimedPermission = {
  atMs: number;
  projectId: Project["id"];
  kind: "bridge";
  payload: PermissionPayload;
};

type TimedGit = {
  atMs: number;
  projectId: Project["id"];
  kind: "git";
  event: Extract<InputEventWire, { type: "git.commit" }>;
};

export type MomentSource = (TimedHook & { sourceEventId: string }) | TimedPermission | TimedGit;

export function timestamp(atMs: number): string {
  return new Date(Date.parse(STARTS_AT) + atMs).toISOString();
}

export function fixtureUuid(series: number, index: number): string {
  return `f110000${series}-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
}

function session(index: number, project: Project, kind: HookKind = "claude-code") {
  const session_id = fixtureUuid(0, index);
  const hook = (
    second: number,
    hook_event_name: string,
    fields: Record<string, unknown> = {},
  ): TimedHook => ({
    atMs: second * 1000,
    projectId: project.id,
    kind,
    payload: { ...fields, hook_event_name, session_id, cwd: project.root },
  });
  return { hook, session_id };
}

function tool(tool_use_id: string, tool_name: string, tool_input: Record<string, unknown>) {
  return { tool_use_id, tool_name, tool_input };
}

function everyday(): (TimedHook | TimedPermission | TimedGit)[] {
  const [kite, lantern] = PROJECTS;
  const { hook: walk, session_id } = session(1, kite);
  const { hook: edit } = session(2, kite);
  const { hook: write } = session(3, kite);
  const { hook: codex } = session(4, lantern, "codex");
  const { hook: notify } = session(5, lantern);
  const start = { source: "startup" };
  const helper = { agent_id: "ridge-scout", agent_type: "index-scout" };
  const spawn = tool("spawn-scout", "Agent", {
    description: "Index the ridge notes",
    subagent_type: helper.agent_type,
    run_in_background: true,
  });
  const index = tool("read-canopy-index", "Read", {
    file_path: `${kite.root}/notes/canopy-index.md`,
  });
  const canopyInput = {
    command: "pnpm test -- canopy",
    description: "Check the canopy samples",
  };
  const canopy = tool("check-canopy", "Bash", canopyInput);
  const held: TimedPermission = {
    atMs: 24_000,
    projectId: kite.id,
    kind: "bridge",
    payload: {
      hook_event_name: "PermissionRequest",
      session_id,
      cwd: kite.root,
      transcript_path: `/synthetic/transcripts/${session_id}.jsonl`,
      scratchpad_dir: `/synthetic/scratchpads/${session_id}`,
      permission_mode: "default",
      effort: "medium",
      prompt_id: "canopy-check-permission",
      tool_name: "Bash",
      tool_input: canopyInput,
      permission_suggestions: [],
    },
  };
  const folder = `${kite.root}/src/illustrations/seasonal-kites/woodland-transect/rendering/panels/windward`;
  const layer = tool("edit-canopy", "Edit", {
    file_path: `${folder}/canopy-layer.ts`,
    old_string: "const canopy = 'ochre'",
    new_string: "const canopy = 'sage'",
  });
  const palette = tool("write-palette", "Write", {
    file_path: `${folder}/windward-palette.ts`,
    content: "export const colors = ['sage', 'ochre']\n",
  });
  const tide = {
    ...tool("check-tidepool", "Bash", { command: "pnpm test -- tidepool" }),
    turn_id: fixtureUuid(0, 40),
  };
  const sha = "aa11000000000000000000000000000000000001";
  return [
    codex(-540, "SessionStart", start),
    walk(-480, "SessionStart", start),
    edit(-420, "SessionStart", start),
    notify(-360, "SessionStart", start),
    write(-300, "SessionStart", start),
    walk(-36, "PreToolUse", spawn),
    walk(-35, "SubagentStart", helper),
    walk(-34, "PostToolUse", {
      ...spawn,
      tool_response: { agentId: helper.agent_id, agentType: helper.agent_type },
    }),
    edit(
      -32,
      "PreToolUse",
      tool("prepare-layer", "Edit", {
        file_path: `${folder}/unlit-layer.ts`,
        old_string: "const lit = true",
        new_string: "const lit = false",
      }),
    ),
    edit(-31, "PostToolUse", { tool_use_id: "prepare-layer", tool_name: "Edit" }),
    write(
      -30,
      "PreToolUse",
      tool("prepare-palette", "Write", {
        file_path: `${folder}/warm-palette.ts`,
        content: "export const colors = ['amber']\n",
      }),
    ),
    write(-29, "PostToolUse", { tool_use_id: "prepare-palette", tool_name: "Write" }),
    walk(-5, "PreToolUse", {
      ...helper,
      ...tool("read-ridge", "Read", { file_path: `${kite.root}/notes/ridge-notes.md` }),
    }),
    walk(1, "PreToolUse", index),
    codex(12, "PreToolUse", tide),
    walk(20, "PostToolUse", index),
    walk(21, "PreToolUse", canopy),
    held,
    notify(26, "Notification", { notification_type: "permission_prompt" }),
    edit(27, "PreToolUse", layer),
    write(28, "PreToolUse", palette),
    {
      atMs: 29_000,
      projectId: kite.id,
      kind: "git",
      event: {
        schemaVersion: 1,
        projectId: kite.id,
        sourceId: `git:${shortHash(kite.root)}`,
        sourceEventId: `commit:${sha}`,
        occurredAt: timestamp(29_000),
        type: "git.commit",
        payload: {
          repo: kite.root,
          sha,
          parents: ["aa11000000000000000000000000000000000000"],
          subject: "Add windward color samples",
        },
        provenance: "live",
      },
    },
    write(35, "PostToolUse", palette),
    walk(40, "PostToolUse", { ...helper, tool_use_id: "read-ridge", tool_name: "Read" }),
    walk(42, "SubagentStop", { ...helper, last_assistant_message: "Indexed the ridge notes." }),
    codex(44, "PostToolUse", tide),
    edit(50, "StopFailure", { error: "overloaded", error_details: "The turn ended early." }),
    write(56, "Stop"),
  ];
}

function busy(): TimedHook[] {
  const [kite, lantern] = PROJECTS;
  const { hook: lamps } = session(6, kite);
  const { hook: spools } = session(7, kite, "codex");
  const { hook: ropes } = session(8, lantern);
  const { hook: tides } = session(9, lantern);
  const { hook: glass } = session(10, lantern, "codex");
  return [
    lamps(-289, "SessionStart", { source: "startup" }),
    spools(-271, "SessionStart", { source: "startup" }),
    ropes(-253, "SessionStart", { source: "startup" }),
    tides(-225, "SessionStart", { source: "startup" }),
    glass(-191, "SessionStart", { source: "startup" }),
    tides(-170, "Stop"),
    glass(-17, "PreToolUse", tool("spawn-glass-scout", "collaborationspawn_agent", {})),
    glass(-16, "SubagentStart", { agent_id: "glass-scout", agent_type: "review-scout" }),
    glass(-13, "PostToolUse", tool("spawn-glass-scout", "collaborationspawn_agent", {})),
    lamps(
      -11,
      "PreToolUse",
      tool("read-lamps", "Read", { file_path: `${kite.root}/notes/lamp-grid.md` }),
    ),
    spools(-8, "PreToolUse", tool("list-spools", "Bash", { command: "ls src/spools" })),
    ropes(2, "PreToolUse", tool("search-rope", "Grep", { pattern: "braid" })),
    ropes(17, "PostToolUse", { tool_use_id: "search-rope", tool_name: "Grep" }),
    tides(22, "Notification", { notification_type: "permission_prompt" }),
    lamps(32, "PostToolUse", { tool_use_id: "read-lamps", tool_name: "Read" }),
    glass(46, "SubagentStop", { agent_id: "glass-scout", agent_type: "review-scout" }),
    spools(53, "PostToolUse", tool("list-spools", "Bash", { command: "ls src/spools" })),
  ];
}

function quiet(): TimedHook[] {
  const { hook } = session(11, PROJECTS[0]);
  return [
    hook(-720, "SessionStart", { source: "startup" }),
    hook(-605, "Stop"),
    hook(
      57,
      "PreToolUse",
      tool("read-still-air", "Read", {
        file_path: `${PROJECTS[0].root}/notes/still-air.md`,
      }),
    ),
  ];
}

export function watchSources(): MomentSource[] {
  const { hook } = session(12, WATCH_PROJECT);
  return [
    hook(-105, "SessionStart", { source: "startup" }),
    hook(
      -10,
      "PreToolUse",
      tool("read-inlet", "Read", { file_path: `${WATCH_PROJECT.root}/map.md` }),
    ),
  ].map((source, index) => ({ ...source, sourceEventId: fixtureUuid(4, index + 1) }));
}

export function momentSources(name: MomentName): MomentSource[] {
  const sources = name === "quiet" ? quiet() : everyday();
  return (name === "busy" ? [...sources, ...busy()] : sources)
    .sort((a, b) => a.atMs - b.atMs)
    .map((source, index) =>
      source.kind === "bridge" || source.kind === "git"
        ? source
        : { ...source, sourceEventId: fixtureUuid(1, index + 1) },
    );
}
