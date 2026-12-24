import { redactText } from "./text.ts";

const MAX_CODE_POINTS = 96;
const LINE_BREAK = /[\r\n\u0085\u2028\u2029]/u;
const UNSAFE = /[\p{Cs}\uFFFD]/u;
const CONTROLS = /[\p{Cc}\p{Bidi_Control}]/gu;
const EMBEDDED_CONTROLS =
  /[^\s\p{Cc}\p{Bidi_Control}][\p{Cc}\p{Bidi_Control}]+[^\s\p{Cc}\p{Bidi_Control}]/u;

/** An optional local excerpt, masked before any of its first line is clipped. */
export function localLine(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const end = value.search(LINE_BREAK);
  const first = end === -1 ? value : value.slice(0, end);
  if (UNSAFE.test(first)) return undefined;
  // Controls between visible characters make token boundaries ambiguous.
  const spaced = first.replaceAll("\t", " ");
  if (EMBEDDED_CONTROLS.test(spaced)) return undefined;
  const candidate = spaced.replace(CONTROLS, "").trim();
  if (candidate === "") return undefined;

  const { text } = redactText(candidate);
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
