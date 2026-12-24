import { isSensitiveName, isWholeMarker, referenceLength } from "./rules.ts";
import { type MaskSpan, type RedactedText, redactText } from "./text.ts";

const MAX_CODE_POINTS = 96;
const LINE_BREAK = /[\r\n\v\f\u0085\u2028\u2029]/u;
const UNSAFE = /[\p{Cs}\uFFFD]/u;
const CONTROLS = /[\p{Cc}\p{Bidi_Control}]/gu;
const EMBEDDED_CONTROLS =
  /[^\s\p{Cc}\p{Bidi_Control}][[\p{Cc}\p{Bidi_Control}]--[\t\r\n\v\f\u0085]]+[^\s\p{Cc}\p{Bidi_Control}]/v;
const HIDDEN_BOUNDARY =
  /[[\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zs}\u2800]--[ \p{Bidi_Control}]]/v;
const NON_ASCII_EMOJI = /(?=\P{ASCII})\p{RGI_Emoji}/gv;
const AMBIGUOUS_TAB = /\S *\t[ \t]*\S/u;
const TIGHT_ASSIGNMENT = /(?<![A-Za-z0-9_.$-])(?:--)?([A-Za-z_][A-Za-z0-9_.-]{0,99})=(?![=>~\s])/gu;
const WORD_STOP = /[\s;&|]/u;
const QUOTE = /["'`]/u;
const WRAPPED_ESCAPED_VALUE = /^[^"'`\\$]*"[^"'`\\$]*\\"([^"\\]*)\\" [^"'`\\$]*" *$/du;

/** True when a character could hide or create a credential boundary. */
export function hasAmbiguousContextText(value: string): boolean {
  return (
    EMBEDDED_CONTROLS.test(value) ||
    AMBIGUOUS_TAB.test(value) ||
    (HIDDEN_BOUNDARY.test(value) && HIDDEN_BOUNDARY.test(value.replace(NON_ASCII_EMOJI, "")))
  );
}

/** Check whether a joined assignment is ambiguous or its whole value is masked. */
function joinedSensitiveAssignment(first: string, spans: readonly MaskSpan[]) {
  let status: "masked" | undefined;
  // Candidates can overlap in arbitrary prose. Suppress the excerpt if the scan
  // would revisit more characters than a pass over the line.
  let remaining = first.length;
  for (const match of first.matchAll(TIGHT_ASSIGNMENT)) {
    if (!isSensitiveName(match[1] ?? "")) continue;
    const start = match.index + match[0].length;
    if (match[0].startsWith("--") && first.startsWith('\\"', start)) {
      // A single escaped value in a simple quoted script can be kept only
      // when the mask covers its whole body and a space ends the option.
      const body = WRAPPED_ESCAPED_VALUE.exec(first)?.indices?.[1];
      if (
        first.charAt(match.index - 1) !== " " ||
        body?.[0] !== start + 2 ||
        (!isWholeMarker(first, body[0], body[1]) &&
          !spans.some(({ start, end }) => start === body[0] && end === body[1]))
      ) {
        return "ambiguous";
      }
      status = "masked";
      continue;
    }
    const quote = first.charAt(start);
    const quoted = quote === "'" || quote === '"';
    let at = quoted ? start + 1 : start + referenceLength(first, start);
    while (at < first.length) {
      const char = first.charAt(at);
      if (--remaining < 0) return "ambiguous";
      if (quoted) {
        if (char === quote) {
          // Another shell fragment can start immediately after a closing quote.
          if (at + 1 < first.length && !/[\s;&|<>()]/u.test(first.charAt(at + 1))) {
            return "ambiguous";
          }
          break;
        }
      } else {
        if (QUOTE.test(char)) return "ambiguous";
        if (WORD_STOP.test(char)) break;
      }
      if (char === "\\" && quote !== "'") {
        const next = first.charAt(at + 1);
        if (!quoted && (WORD_STOP.test(next) || QUOTE.test(next))) return "ambiguous";
        at += 2;
      } else {
        at += 1;
      }
    }
  }
  return status;
}

function maskAtBoundary(masked: RedactedText, boundary: number) {
  // Keep a complete mask when it crosses the original first-line boundary.
  const last = masked.spans.findLast((span) => span.start < boundary);
  const end = last === undefined ? boundary : last.maskedEnd + Math.max(0, boundary - last.end);
  return { text: masked.text, end };
}

function normalizeControls(value: string): string {
  return value
    .replaceAll("\t", " ")
    .replace(CONTROLS, (control) => (LINE_BREAK.test(control) ? control : ""));
}

/** An optional local excerpt, masked before any of its first line is clipped. */
export function localLine(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const lineBreak = value.search(LINE_BREAK);
  const boundary = lineBreak === -1 ? value.length : lineBreak;
  const first = value.slice(0, boundary);
  // A later line can supply a sensitive name for a value on the first line.
  if (UNSAFE.test(first) || first.trim() === "" || hasAmbiguousContextText(value)) {
    return undefined;
  }

  // Give the redactor a recognized line break without moving the original boundary.
  const redacted = redactText(value.replaceAll("\u0085", "\n"));
  const assignment = joinedSensitiveAssignment(first, redacted.spans);
  if (assignment === "ambiguous") return undefined;
  let masked = maskAtBoundary(redacted, boundary);
  const head = normalizeControls(masked.text.slice(0, masked.end));
  const tail = normalizeControls(masked.text.slice(masked.end));
  if (head + tail !== masked.text) masked = maskAtBoundary(redactText(head + tail), head.length);
  const text = masked.text.slice(0, masked.end).trim();
  if (text === "") return undefined;
  let points = 0;
  let offset = 0;
  let clipAt = 0;
  for (const point of text) {
    if (points === MAX_CODE_POINTS) {
      // Keep the quote boundary that made the escaped option safe to show.
      return assignment === "masked" ? undefined : `${text.slice(0, clipAt)}…`;
    }
    clipAt = offset;
    offset += point.length;
    points += 1;
  }
  return text;
}
