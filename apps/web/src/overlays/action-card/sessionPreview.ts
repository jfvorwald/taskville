import { localLine } from "../../../../../packages/adapters/src/redact/context.ts";

type SessionOnlyTool = "AskUserQuestion" | "ExitPlanMode";

export function isSessionOnlyTool(tool: string | undefined): tool is SessionOnlyTool {
  return tool === "AskUserQuestion" || tool === "ExitPlanMode";
}

/**
 * The first line of the recorded question or plan. The bridge already applied `localLine`. This
 * repeats it for previews from telemetry and from earlier versions, which hold more text.
 */
export function recordedSessionLine(
  tool: SessionOnlyTool,
  inputPreview: string | undefined,
): string | undefined {
  if (inputPreview === undefined) return undefined;
  let input: { plan?: unknown; questions?: { question?: unknown }[] } | null;
  try {
    input = JSON.parse(inputPreview);
  } catch {
    // The engine caps the recorded JSON. A partial document is not safe to excerpt.
    return undefined;
  }
  if (tool === "ExitPlanMode") return localLine(input?.plan);
  return Array.isArray(input?.questions) ? localLine(input.questions[0]?.question) : undefined;
}
