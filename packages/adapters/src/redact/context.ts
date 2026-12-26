import { isHighEntropyToken, isSensitiveName, KEY_QUALIFIERS, type MaskKind } from "./rules.ts";
import { type RedactedText, redactText } from "./text.ts";

const MAX_CODE_POINTS = 96;
// Pieces of a wrapped token to join, and the longest one looked at.
const MAX_WRAPS = 8;
const MAX_PIECE = 512;
// Between two pieces of one token: line breaks, quotes and what joins or lists strings.
const WRAP = /[\s\u0085"'`\\+,;()[\]]+/u;
const ATTACHED_MASK = /[^\s(]\[REDACTED:|\[REDACTED:[a-z-]+\](?![,.;:!?)]*(?:\s|…?$))/u;
const LINE_BREAK = /[\r\n\v\f\u0085\u2028\u2029]/u;
const UNSAFE = /[\p{Cs}\uFFFD]/u;
const CONTROLS = /[\p{Cc}\p{Bidi_Control}]/gu;
const EMBEDDED_CONTROLS =
  /[^\s\p{Cc}\p{Bidi_Control}][[\p{Cc}\p{Bidi_Control}]--[\t\r\n\v\f\u0085]]+[^\s\p{Cc}\p{Bidi_Control}]/v;
const HIDDEN_BOUNDARY =
  /[[\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zs}\u2800]--[ \p{Bidi_Control}]]/v;
const NON_ASCII_EMOJI = /(?=\P{ASCII})\p{RGI_Emoji}/gv;
const AMBIGUOUS_TAB = /\S *\t[ \t]*\S/u;

/** Tokens whose whole extent the format fixes. Any other match may leave part of a value behind. */
const FIXED_FORMATS: ReadonlySet<MaskKind> = new Set([
  "private-key",
  "anthropic-key",
  "openai-key",
  "github-token",
  "aws-access-key",
  "slack-token",
  "stripe-key",
  "jwt",
]);

// Continued lines, quotes, escapes and empty expansions can split a name or flag that the shell joins again.
const QUOTING = /\\\r?\n|["'`\\]|\$\{[^{}\s]{0,64}\}|\$[@*]|\$\(\)/g;
// The end of one string and the start of the next, with what joins or lists them.
const BETWEEN_STRINGS = /["'`][\s\u0085\\+,;.&()[\]]*["'`]/gu;

/** The different readings of a line that a shell or a program could make by joining its pieces. */
const readings = (line: string): string[] => [
  ...new Set([
    line,
    line.replace(QUOTING, ""),
    line.replace(BETWEEN_STRINGS, "").replace(QUOTING, ""),
  ]),
];

// Each expression is bounded or cannot restart inside its own match, so a long line stays linear.
const CREDENTIAL_USE: readonly RegExp[] = [
  // Flags that carry a user and password, or only a password.
  /(?:^|[^A-Za-z0-9])(?:-[uU]|--(?:proxy-)?user)/u,
  /(?:^|[^A-Za-z0-9])-a[\s=]{0,8}[^\s:/]{1,128}:\S/u,
  /(?:^|[^A-Za-z0-9])--?(?:pass(?:in|out)?|pwd?|storepass|keypass|auth|cookie|from-literal|[a-z]{0,32}-?stdin)(?![A-Za-z])/u,
  // Any longer flag that starts with the word, such as `--passphrase-fd`.
  /(?:^|[^A-Za-z0-9])--?pass(?:word|wd|phrase|code)/iu,
  // An SQL account statement.
  /\bidentified\s+(?:by|with)\b/iu,
  // Short password labels that are not sensitive names on their own.
  /(?<![A-Za-z$])(?:(?:pw|pwd|pass)=|(?:pw|pwd):)/iu,
  // Programs, commands and files that take a password with no flag that names one.
  /sqlplus|masterauth|chpasswd|mkpasswd|openssl +passwd|xfreerdp|securestring|\bnet +use\b|\bsecrets? +(?:set|put)\b/iu,
  // A Redis login. Lowercase `auth` is an ordinary word without the program.
  /(?<![A-Za-z])AUTH\s+\S/u,
  /redis-cli(?![A-Za-z])[^\n]{0,256}\sauth\s/iu,
  // A basic header without its name. `hasBasicPair` finds the ones made of letters alone.
  /(?<![A-Za-z])basic\s+(?=[A-Za-z0-9+/]{0,512}?[0-9+=])[A-Za-z0-9+/=]{8}/iu,
  // A URL whose authority has something other than a port after a colon.
  /:\/\/[^\s/@:[]*:(?![0-9]{1,5}(?![^\s/?#)\]>.,;"'`]))/u,
];
const CREDENTIAL_PROGRAM =
  /mysql|mariadb|sshpass|(?:curl|wget|login|redis-cli|mongo[a-z]{0,12}|sqlcmd|bcp|useradd|usermod|rdesktop|htpasswd|smbclient|ldap[a-z]{0,12}|keytool|zip|7z[a-z]?|rar|openssl|ssh-keygen|sudo)(?![A-Za-z0-9])/iu;
const ANY_FLAG = /(?:^|[^A-Za-z0-9])-[A-Za-z-]/u;

// A name and any assignment after it.
const NAMED = /([A-Za-z_][A-Za-z0-9_.-]*)((?:\[[^\]\s]{0,32}\])?\]?\s*[+?]?[=:])?/gu;
// The redactor masks the whole block, so its heading is not a mention.
const PRIVATE_KEY_HEADER = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/gu;
// The redactor's own marker. Its name is not a mention either.
const MARKER = /\[REDACTED:[a-z-]{1,32}\]/gu;
// The redactor masks the whole token, so the `pat` in it is not a mention.
const GITHUB_PAT = /(?<![A-Za-z0-9_])github_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59}(?![A-Za-z0-9_])/gu;
// A known token's first letters with no complete token: the rest may be anywhere below.
const TOKEN_START =
  /(?<![A-Za-z0-9])(?:gh[pousr]_|github_pat_|sk-(?!learn)|[srp]k_(?:live|test)_|(?:xox[a-z]|xapp)-|eyJ[A-Za-z0-9]|(?:AKIA|ASIA|ABIA|ACCA)(?![a-z]))/u;
// Two capitals and a small letter start a new word, as in `DBToken`.
const CAMEL_CASE = /(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/gu;
const KEY_KINDS = [
  ...KEY_QUALIFIERS,
  ..."activation admin decryption deploy gpg pgp recovery refresh reset root session ssh".split(
    " ",
  ),
];
const CODE_KINDS =
  "access activation auth authentication backup confirmation fa login mfa pairing recovery reset security sms time totp unlock verification";
// What names a credential, however its words are joined: `passcode`, `Pass-code`, or `API` and
// `key` on two lines. Plain `tokens` is usually a count, and a bare key or code is no secret.
const CREDENTIAL_NAME = new RegExp(
  [
    "pass[\\s\\u0085_-]*(?:word|wd|phrase|code)|secret|credential|api[ _-]?key|token(?!s|i[sz])",
    "(?<![a-z])(?:authorization|bearer|otp|pat)s?(?![a-z])",
    `(?<![a-z])(?:${KEY_KINDS.join("|")})[^a-z]*(?:keys?|tokens)(?![a-z])`,
    `(?<![a-z])(?:${CODE_KINDS.replaceAll(" ", "|")})[^a-z]*codes?(?![a-z])`,
  ].join("|"),
  "iu",
);
// `requirepass`, `SSHPASS`, `dbpass`, and not the ordinary words that end the same way.
const JOINED_PASS =
  /(?<!(?:^|[^A-Za-z])(?:by|com|encom|over|sur|tres|under))(?<=[A-Za-z0-9])pass$/iu;
// A `value:` field or a continued command can be explained by a later line.
const VALUE_FIELD = /(?<![A-Za-z])value["'`]?\s*[:=]/iu;
// Any pipe counts: a comment or an open group can follow it on the same line.
const CONTINUATION = /\||[\\&]$/u;

// A run of token characters, up to the longest one the redactor judges by its randomness.
const TOKEN_RUN = /[A-Za-z0-9+/=_-]{20,256}/gu;

/** A random-looking run. The redactor's own scan judges each side of an inner `=` alone. */
const hasOpaqueRun = (line: string): boolean =>
  (line.match(TOKEN_RUN) ?? []).some(isHighEntropyToken);

/**
 * True when a text names a credential. The name of a feature, such as `password reset`, counts too:
 * its code or link can stand anywhere in the text and be spelled in any way. So does any joining
 * of the words, such as `password-reset` or `API` and `key` on two lines.
 */
function mentionsCredential(value: string): boolean {
  const text = value.replace(PRIVATE_KEY_HEADER, " ").replace(MARKER, " ").replace(GITHUB_PAT, " ");
  if (CREDENTIAL_NAME.test(text) || CREDENTIAL_NAME.test(text.replace(CAMEL_CASE, " ")))
    return true;
  for (const [, name = "", assigned] of text.matchAll(NAMED)) {
    if (assigned && /(?:cookie|(?:^|[_-])auth)$/iu.test(name)) return true;
    // The lookbehind keeps a long run from being tried again at each of its characters.
    const word = name.replace(/(?<![._-])[._-]+$/u, "");
    if (isSensitiveName(word) || /[a-z]_keys$/iu.test(word) || JOINED_PASS.test(word)) return true;
  }
  return false;
}

/** A basic header value decodes to `user:password`. `basic authentication` does not. */
function hasBasicPair(line: string): boolean {
  for (const [, value = ""] of line.matchAll(/(?<![A-Za-z])basic\s+(?=([A-Za-z0-9+/]{4,}))/giu)) {
    try {
      // Two characters hold a byte, so a value cut short still shows its separator.
      if (atob(value.slice(0, value.length - (value.length % 4 === 1 ? 1 : 0))).includes(":"))
        return true;
    } catch {
      // Not base64.
    }
  }
  return false;
}

/** A word such as `user:password@host`, with or without a URL scheme. */
function hasUserInfo(line: string): boolean {
  return line.split(/\s+/u).some((word) => {
    const colon = word.indexOf(":");
    return colon !== -1 && word.lastIndexOf("@") > colon + 1;
  });
}

/**
 * True when a line may pass a credential. The line is then omitted, not parsed: shells allow too
 * many spellings of one argument to prove that a mask covers all of it.
 */
function mayPassCredential(first: string): boolean {
  // ANSI-C and translated quoting can spell any character.
  if (first.includes("$'") || first.includes('$"')) return true;
  return readings(first).some(
    (line) =>
      CREDENTIAL_USE.some((pattern) => pattern.test(line)) ||
      (CREDENTIAL_PROGRAM.test(line) && ANY_FLAG.test(line)) ||
      hasUserInfo(line) ||
      hasBasicPair(line) ||
      mentionsCredential(line),
  );
}

/** True when a character could hide or create a credential boundary. */
export function hasAmbiguousContextText(value: string): boolean {
  return (
    EMBEDDED_CONTROLS.test(value) ||
    AMBIGUOUS_TAB.test(value) ||
    (HIDDEN_BOUNDARY.test(value) && HIDDEN_BOUNDARY.test(value.replace(NON_ASCII_EMOJI, "")))
  );
}

function maskAtBoundary(masked: RedactedText, boundary: number) {
  // Keep a complete mask when it crosses the original first-line boundary.
  const last = masked.spans.findLast((span) => span.start < boundary);
  const end = last === undefined ? boundary : last.maskedEnd + Math.max(0, boundary - last.end);
  return masked.text.slice(0, end);
}

function normalizeControls(value: string): string {
  return value.replaceAll("\t", " ").replace(CONTROLS, "");
}

const mayShowToken = (text: string): boolean =>
  readings(text).some(
    (line) => TOKEN_START.test(line) || hasOpaqueRun(line) || redactText(line).spans.length > 0,
  );

/** `text` with an ellipsis, less any last words that no longer read as harmless without the rest. */
function clipWords(text: string): string | undefined {
  let kept = text.trimEnd();
  while (kept !== "") {
    const line = `${kept}…`;
    // The clip can also split an emoji and leave a hidden joiner.
    if (!mayPassCredential(line) && !mayShowToken(line) && !hasAmbiguousContextText(line)) {
      return line;
    }
    kept = kept.slice(0, Math.max(0, kept.lastIndexOf(" "))).trimEnd();
  }
  return undefined;
}

/** An optional local excerpt: the first line, or nothing when it may pass a credential. */
export function localLine(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const lineBreak = value.search(LINE_BREAK);
  const boundary = lineBreak === -1 ? value.length : lineBreak;
  const first = value.slice(0, boundary);
  // A later line can supply a sensitive name for a value on the first line.
  if (UNSAFE.test(first) || first.trim() === "" || hasAmbiguousContextText(value)) {
    return undefined;
  }
  const plain = normalizeControls(first);
  const explainedLater =
    boundary < value.length &&
    (VALUE_FIELD.test(plain) ||
      CONTINUATION.test(plain.trimEnd()) ||
      // The whole text, because a name or a command can go on from the first line to the next.
      mayPassCredential(value));
  if (explainedLater || mayPassCredential(plain)) return undefined;

  // Give the redactor a recognized line break without moving the original boundary.
  const redacted = redactText(value.replaceAll("\u0085", "\n"));
  if (redacted.spans.some(({ start, kind }) => start < boundary && !FIXED_FORMATS.has(kind))) {
    return undefined;
  }
  // A token wrapped onto later lines may be recognized only once its pieces are joined. One
  // already masked up to the end of the line shows nothing.
  const pieces = (text: string) =>
    text
      .replace(BETWEEN_STRINGS, "")
      .split(WRAP)
      .filter((piece) => /[^.&]/u.test(piece));
  let joined = pieces(first).at(-1)?.slice(-MAX_PIECE) ?? "";
  const from = first.lastIndexOf(joined);
  const masked =
    from !== -1 &&
    redacted.spans.some(
      // A token cannot go on after a question or exclamation mark.
      (span) =>
        span.start <= from &&
        span.end > from &&
        /^[?!]*$/u.test(first.slice(span.end, from + joined.length)),
    );
  const later = value.slice(boundary, boundary + MAX_PIECE * MAX_WRAPS);
  for (const next of masked ? [] : pieces(later).slice(0, MAX_WRAPS)) {
    const held = joined.length;
    joined += next.slice(0, MAX_PIECE);
    if (hasOpaqueRun(joined) || redactText(joined).spans.some((span) => span.start < held)) {
      return undefined;
    }
  }
  // A token split by controls or quoting is found only once they are gone.
  const text = normalizeControls(maskAtBoundary(redacted, boundary)).trim();
  // A mask with anything attached may cover only the start or end of what the shell would join.
  if (ATTACHED_MASK.test(text)) return undefined;
  if (text === "" || mayShowToken(text)) return undefined;
  let points = 0;
  let offset = 0;
  let clipAt = 0;
  for (const point of text) {
    if (points === MAX_CODE_POINTS) {
      // Half a mask would no longer read as one, so the clip moves in front of it.
      const cut = [...text.matchAll(MARKER)].find(
        ({ index, 0: mask }) => index < clipAt && index + mask.length > clipAt,
      );
      return clipWords(text.slice(0, cut?.index ?? clipAt));
    }
    clipAt = offset;
    offset += point.length;
    points += 1;
  }
  return text;
}
