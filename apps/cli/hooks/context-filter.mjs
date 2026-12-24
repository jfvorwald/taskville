import { read } from "node:fs";
import { runInNewContext } from "node:vm";
import {
  isHookId,
  MAX_AGENT_ID,
  MAX_SESSION_ID,
} from "../../../packages/adapters/src/claude-code/core/ids.ts";
import { localLine } from "../../../packages/adapters/src/redact/context.ts";
import { redactText } from "../../../packages/adapters/src/redact/text.ts";
import {
  CODEX_ASYNC_EVENTS,
  CODEX_SYNC_EVENTS,
  duplicateKey,
  HOOK_EVENTS,
} from "../src/commands/install-settings.ts";

const [, , event, source, limit, optIn] = process.argv;
const telemetry = new Set(
  source === "claude-code"
    ? HOOK_EVENTS
    : source === "codex"
      ? [...CODEX_ASYNC_EVENTS, ...CODEX_SYNC_EVENTS]
      : [],
);
const cap = Number(limit);
const input = Buffer.allocUnsafe(cap + 1);
const deadline = Date.now() + 1000;
// Normal shutdown can wait for the pending read on an open input pipe.
const timer = setTimeout(() => process.kill(process.pid, "SIGKILL"), 1000);
let size = 0;

function project(text) {
  const value = JSON.parse(text);
  if (value === null || Array.isArray(value) || typeof value !== "object") return;
  if (duplicateKey(text) !== undefined) return;
  const hook = value.hook_event_name;
  const legacy = event === "legacy";
  if (hook !== "UserPromptSubmit" && hook !== "SessionStart") {
    if (
      legacy &&
      telemetry.has(hook) &&
      !["prompt", "session_title", "promptLine", "title"].some((key) => Object.hasOwn(value, key))
    ) {
      return text.replace(/[\r\n]/g, "");
    }
    return;
  }
  if ((!legacy && hook !== event) || !isHookId(value.session_id, MAX_SESSION_ID)) return;
  if (Object.hasOwn(value, "agent_id") && !isHookId(value.agent_id, MAX_AGENT_ID)) return;

  const payload = { hook_event_name: hook, session_id: value.session_id };
  const cwd = value.cwd;
  if (typeof cwd === "string" && cwd.length <= 4096) {
    // A masked or omitted path would change where the event is routed.
    if (redactText(cwd).spans.length > 0) return;
    if (cwd.startsWith("/")) {
      if (/[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u.test(cwd)) return;
      payload.cwd = cwd;
    }
  }
  if (Object.hasOwn(value, "agent_id")) payload.agent_id = value.agent_id;

  if (legacy || hook === "SessionStart") {
    if (["startup", "resume", "clear", "compact"].includes(value.source))
      payload.source = value.source;
    if (isHookId(value.agent_type, 200)) payload.agent_type = value.agent_type;
  }
  if (legacy) return JSON.stringify(payload);

  if (hook === "UserPromptSubmit") {
    const prompt = value.prompt;
    if (
      source === "claude-code" &&
      typeof prompt === "string" &&
      prompt.trimStart().startsWith("<task-notification>")
    )
      return;
    if (optIn === "--prompt-line") payload.promptLine = localLine(prompt);
  } else {
    payload.title = localLine(value.session_title);
  }
  return JSON.stringify(payload);
}

function next(error, count) {
  if (error) process.exit(1);
  size += count;
  if (size > cap) {
    clearTimeout(timer);
    process.stdout.write("oversized");
    return;
  }
  if (count !== 0) {
    read(0, input, size, input.length - size, null, next);
    return;
  }

  clearTimeout(timer);
  const remaining = deadline - Date.now();
  if (remaining <= 0) process.exit(1);
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(input.subarray(0, size));
    const payload = runInNewContext("project(text)", { project, text }, { timeout: remaining });
    if (payload !== undefined) process.stdout.write(payload);
  } catch {
    // Parse errors can include input text. Only the exit status goes to the shim.
    process.exitCode = 1;
  }
}

read(0, input, size, input.length, null, next);
