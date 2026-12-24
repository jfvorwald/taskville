import { maskMarker } from "../../../../../packages/adapters/src/redact/rules.ts";
import { type MaskSpan, redactText } from "../../../../../packages/adapters/src/redact/text.ts";
import { stripControls, visibleControls } from "./format.ts";

type SessionOnlyTool = "AskUserQuestion" | "ExitPlanMode";
type Mask = Pick<MaskSpan, "start" | "end" | "kind">;

const PHYSICAL_LINE_BREAK = /[\r\n\v\f\u0085\u2028\u2029]/u;
const EXCERPT_MAX_CODE_POINTS = 96;

export function isSessionOnlyTool(tool: string | undefined): tool is SessionOnlyTool {
  return tool === "AskUserQuestion" || tool === "ExitPlanMode";
}

/** Find secrets split by controls and map each masked range back to the recorded field. */
function rejoinedMasks(text: string, keep: "tabs-and-breaks" | "breaks" | "none"): Mask[] {
  let joined = "";
  let offset = 0;
  const originalOffsets: number[] = [];
  for (const char of text) {
    const keepTab = keep === "tabs-and-breaks" && char === "\t";
    const keepBreak = keep !== "none" && PHYSICAL_LINE_BREAK.test(char);
    if (keepTab || keepBreak || stripControls(char) !== "") {
      joined += char;
      for (let index = 0; index < char.length; index++) originalOffsets.push(offset + index);
    }
    offset += char.length;
  }
  if (joined === text) return [];
  return redactText(joined).spans.map(({ start, end, kind }) => ({
    start: originalOffsets[start] ?? 0,
    end: (originalOffsets[end - 1] ?? text.length - 1) + 1,
    kind,
  }));
}

/** Use the whole field for detection, then render only spans or text from its original first line. */
function maskedFirstLine(text: string): string {
  const firstBreak = text.search(PHYSICAL_LINE_BREAK);
  const limit = firstBreak === -1 ? text.length : firstBreak;
  const masks = [
    ...redactText(text).spans,
    ...rejoinedMasks(text, "tabs-and-breaks"),
    // Joining tabs alone keeps a following line from becoming part of the token.
    ...rejoinedMasks(text, "breaks"),
    ...rejoinedMasks(text, "none"),
  ].sort((a, b) => a.start - b.start);
  let line = "";
  let cursor = 0;
  for (const { start, end, kind } of masks) {
    if (start >= limit) break;
    if (start >= cursor) line += text.slice(cursor, start) + maskMarker(kind);
    cursor = Math.max(cursor, end);
  }
  return line + text.slice(cursor, limit);
}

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
  const text =
    tool === "ExitPlanMode"
      ? input?.plan
      : Array.isArray(input?.questions)
        ? input.questions[0]?.question
        : undefined;
  if (typeof text !== "string") return undefined;
  const line = visibleControls(maskedFirstLine(text.toWellFormed())).trim();
  if (line === "") return undefined;
  const characters = Array.from(line);
  return characters.length <= EXCERPT_MAX_CODE_POINTS
    ? line
    : `${characters
        .slice(0, EXCERPT_MAX_CODE_POINTS - 1)
        .join("")
        .trimEnd()}…`;
}
