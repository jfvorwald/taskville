import { maskMarker } from "../../../../../packages/adapters/src/redact/rules.ts";
import { type MaskSpan, redactText } from "../../../../../packages/adapters/src/redact/text.ts";
import { stripControls, visibleControls } from "./format.ts";

type SessionOnlyTool = "AskUserQuestion" | "ExitPlanMode";
type Mask = Pick<MaskSpan, "start" | "end" | "kind">;

const PHYSICAL_LINE_BREAK = /[\r\n\v\f\u0085\u2028\u2029]/u;
const EXCERPT_MAX_CODE_POINTS = 96;
const MAX_AMBIGUOUS_GAPS = 6;
const MAX_AMBIGUOUS_RUN_CODE_UNITS = 256;
const PROJECTION_SCAN_BUDGET = 48_000;

export function isSessionOnlyTool(tool: string | undefined): tool is SessionOnlyTool {
  return tool === "AskUserQuestion" || tool === "ExitPlanMode";
}

interface Gap {
  start: number;
  end: number;
}

/** Plain ASCII space runs keep their original boundaries in every projection. */
function ambiguousGaps(text: string): Gap[] {
  const gaps: Gap[] = [];
  let start = 0;
  let offset = 0;
  let ambiguous = false;
  for (const char of text) {
    if (/[\s\u2800]/u.test(char) || stripControls(char) === "") {
      ambiguous ||= char !== " ";
    } else {
      if (ambiguous) gaps.push({ start, end: offset });
      start = offset + char.length;
      ambiguous = false;
    }
    offset += char.length;
  }
  if (ambiguous) gaps.push({ start, end: offset });
  return gaps;
}

function project(text: string, gaps: readonly Gap[], spaces: number) {
  let joined = "";
  let cursor = 0;
  const starts: number[] = [];
  const ends: number[] = [];
  const append = (end: number) => {
    joined += text.slice(cursor, end);
    for (let offset = cursor; offset < end; offset++) {
      starts.push(offset);
      ends.push(offset + 1);
    }
  };
  for (const [index, gap] of gaps.entries()) {
    append(gap.start);
    if ((spaces & (1 << index)) !== 0) {
      joined += " ";
      starts.push(gap.start);
      ends.push(gap.end);
    }
    cursor = gap.end;
  }
  append(text.length);
  return { joined, starts, ends };
}

/** Scan the original and every bounded interpretation of its ambiguous separators. */
function wholeFieldMasks(text: string): Mask[] | undefined {
  if (text.length > PROJECTION_SCAN_BUDGET) return undefined;
  const gaps = ambiguousGaps(text);
  if (gaps.length > MAX_AMBIGUOUS_GAPS) return undefined;

  if (gaps.length === 0) return redactText(text).spans;
  const count = 1 << gaps.length;
  const longest = gaps.reduce((length, gap) => length - (gap.end - gap.start - 1), text.length);
  if (text.length + count * longest > PROJECTION_SCAN_BUDGET) return undefined;

  const masks: Mask[] = [...redactText(text).spans];
  for (let spaces = 0; spaces < count; spaces++) {
    const { joined, starts, ends } = project(text, gaps, spaces);
    // The all-joined projection has the longest runs. The redactor's loose
    // credential checks can skip oversized values, so withhold an ambiguous field.
    if (
      spaces === 0 &&
      joined.split(" ").some((run) => run.length > MAX_AMBIGUOUS_RUN_CODE_UNITS)
    ) {
      return undefined;
    }
    if (joined === text) continue;
    for (const { start, end, kind } of redactText(joined).spans) {
      const originalStart = starts[start];
      const originalEnd = ends[end - 1];
      if (originalStart === undefined || originalEnd === undefined) return undefined;
      masks.push({ start: originalStart, end: originalEnd, kind });
    }
  }
  return masks;
}

/** Use the whole field for detection, then render only spans or text from its original first line. */
function maskedFirstLine(text: string): string | undefined {
  const firstBreak = text.search(PHYSICAL_LINE_BREAK);
  const limit = firstBreak === -1 ? text.length : firstBreak;
  const masks = wholeFieldMasks(text);
  if (masks === undefined) return undefined;
  masks.sort((a, b) => a.start - b.start);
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
  const masked = maskedFirstLine(text.toWellFormed());
  if (masked === undefined) return undefined;
  const line = visibleControls(masked).trim();
  if (line === "") return undefined;
  const characters = Array.from(line);
  return characters.length <= EXCERPT_MAX_CODE_POINTS
    ? line
    : `${characters
        .slice(0, EXCERPT_MAX_CODE_POINTS - 1)
        .join("")
        .trimEnd()}…`;
}
