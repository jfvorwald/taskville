// The source of the context filter. Hooks run the single file built from it, which is committed so
// that installing never runs a build tool. After changing this file or anything it imports, run
// `node scripts/release/src/context-filter.ts`.
import { read } from "node:fs";
import { runInNewContext } from "node:vm";
import {
  isHookId,
  MAX_AGENT_ID,
  MAX_SESSION_ID,
} from "../../../../packages/adapters/src/claude-code/core/ids.ts";
import {
  hasAmbiguousContextText,
  localLine,
} from "../../../../packages/adapters/src/redact/context.ts";
import { redactText } from "../../../../packages/adapters/src/redact/text.ts";
import {
  CODEX_ASYNC_EVENTS,
  CODEX_SYNC_EVENTS,
  duplicateKey,
  HOOK_EVENTS,
} from "../commands/install-settings.ts";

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
const MAX_ROLE_CODE_POINTS = 200;
// Normal shutdown can wait for the pending read on an open input pipe.
const timer = setTimeout(() => process.kill(process.pid, "SIGKILL"), 1000);
let size = 0;

function isUnsafeContext(value, separator) {
  return (
    hasAmbiguousContextText(value) ||
    redactText(value).spans.length > 0 ||
    value.split(separator).some((part) => part !== "" && redactText(part).spans.length > 0)
  );
}

function isSafeClaudeRole(role) {
  if (typeof role !== "string" || role.length > 2 * MAX_ROLE_CODE_POINTS) return false;
  return (
    role.trim() !== "" &&
    [...role].length <= MAX_ROLE_CODE_POINTS &&
    !/[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(role) &&
    !isUnsafeContext(role, /[\s:/\\]+/u)
  );
}

function project(text) {
  const value = JSON.parse(text);
  if (value === null || Array.isArray(value) || typeof value !== "object") return null;
  if (duplicateKey(text) !== undefined) return null;
  const hook = value.hook_event_name;
  const legacy = event === "legacy";
  if (hook !== "UserPromptSubmit" && hook !== "SessionStart") {
    if (
      !legacy ||
      !telemetry.has(hook) ||
      ["prompt", "session_title", "promptLine"].some((key) => Object.hasOwn(value, key))
    ) {
      return null;
    }
    if (!Object.hasOwn(value, "title")) return text.replace(/[\r\n]/g, "");
    if (source !== "claude-code" || hook !== "Notification") return null;
    delete value.title;
    return JSON.stringify(value);
  }
  if (!legacy && hook !== event) return null;
  if (
    !legacy &&
    hook === "UserPromptSubmit" &&
    source === "claude-code" &&
    typeof value.prompt === "string" &&
    /^[\s\u0085]*<task-notification>/u.test(value.prompt)
  ) {
    return;
  }
  if (!isHookId(value.session_id, MAX_SESSION_ID)) return null;
  const helper = Object.hasOwn(value, "agent_id");
  if (helper && !isHookId(value.agent_id, MAX_AGENT_ID)) return null;

  const payload = { hook_event_name: hook, session_id: value.session_id };
  const cwd = value.cwd;
  if (typeof cwd === "string") {
    // Windows sends a drive or a share, and its parts are read at either slash.
    const windows = /^(?:[A-Za-z]:[\\/]|\\\\)/.test(cwd);
    const absolute = windows || cwd.startsWith("/");
    // A masked or omitted absolute path would change where the event is routed.
    if (
      absolute &&
      (cwd.length > 4096 || /[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u.test(cwd))
    ) {
      return null;
    }
    if (cwd.length <= 4096) {
      if (isUnsafeContext(cwd, windows ? /[\\/]/ : "/")) return null;
      if (absolute) payload.cwd = cwd;
    }
  }
  if (helper) payload.agent_id = value.agent_id;

  if (legacy || hook === "SessionStart") {
    if (["startup", "resume", "clear", "compact"].includes(value.source))
      payload.source = value.source;
    const role = value.agent_type;
    const safeRole =
      source === "claude-code" && hook === "SessionStart"
        ? isSafeClaudeRole(role)
        : isHookId(role, MAX_ROLE_CODE_POINTS);
    if (safeRole) payload.agent_type = role;
  }
  if (legacy || helper) return JSON.stringify(payload);

  if (hook === "UserPromptSubmit") {
    if (optIn === "--prompt-line") payload.promptLine = localLine(value.prompt);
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
    if (payload === null) process.exitCode = 1;
    else if (payload !== undefined) process.stdout.write(payload);
  } catch {
    // Parse errors can include input text. Only the exit status goes to the shim.
    process.exitCode = 1;
  }
}

read(0, input, size, input.length, null, next);
