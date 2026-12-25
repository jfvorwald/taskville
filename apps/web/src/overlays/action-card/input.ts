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

/** Why a held input cannot stand for what would run, or null when it can. */
export function inputProblem(toolInput: unknown): "empty" | "malformed" | null {
  if (toolInput === null || toolInput === undefined) return "empty";
  if (typeof toolInput === "string") return toolInput.trim() === "" ? "empty" : null;
  if (typeof toolInput !== "object") return "malformed";
  if (Object.keys(toolInput).length === 0) return "empty";
  // A blank command is empty whatever else comes with it, a description included.
  const { command } = toolInput as { command?: unknown };
  return typeof command === "string" && command.trim() === "" ? "empty" : null;
}
