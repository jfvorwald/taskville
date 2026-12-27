import { localLine } from "../../../../packages/adapters/src/redact/context.ts";
import { redactText } from "../../../../packages/adapters/src/redact/text.ts";

// What may be shown of recorded text (design "Recorded words", "Local evidence and privacy"). Every
// string a source supplied passes through here before it is returned: masked, on one line, free of
// control and bidirectional characters, and bounded. Whether it is shown at all under the privacy
// setting is decided where the words are put together (describe.ts).

const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu;
/** Characters that will be dropped, and white space. */
const GAP = /[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]+/gu;
/** Ways to read one text: eight runs of dropped characters, or five with a line break in each. */
const READINGS_MAX = 256;
/** Units read in all those ways together. A long text reaches it with fewer runs. */
const READ_MAX = 262_144;
const LINE_BREAK = /[\r\n\v\f\u0085\u2028\u2029]/u;
const NAME_MAX = 24;
const QUOTE_MAX = 96;
const PATH_MAX = 48;
const FOLDER_MAX = 20;

const mask = (text: string): string => redactText(text).text;
const collapse = (text: string): string =>
  text.replace(UNPRINTABLE, "").replace(/\s+/g, " ").trim();

/**
 * Whether a text with characters that will be dropped may hold a secret. Such a character can split
 * one, or stand between it and the word that names it, and nobody can tell which. So each run of
 * them, with the space around it, is read as nothing, as one space, as its own spaces, and as a
 * line break if it holds one, in every combination. A mask set earlier counts too, for what is left
 * may be the rest of what it hid. So does a text that cannot be read in every way, and one with
 * such a run right after a backslash, which changes the meaning of what follows it.
 */
function mayHoldSecret(text: string): boolean {
  if (text.length > READ_MAX || text.includes("[REDACTED:")) return true;
  let readings = [""];
  let from = 0;
  for (const { 0: gap, index } of text.matchAll(GAP)) {
    if (gap.search(UNPRINTABLE) === -1) continue;
    if (text[index - 1] === "\\") return true;
    const ways = new Set(["", " ", gap.replace(UNPRINTABLE, "")]);
    if (LINE_BREAK.test(gap)) ways.add("\n");
    const next = readings.length * ways.size;
    if (next > READINGS_MAX || next * text.length > READ_MAX) return true;
    const part = text.slice(from, index);
    readings = readings.flatMap((so) => Array.from(ways, (way) => `${so}${part}${way}`));
    from = index + gap.length;
  }
  const rest = text.slice(from);
  readings = readings.map((so) => `${so}${rest}`);
  const all = new Set([
    text,
    // Just as it will be shown.
    collapse(text),
    ...readings,
    ...readings.map((reading) => reading.replace(/\p{Zs}+/gu, " ")),
  ]);
  // A part of a path can be shown without what is in front of it.
  return [...all].some((reading) =>
    [reading, ...reading.split(/[\\/]+/u)].some((one) => redactText(one).spans.length > 0),
  );
}

/**
 * Masked again after white space is made plain. Where characters are dropped nobody can tell what a
 * mask should cover, so of a text with those and a secret nothing is left.
 */
function clean(text: string): string {
  if (text.search(UNPRINTABLE) === -1) return mask(collapse(mask(text)));
  return mayHoldSecret(text) ? "" : collapse(text);
}

/** The longest prefix of at most `max` UTF-16 code units that never splits a surrogate pair. */
function cutUnits(text: string, max: number): string {
  let out = "";
  for (const ch of Array.from(text)) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

/** A recorded name as it may be shown, or nothing when none is left of it. */
export function shownName(name: string | undefined, max = NAME_MAX): string | undefined {
  const cleaned = clean(name ?? "");
  if (cleaned === "") return undefined;
  return cleaned.length > max ? `${cutUnits(cleaned, max - 3)}...` : cleaned;
}

/**
 * The first physical line of free text, quoted. An ellipsis marks what was left out, on that line
 * or after it. A blank first line gives nothing, never a later line.
 */
export function quoted(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  // The whole value is masked before it is cut: a secret can run over lines.
  const masked = mask(text);
  const end = masked.search(LINE_BREAK);
  const line = clean((end === -1 ? masked : masked.slice(0, end)).replaceAll("\t", " "));
  if (line === "") return undefined;
  const points = Array.from(line);
  const more = end !== -1 && collapse(masked.slice(end)) !== "";
  if (points.length <= QUOTE_MAX && !more) return `“${line}”`;
  return `“${points.slice(0, QUOTE_MAX - 1).join("")}…”`;
}

/**
 * Free text for an ambient surface, held to the rules a local excerpt is (M11.09): nothing where
 * the line may pass a credential. An ellipsis still marks what followed the first line.
 */
export function localQuote(value: string | undefined): string | undefined {
  const line = localLine(value);
  if (line === undefined) return undefined;
  const text = value as string;
  const end = text.search(LINE_BREAK);
  const more = end !== -1 && collapse(text.slice(end)) !== "";
  return quoted(more && !line.endsWith("…") ? `${line}\n…` : line);
}

const segments = (path: string): string[] =>
  clean(path)
    .split(/[\\/]+/)
    .filter((part) => part !== "" && part !== ".");

/** FNV-1a in base 36: the same in every window and after a restart. */
export function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36).padStart(7, "0");
}

const start = (text: string, room: number): string => {
  const points = Array.from(text);
  return points.length <= room ? text : `${points.slice(0, room - 1).join("")}…`;
};
const end = (text: string, room: number): string =>
  `…${Array.from(text)
    .slice(1 - room)
    .join("")}`;

/** A path end in at most `max` code points: its first folder, which tells it apart, stays. */
function cut(parts: readonly string[], max: number): string {
  const whole = parts.join("/");
  if (Array.from(whole).length <= max) return whole;
  const name = parts.at(-1) as string;
  if (parts.length === 1) return end(name, max);
  const folder = start(parts[0] as string, FOLDER_MAX);
  return `${folder}/${end(name, max - Array.from(folder).length - 1)}`;
}

/**
 * The shortest end of `path` that no other known file ends with. A very long one is cut, and
 * tagged when cutting would leave it reading like another.
 */
export function fileSuffix(path: string, known: readonly string[], max = PATH_MAX): string {
  const own = segments(path);
  if (own.length === 0) return "a file";
  const whole = own.join("/");
  const others = known.map(segments).filter((other) => other.join("/") !== whole);
  let length = 1;
  const shown = (parts: readonly string[]) => cut(parts.slice(-length), max);
  const clashes = () => others.some((other) => shown(other) === shown(own));
  while (length < own.length && clashes()) length++;
  const cutShort = Array.from(own.slice(-length).join("/")).length > max;
  if (!cutShort || !clashes()) return shown(own);
  const tag = ` #${shortHash(whole).slice(-4)}`;
  return `${cut(own.slice(-length), max - tag.length)}${tag}`;
}
