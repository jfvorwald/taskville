import { INPUT_PREVIEW_MAX_CHARS } from "../../../../../packages/protocol/src/index.ts";
import { recordsPlainCommand } from "../../data/describe.ts";

/**
 * The text the card shows for a held request's `toolInput`. It is the exact input and never cut:
 * a string as it is, a Bash-style `{ command }` as the command itself, anything else as
 * two-space pretty JSON so no key the agent sent is hidden.
 */
export function inputText(toolInput: unknown): string {
  if (typeof toolInput === "string") return toolInput;
  if (typeof toolInput === "object" && toolInput !== null && !Array.isArray(toolInput)) {
    const keys = Object.keys(toolInput);
    const command = (toolInput as { command?: unknown }).command;
    if (keys.length === 1 && keys[0] === "command" && typeof command === "string") return command;
  }
  return JSON.stringify(toolInput, null, 2) ?? "null";
}

/** The field that names what each tool we know would do. */
const OPERATION_FIELD = new Map([
  ["Bash", "command"],
  ["apply_patch", "command"],
  ["Read", "file_path"],
  ["Edit", "file_path"],
  ["MultiEdit", "file_path"],
  ["Write", "file_path"],
  ["NotebookEdit", "notebook_path"],
]);

const nonBlank = (value: unknown): boolean => typeof value === "string" && value.trim() !== "";

/**
 * A whole number outside the safe range was rounded when it was read, so what is shown may not be
 * what runs. One too large to be a number at all would print as `null`. Walked without recursion:
 * the depth is the agent's.
 */
function imprecise(toolInput: unknown): boolean {
  const left = [toolInput];
  while (left.length > 0) {
    const value = left.pop();
    if (typeof value === "number") {
      if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
        return true;
      }
    } else if (typeof value === "object" && value !== null) {
      for (const child of Object.values(value)) left.push(child);
    }
  }
  return false;
}

/** Why a held input cannot stand for what would run, or null when it can. */
export function inputProblem(
  toolName: string,
  toolInput: unknown,
): "empty" | "malformed" | "imprecise" | null {
  const field = OPERATION_FIELD.get(toolName);
  if (field !== undefined) {
    const input = toolInput as Record<string, unknown> | null | undefined;
    if (Array.isArray(input) || typeof input !== "object" || !nonBlank(input?.[field])) {
      return "malformed";
    }
  } else {
    if (toolInput === null || toolInput === undefined) return "empty";
    if (typeof toolInput === "string") return nonBlank(toolInput) ? null : "empty";
    if (typeof toolInput !== "object") return imprecise(toolInput) ? "imprecise" : "malformed";
    if (Object.keys(toolInput).length === 0) return "empty";
    // A blank command is empty whatever else comes with it, a description included.
    const { command } = toolInput as { command?: unknown };
    if (typeof command === "string" && !nonBlank(command)) return "empty";
  }
  return imprecise(toolInput) ? "imprecise" : null;
}

/**
 * Whether a recorded preview names what a tool we know would do: complete recorded input with
 * that tool's own field, or a plain command from a source that records those.
 */
export function recordedOperation(
  requestId: string,
  toolName: string | undefined,
  inputPreview: string | undefined,
): boolean {
  // One as long as the engine's cap may have been cut.
  if (inputPreview === undefined || Array.from(inputPreview).length >= INPUT_PREVIEW_MAX_CHARS) {
    return false;
  }
  if (recordsPlainCommand(requestId, toolName)) return nonBlank(inputPreview);
  let input: Record<string, unknown> | null;
  try {
    input = JSON.parse(inputPreview);
  } catch {
    return false;
  }
  const field = OPERATION_FIELD.get(toolName ?? "");
  return field !== undefined && nonBlank(input?.[field]);
}
