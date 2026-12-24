import { maskMarker } from "../../../../../packages/adapters/src/redact/rules.ts";
import { type MaskSpan, redactText } from "../../../../../packages/adapters/src/redact/text.ts";
import { stripControls, visibleControls } from "./format.ts";

type SessionOnlyTool = "AskUserQuestion" | "ExitPlanMode";
type Mask = Pick<MaskSpan, "start" | "end" | "kind">;

const PHYSICAL_LINE_BREAK = /[\r\n\v\f\u0085\u2028\u2029]/u;
const EXCERPT_MAX_CODE_POINTS = 96;
const MAX_CLUSTER_FRAGMENTS = 8;
const MAX_CLUSTER_CODE_UNITS = 256;
const MAX_CONTEXT_SPACE_BOUNDARIES = 7;
const MAX_CONTEXT_AMBIGUOUS_GAPS = 8;
const CONTEXT_SCAN_BUDGET = 48_000;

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

/** Try contiguous joins independently so surrounding fragments cannot hide a token boundary. */
function masksWhenJoined(fragments: readonly string[]): boolean {
  for (let start = 0; start + 1 < fragments.length; start++) {
    let joined = fragments[start] ?? "";
    for (const next of fragments.slice(start + 1)) {
      joined += next;
      if (redactText(joined).spans.length > 0) return true;
    }
  }
  return false;
}

/** A removable control may be a boundary or may interrupt a secret between two fragments. */
function interruptedClusterMasks(text: string): Mask[] {
  const masks: Mask[] = [];
  const fragments: string[] = [];
  let offset = 0;
  let fragmentStart = 0;
  let clusterStart = 0;
  let clusterEnd = 0;

  const finishFragment = () => {
    if (fragmentStart === offset) return;
    if (fragments.length === 0) clusterStart = fragmentStart;
    // One extra fragment records overflow. Keep tracking the end of the entire cluster.
    if (fragments.length <= MAX_CLUSTER_FRAGMENTS) {
      fragments.push(text.slice(fragmentStart, offset));
    }
    clusterEnd = offset;
  };
  const finishCluster = () => {
    finishFragment();
    // Bound both the number and size of redactor calls. Oversized ambiguous clusters fail closed.
    if (
      fragments.length > 1 &&
      (fragments.length > MAX_CLUSTER_FRAGMENTS ||
        clusterEnd - clusterStart > MAX_CLUSTER_CODE_UNITS ||
        masksWhenJoined(fragments))
    ) {
      masks.push({ start: clusterStart, end: clusterEnd, kind: "sensitive-value" });
    }
    fragments.length = 0;
  };

  for (const char of text) {
    if (stripControls(char) === "") {
      finishFragment();
      fragmentStart = offset + char.length;
    } else if (/\s/u.test(char)) {
      finishCluster();
      fragmentStart = offset + char.length;
    }
    offset += char.length;
  }
  finishCluster();
  return masks;
}

interface ContextFragment {
  start: number;
  end: number;
  plainSpaceBefore: boolean;
}

function contextFragments(text: string): ContextFragment[] {
  const fragments: ContextFragment[] = [];
  let start: number | undefined;
  let offset = 0;
  const finish = () => {
    if (start === undefined) return;
    const previousEnd = fragments.at(-1)?.end ?? start;
    const plainSpaceBefore = /^ +$/u.test(text.slice(previousEnd, start));
    fragments.push({ start, end: offset, plainSpaceBefore });
    start = undefined;
  };
  for (const char of text) {
    if (stripControls(char) === "" || /[\s\u2800]/u.test(char)) finish();
    else start ??= offset;
    offset += char.length;
  }
  finish();
  return fragments;
}

