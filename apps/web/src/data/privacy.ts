import { localLine } from "../../../../packages/adapters/src/redact/context.ts";
import { type MaskKind, maskMarker } from "../../../../packages/adapters/src/redact/rules.ts";
import { redactText } from "../../../../packages/adapters/src/redact/text.ts";

// What may be shown of recorded text (design "Recorded words", "Local evidence and privacy"). Every
// string a source supplied passes through here before it is returned: masked, on one line, free of
// control and bidirectional characters, and bounded. Whether it is shown at all under the privacy
// setting is decided where the words are put together (describe.ts).

const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu;
const UNPRINTABLE_RUN = new RegExp(`${UNPRINTABLE.source}+`, "gu");
/** Runs tried both ways, for each one doubles the work. */
const RUNS_MAX = 6;
/** Units read in all those ways together, so that a very long name has fewer runs tried. */
const READ_MAX = 262_144;
/** The space before the last word, where only a space that is shown ends a word. */
const LAST_WORD = /\p{Zs}\P{Zs}*$/u;
const LINE_BREAK = /[\r\n\v\f\u0085\u2028\u2029]/u;
const MASK = /\[REDACTED:([a-z-]+)\]/;
const NAME_MAX = 24;
const QUOTE_MAX = 96;
const PATH_MAX = 48;
const FOLDER_MAX = 20;

const mask = (text: string): string => redactText(text).text;
const collapse = (text: string): string =>
  text.replace(UNPRINTABLE, "").replace(/\s+/g, " ").trim();

/** How many units of `text` are shown and no space: the same place in every reading of it. */
const shownUnits = (text: string): number =>
  text.replace(UNPRINTABLE, "").replace(/\s+/g, "").length;

/** `cleaned` up to its first `units` that are no space, and the space after them. */
function cutAfter(cleaned: string, units: number): string {
  let at = 0;
  for (let seen = 0; at < cleaned.length && (seen < units || cleaned[at] === " "); at++) {
    if (cleaned[at] !== " ") seen++;
  }
  return cleaned.slice(0, at);
}

/**
 * A recorded text with characters that will be dropped, up to its first secret. Such a character
 * can split a secret, or stand between it and the word that names it, and nobody can tell which.
 * So each run of them is read as nothing and as a space, in every combination, and a secret in any
 * reading counts. What follows it may be the rest of it, so the text ends there. With more runs
 * than are tried it ends before the word that the first of the others is in.
 */
function toFirstSecret(recorded: string): string {
  const cleaned = collapse(recorded);
  const runs = Array.from(recorded.matchAll(UNPRINTABLE_RUN));
  const tried = Math.min(RUNS_MAX, Math.floor(Math.log2(READ_MAX / recorded.length)));
  const over = runs[Math.max(0, tried)];
  const text = recorded.slice(0, over?.index);
  let combined = [""];
  let from = 0;
  for (const { 0: run, index } of runs.slice(0, Math.max(0, tried))) {
    const part = text.slice(from, index);
    combined = combined.flatMap((so) => [`${so}${part}`, `${so}${part} `]);
    from = index + run.length;
  }
  const rest = text.slice(from);
  const readings = [
    recorded,
    cleaned,
    recorded.replace(UNPRINTABLE_RUN, " ").replace(/\s+/g, " "),
    ...combined.map((so) => `${so}${rest}`.replace(/\s+/g, " ")),
  ];

  let end = over === undefined ? Number.POSITIVE_INFINITY : 0;
  if (over !== undefined) end = shownUnits(text.slice(0, Math.max(0, text.search(LAST_WORD))));
  let kind: MaskKind | undefined;
  const found = (at: number, what: MaskKind) => {
    if (at < end) [end, kind] = [at, what];
  };
  // What was masked before has its rest in here too.
  const before = MASK.exec(cleaned);
  if (before !== null) found(shownUnits(cleaned.slice(0, before.index)), before[1] as MaskKind);
  for (const reading of readings) {
    const [first] = redactText(reading).spans;
    if (first !== undefined) found(shownUnits(reading.slice(0, first.start)), first.kind);
  }
  if (end === Number.POSITIVE_INFINITY) return cleaned;
  const shown = cutAfter(cleaned, end);
  if (kind !== undefined) return `${shown}${maskMarker(kind)}…`;
  return shown === "" ? "" : `${shown.trimEnd()}…`;
}

/** Masked again after the characters are dropped and the spaces made one. */
const clean = (text: string): string =>
  mask(text.search(UNPRINTABLE) === -1 ? collapse(mask(text)) : toFirstSecret(text));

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
