import { redactText } from "./text.ts";

const MAX_CODE_POINTS = 96;
const LINE_BREAK = /[\r\n\v\f\u0085\u2028\u2029]/u;
const UNSAFE = /[\p{Cs}\uFFFD]/u;
const CONTROLS = /[\p{Cc}\p{Bidi_Control}]/gu;
const EMBEDDED_CONTROLS =
  /[^\s\p{Cc}\p{Bidi_Control}][\p{Cc}\p{Bidi_Control}]+[^\s\p{Cc}\p{Bidi_Control}]/u;
const IGNORABLES = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const AMBIGUOUS_TAB = /\S *\t[ \t]*\S/u;

/** Removes invisible characters for an additional credential check only. */
export function withoutContextIgnorables(value: string): string {
  return value.replace(IGNORABLES, "");
}

function maskAtBoundary(value: string, boundary: number) {
  const masked = redactText(value);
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

function maskedFirstLine(value: string, boundary: number): string {
  let masked = maskAtBoundary(value, boundary);
  const head = normalizeControls(masked.text.slice(0, masked.end));
  const tail = normalizeControls(masked.text.slice(masked.end));
  if (head + tail !== masked.text) masked = maskAtBoundary(head + tail, head.length);
  return masked.text.slice(0, masked.end).trim();
}

/** An optional local excerpt, masked before any of its first line is clipped. */
export function localLine(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const lineBreak = value.search(LINE_BREAK);
  const boundary = lineBreak === -1 ? value.length : lineBreak;
  const first = value.slice(0, boundary).replaceAll("\t", " ");
  // Controls between visible characters make token boundaries ambiguous.
  if (UNSAFE.test(first) || EMBEDDED_CONTROLS.test(first) || first.trim() === "") return undefined;

  const visible = withoutContextIgnorables(value);
  // A tab between tokens may be part of a credential or separate it from other text.
  if (AMBIGUOUS_TAB.test(visible)) return undefined;
  const text = maskedFirstLine(value, boundary);
  if (text === "") return undefined;
  if (visible !== value) {
    const visibleBoundary = withoutContextIgnorables(value.slice(0, boundary)).length;
    const visibleText = withoutContextIgnorables(text).trim();
    if (visibleText === "" || maskedFirstLine(visible, visibleBoundary) !== visibleText) {
      return undefined;
    }
  }
  let points = 0;
  let offset = 0;
  let clipAt = 0;
  for (const point of text) {
    if (points === MAX_CODE_POINTS) return `${text.slice(0, clipAt)}…`;
    clipAt = offset;
    offset += point.length;
    points += 1;
  }
  return text;
}