/** Only plain ASCII spaces guarantee a boundary in these detection projections. */
function contextualMasks(
  text: string,
  limit: number,
  covered: readonly Mask[],
): Mask[] | undefined {
  const fragments = contextFragments(text);
  const masks: Mask[] = [];
  let budget = CONTEXT_SCAN_BUDGET;
  const scan = (window: readonly ContextFragment[], boundaries: readonly number[]): boolean => {
    let joined = "";
    const offsets: number[] = [];
    for (const [index, fragment] of window.entries()) {
      if (index > 0 && (fragment.plainSpaceBefore || boundaries.includes(index))) {
        joined += " ";
        offsets.push(fragment.start - 1);
      }
      joined += text.slice(fragment.start, fragment.end);
      for (let at = fragment.start; at < fragment.end; at++) offsets.push(at);
    }

    const record = (projection: string, overflowEnd?: number): boolean => {
      budget -= projection.length;
      if (budget < 0) return false;
      for (const { start, end, kind } of redactText(projection).spans) {
        const originalEnd =
          end === projection.length && overflowEnd !== undefined
            ? overflowEnd
            : (offsets[end - 1] ?? text.length - 1) + 1;
        masks.push({ start: offsets[start] ?? 0, end: originalEnd, kind });
      }
      return true;
    };

    const last = window.at(-1);
    if (last !== undefined && last.end - last.start > MAX_CLUSTER_CODE_UNITS) {
      // A loose assignment can exceed the redactor's value limit. If its prefix is
      // sensitive all the way to the cutoff, mask through the rest of that fragment.
      const excess = last.end - last.start - MAX_CLUSTER_CODE_UNITS;
      if (!record(joined.slice(0, -excess), last.end)) return false;
    }
    return record(joined);
  };

  let nextMask = 0;
  let maskedThrough = 0;
  for (const [start, first] of fragments.entries()) {
    if (first.start >= limit) break;
    for (
      let mask = covered[nextMask];
      mask !== undefined && mask.start <= first.start;
      mask = covered[++nextMask]
    ) {
      maskedThrough = Math.max(maskedThrough, mask.end);
    }
    const gaps: number[] = [];
    const window = [first];
    let spaces = 0;
    for (let index = start + 1; index < fragments.length; index++) {
      const next = fragments[index];
      if (next === undefined) break;
      if (next.plainSpaceBefore) {
        if (spaces === MAX_CONTEXT_SPACE_BOUNDARIES) break;
        spaces++;
      } else {
        gaps.push(window.length);
      }
      window.push(next);
      // Only a definite space ends local context. Across ambiguous gaps,
      // exhausting either budget withholds any excerpt with unmasked text.
      budget--;
      if (budget < 0) return undefined;
      if (gaps.length === 0 || next.end <= maskedThrough) continue;
      if (gaps.length > MAX_CONTEXT_AMBIGUOUS_GAPS) return undefined;

      // Test the extremes and single or paired syntax boundaries.
      if (!scan(window, [])) return undefined;
      if (gaps.length > 2 && !scan(window, gaps)) return undefined;
      for (const [index, gap] of gaps.entries()) {
        if (!scan(window, [gap])) return undefined;
        for (const other of gaps.slice(index + 1)) {
          if (!scan(window, [gap, other])) return undefined;
        }
      }
    }
  }
  return masks;
}

/** Use the whole field for detection, then render only spans or text from its original first line. */
function maskedFirstLine(text: string): string | undefined {
  const firstBreak = text.search(PHYSICAL_LINE_BREAK);
  const limit = firstBreak === -1 ? text.length : firstBreak;
  const masks = [
    ...redactText(text).spans,
    ...rejoinedMasks(text, "tabs-and-breaks"),
    // Joining tabs alone keeps a following line from becoming part of the token.
    ...rejoinedMasks(text, "breaks"),
    ...rejoinedMasks(text, "none"),
    ...interruptedClusterMasks(text),
  ].sort((a, b) => a.start - b.start);
  const withContext = contextualMasks(text, limit, masks);
  if (withContext === undefined) return undefined;
  for (const mask of withContext) masks.push(mask);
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
