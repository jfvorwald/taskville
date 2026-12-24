import {
  isHighEntropyToken,
  isPlaceholder,
  isSensitiveName,
  isWholeMarker,
  looksLikeCredential,
  type MaskKind,
  maskMarker,
  PRIORITY,
  referenceLength,
} from "./rules.ts";

/**
 * One masked region. Offsets are UTF-16 code units (JavaScript string indices),
 * half-open. `start`/`end` locate the secret in the original input, so a viewer
 * holding the unredacted in-memory copy can reveal it; `maskedStart`/`maskedEnd`
 * locate its marker in the masked text. Spans are sorted and never overlap.
 */
export interface MaskSpan {
  kind: MaskKind;
  start: number;
  end: number;
  maskedStart: number;
  maskedEnd: number;
}

export interface RedactedText {
  text: string;
  spans: MaskSpan[];
}

interface Candidate {
  start: number;
  end: number;
  kind: MaskKind;
}

// Token formats. Each pattern starts with a lookbehind so a match can only begin
// at the start of a token, never inside one. That keeps every scan linear: a long
// run of token characters is tried from its first character only. A known prefix may
// follow `_` (`mcp__server__ghp_...`, `MY_TOKEN_sk-...`, M2.14): those patterns either
// stop at `_` or consume the whole run greedily, so a start after `_` still scans each
// character a bounded number of times. The JWT pattern keeps `_` in its lookbehind,
// because its body must reach a `.`, and a run of `_eyJ` with no dot would be rescanned
// from every start; a JWT after a hyphen is found by findDashedJwts instead (M7.12). A hyphen
// is allowed before the other prefixes (`x-sk-ant-...`): their bodies consume the whole run
// greedily, so a start after a hyphen is not tried again.
const TOKEN_PATTERNS: ReadonlyArray<{
  kind: MaskKind;
  pattern: RegExp;
  group?: number;
  /** Extra evidence the match must show, for patterns that also match prose. */
  accept?: (match: RegExpMatchArray) => boolean;
}> = [
  { kind: "anthropic-key", pattern: /(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{20,}/dg },
  {
    // The digit is checked after the match rather than with a lookahead: the greedy body
    // consumes the whole run, so a digit-free run is scanned once, not once per `_sk-` in it.
    kind: "openai-key",
    pattern: /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/dg,
    accept: (match) => /[0-9]/.test(match[0].slice(3)),
  },
  { kind: "github-token", pattern: /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{36,}/dg },
  { kind: "github-token", pattern: /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{22,}/dg },
  {
    kind: "aws-access-key",
    pattern: /(?<![A-Za-z0-9+/])(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}(?![A-Za-z0-9])/dg,
  },
  { kind: "slack-token", pattern: /(?<![A-Za-z0-9])(?:xox[abposre]|xapp)-[A-Za-z0-9-]{10,}/dg },
  { kind: "stripe-key", pattern: /(?<![A-Za-z0-9])(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/dg },
  {
    kind: "jwt",
    pattern: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/dg,
  },
  {
    kind: "url-password",
    pattern: /(?<![A-Za-z0-9+.-])[A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/[^\s/?#@:]*:([^\s/?#@]+)@/dg,
    group: 1,
  },
  {
    kind: "bearer-token",
    pattern: /(?<![A-Za-z0-9])bearer[ \t]+([A-Za-z0-9._~+/-]{16,}=*)/dgi,
    group: 1,
  },
  {
    kind: "basic-auth",
    pattern: /(?<![A-Za-z0-9])authorization:[ \t]*basic[ \t]+([A-Za-z0-9+/]{8,}={0,2})/dgi,
    group: 1,
  },
  {
    // Any scheme (`Token`, `ApiKey`, `Negotiate`, `SSWS`, ...) in a header or
    // assignment, including `Proxy-Authorization`. Listed after the basic pattern so
    // a Basic credential keeps its own kind when the two overlap.
    kind: "bearer-token",
    pattern:
      /(?<![A-Za-z0-9_])authorization["']?[ \t]*[:=][ \t]*["']?([A-Za-z][A-Za-z0-9._-]{0,31})[ \t]+([A-Za-z0-9._~+/=:-]{8,})/dgi,
    group: 2,
    accept: isSchemeCredential,
  },
];

// Authorization schemes in use by HTTP APIs. After one of these, any run of 8+
// credential characters is masked, letters-only included.
const AUTH_SCHEMES = new Set([
  "aws4-hmac-sha256",
  "apikey",
  "api-key",
  "api_key",
  "basic",
  "bearer",
  "digest",
  "dpop",
  "gssapi",
  "hawk",
  "kerberos",
  "mac",
  "negotiate",
  "ntlm",
  "oauth",
  "sso-key",
  "ssws",
  "token",
]);

/**
 * Evidence that the word after `Authorization:` and a scheme is a credential and
 * not prose (`Authorization: handled internally`): a known scheme, or a value
 * with a digit, or 16+ characters with both upper and lower case.
 */
function isSchemeCredential(match: RegExpMatchArray): boolean {
  if (AUTH_SCHEMES.has((match[1] ?? "").toLowerCase())) return true;
  const value = match[2] ?? "";
  return /[0-9]/.test(value) || (value.length >= 16 && /[a-z]/.test(value) && /[A-Z]/.test(value));
}

const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;
const PEM_END = /-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;

// `name=`, `name = `, `name: `, `"name": `, `'name': `. Only the name and separator
// are matched; the value is read by hand so a value that is not masked can still
// contain assignments that are (for example `URL=https://x/?token=...`).
const ASSIGNMENT =
  /(?<![A-Za-z0-9_.$-])(["']?)([A-Za-z_][A-Za-z0-9_.-]{0,99})\1([ \t]*)(=(?![=>~])|:(?![:/]))([ \t]*)/g;

// A standalone run of base64 or base64url characters (with at most two trailing
// "=" pads, so `NAME=value` is never one run), judged by isHighEntropyToken.
// The lookarounds pin it to a whole run, so a run is tried from its first character
// only and one longer than 256 fails after a bounded backtrack.
const STANDALONE = /(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/_-]{20,256}={0,2}(?![A-Za-z0-9+/=_-])/g;

// `--name=value` and `--name value` command-line flags.
const FLAG = /(?<![A-Za-z0-9_-])--([A-Za-z][A-Za-z0-9-]{0,63})(=|[ \t]+)/g;

// `Authorization: <scheme> name=value, name="value", ...`: Digest, AWS SigV4, OAuth
// 1.0 and other parameterized schemes, whose credential sits in a later parameter.
// The rest of the line is masked rather than parsed, so no quoting, escaping, or
// spacing inside the list can end the mask early. The character after `=` must
// start a value, so a token68 credential with `=` padding (`Basic dXNlcjpw==`) is
// not taken for a parameter list. An empty or space-led quoted value (`a="",` or
// `a=" x",`) counts when a comma follows it, since a closing shell quote does not.
const AUTH_PARAMS =
  /(?<![A-Za-z0-9_])authorization["']?[ \t]*[:=][ \t]*["']?[A-Za-z][A-Za-z0-9._-]{0,31}[ \t]+(?=[A-Za-z0-9_.-]{1,64}[ \t]*=[ \t]*(?:\\?"(?![\s"]|$)|\\?"(?:[^"\\\r\n]|\\.){0,256}?\\?"[ \t]*,|[A-Za-z0-9_.~+/-]))/gi;

// curl's `-u user:password` (also attached, `-uuser:password`), `--user user:password`,
// `--user=user:password`, and the proxy forms `-U` and `--proxy-user`.
const USER_FLAG = /(?<![A-Za-z0-9_-])(?:-[uU][ \t]*|--(?:proxy-)?user(?:=|[ \t]+))/g;

// The colon that ends the user name is looked for only this far, so a long run
// after a flag costs a bounded scan per match.
const MAX_USER = 128;

// Commands whose short `-p` flag carries a password. Everywhere else `-p` is a port or
// publish flag (`ssh -p 2222`, `docker run -p 8080:80`, `psql -p 5432`), so the rule is
// tied to these commands and nothing else. Group 1 is `mysql` or `mysqldump`, 2 is
// `sshpass`, 3 is a container or registry CLI (`docker`, `docker.exe`, `podman`, `nerdctl`, `finch`,
// `helm`, `oras`, `skopeo`, `crane`, `buildah`), which counts only when the same command has a whole
// `login` word after it (see scanLoginSegment). A path in front (`/usr/bin/mysql`) is fine.
const PASSWORD_COMMAND =
  /(?<![A-Za-z0-9_.-])(?:(mysqldump|mysql)|(sshpass)|(docker\.exe|docker|podman|nerdctl|finch|helm|oras|skopeo|crane|buildah))(?![A-Za-z0-9_-]|\.[A-Za-z0-9])/g;
const SHELLS = new Set(["sh", "bash", "dash", "ash", "ksh", "zsh", "fish"]);
const MAX_SCRIPT_DEPTH = 8;
const MAX_WRAPPER_PREFIX = 4096;
const SSH_OPERAND_OPTIONS = "BbcDEeFIiJLlmOoPpQRSWw";

// A `{"name": "DB_PASSWORD", "value": "..."}` pair (Kubernetes env, the GitHub API, AWS
// tags, `docker inspect`) written as text, in either property order and across lines.
// PAIR_NAME finds the name (group 3); the value is read by hand.
const PAIR_NAME = /(["'])(?:name|key)\1\s*:\s*(["'])([A-Za-z_][A-Za-z0-9_.-]{0,99})\2/gi;
const VALUE_KEY_AFTER = /\s*,\s*(["'])value\1\s*:\s*/iy;
const VALUE_KEY = /(["'])value\1\s*:\s*/gi;

// Work allowed for reading values that come before their name, in characters scanned per
// call. A `"value":` only counts once the name that follows is known to be sensitive, but
// each one in front of it is tried; past this budget the text up to the name is masked
// instead, so a crafted run costs bounded time and never leaves a value readable.
const PAIR_SCAN_BUDGET = 500_000;

/** Masks secret-looking values in a string. Deterministic and idempotent. */
export const redactText = Object.assign(
  (input: string): RedactedText => scanText(input, "current"),
  { matchesEarlierBashField },
);

function scanText(input: string, rules: "current" | "earlier"): RedactedText {
  const candidates: Candidate[] = [];
  findPrivateKeys(input, candidates);
  findTokens(input, candidates);
  findDashedJwts(input, candidates);
  const ends = valueEnds(input);
  findAssignments(input, ends, candidates);
  if (rules === "earlier") {
    findFlags(input, ends, candidates);
    findEarlierPasswordFlags(input, candidates);
  } else {
    // The current command scan reads long flags at their own quoting level.
    findPasswordFlags(input, candidates);
  }
  findNameValuePairs(input, ends, candidates);
  findObjectPairs(input, ends, candidates);
  findAuthParams(input, candidates);
  findUserFlags(input, candidates, rules === "earlier" ? earlierShellWordEnd : shellWordEnd);
  findStandaloneTokens(input, candidates);
  return applyMasks(input, merge(candidates));
}

// Replay reuses the other redaction rules from a272589d. Keep this password pass
// separate so later changes to option recognition cannot rewrite the comparison.
const EARLIER_PASSWORD_COMMAND =
  /(?<![A-Za-z0-9_.-])(?:(mysqldump|mysql)|(sshpass)|(docker\.exe|docker|podman|nerdctl|finch|helm|oras|skopeo|crane|buildah))(?![A-Za-z0-9_-]|\.[A-Za-z0-9])/g;

/** Compares a Bash field as mapped and normalized at a272589d. */
function matchesEarlierBashField(
  input: unknown,
  expected: string | undefined,
  max: number,
  stripControls: (text: string) => string,
  firstLine = false,
): boolean {
  if (typeof input !== "string" || input === "") return expected === undefined;

  // Hooks already have a byte limit. A later line can affect masks on the first,
  // so scan the full admitted field before clipping or selecting a line.
  let mapped = clipEarlierBashField(scanText(input.toWellFormed(), "earlier").text, max);
  if (firstLine) {
    const line = mapped.split(/\r?\n/, 1)[0] ?? "";
    if (line === "") return expected === undefined;
    mapped = clipEarlierBashField(scanText(line, "earlier").text, max);
  }

  // Ingest stripped controls and ran the JSON string redactor after mapping.
  const stripped = stripControls(mapped);
  const normalized = scanText(stripped, "earlier");
  const text =
    normalized.spans.length === 0 && isHighEntropyToken(stripped)
      ? maskMarker("high-entropy")
      : normalized.text;
  return text === expected;
}

function clipEarlierBashField(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = 0;
  for (let count = 0; count < max && end < text.length; count++) {
    end += (text.codePointAt(end) ?? 0) > 0xffff ? 2 : 1;
  }
  return text.slice(0, end);
}

// The shared cursor skipped executable names consumed by sshpass and by MySQL.
// Registry login also scanned with quotes ignored, using independent cursors.
function findEarlierPasswordFlags(input: string, out: Candidate[]): void {
  let scannedUntil = 0;
  let dockerUntil = 0;
  let flatUntil = 0;
  for (const match of input.matchAll(EARLIER_PASSWORD_COMMAND)) {
    if (match[3] !== undefined) {
      // Its own high-water mark: `docker exec db mysql -pSECRET` must still reach the mysql rule.
      if (match.index >= dockerUntil) {
        dockerUntil = scanEarlierLoginSegment(input, match.index + match[0].length, out, false);
      }
      // The same segment read with quotes ignored, so a `docker` inside a quoted word
      // (`sh -c 'docker login -p x r'`) is covered by the scan of the one before it.
      if (match.index >= flatUntil) {
        flatUntil = scanEarlierLoginSegment(input, match.index + match[0].length, out, true);
      }
      continue;
    }
    if (match.index < scannedUntil) continue;
    const sshpass = match[2] !== undefined;
    let at = match.index + match[0].length;
    for (;;) {
      at = skipBlanks(input, at);
      const end = earlierShellWordEnd(input, at);
      if (end === at) break; // newline, `;`, `&`, `|`, a backtick, or the end of the text
      scannedUntil = end;
      if (input.charAt(at) !== "-") {
        if (sshpass) break; // the command sshpass runs: its own flags are not ours
        at = end;
        continue;
      }
      const flag = input.charAt(at + 1);
      if (flag === "p" && end - at > 2) {
        pushEarlierPassword(input, at + 2, end, out);
      } else if (flag === "p" && end - at === 2 && sshpass) {
        const start = skipBlanks(input, end);
        const valueEnd = earlierShellWordEnd(input, start);
        pushEarlierPassword(input, start, valueEnd, out);
        scannedUntil = Math.max(scannedUntil, valueEnd);
        at = Math.max(end, valueEnd);
        continue;
      } else if (sshpass && end - at === 2 && (flag === "f" || flag === "d" || flag === "P")) {
        // sshpass -f FILE, -d FD, -P PROMPT: the next word belongs to the option.
        const start = skipBlanks(input, end);
        at = Math.max(end, earlierShellWordEnd(input, start));
        scannedUntil = Math.max(scannedUntil, at);
        continue;
      }
      at = end;
    }
  }
}

function scanEarlierLoginSegment(
  input: string,
  from: number,
  out: Candidate[],
  flat: boolean,
): number {
  const found: Candidate[] = [];
  let login = false;
  let at = from;
  for (;;) {
    at = skipBlanks(input, at);
    const end = earlierShellWordEnd(input, at, flat);
    if (end === at) break;
    if (isPlainWord(input, at, end, "login")) {
      login = true;
    } else if (input.charAt(at) === "-") {
      const attached = input.startsWith("-p", at) && end - at > 2;
      const spaced =
        (input.startsWith("-p", at) && end - at === 2) ||
        (input.startsWith("--password", at) && end - at === 10);
      if (attached) {
        pushEarlierPassword(input, at + 2, end, found);
      } else if (input.startsWith("--password=", at)) {
        pushEarlierPassword(input, at + 11, end, found);
      } else if (spaced) {
        const start = skipBlanks(input, end);
        const valueEnd = earlierShellWordEnd(input, start);
        pushEarlierPassword(input, start, valueEnd, found);
        at = Math.max(end, valueEnd);
        continue;
      }
    }
    at = end;
  }
  if (login) for (const c of found) out.push(c);
  return at;
}

function earlierShellWordEnd(input: string, at: number, flat = false): number {
  let i = at;
  while (i < input.length) {
    const ch = input.charAt(i);
    if (!flat && (ch === '"' || ch === "'")) {
      const close = quotedEnd(input, i + 1, ch);
      if (input.charAt(close) !== ch) return close;
      i = close + 1;
      continue;
    }
    const ref = referenceLength(input, i);
    if (ref > 0) {
      i += ref;
      continue;
    }
    // A backslash outside quotes escapes the next character: `pa\ ss` is one word, and a
    // backslash before a line break continues the word on the next line.
    if (ch === "\\") {
      i += input.startsWith("\r\n", i + 1) ? 3 : 2;
      continue;
    }
    if (flat && (ch === '"' || ch === "'")) {
      i += 1;
      continue;
    }
    if (UNQUOTED_STOP.has(ch) || /\s/.test(ch)) return i;
    i += 1;
  }
  return Math.min(i, input.length);
}

function pushEarlierPassword(input: string, from: number, to: number, out: Candidate[]): void {
  let start = from;
  let end = to;
  const closeEnd = escapedQuoteEnd(input, start, from + MAX_USER);
  if (closeEnd > start) {
    // `\"hunter 2\"` inside a double-quoted `sh -c` word: mask what is between the escaped quotes.
    start += 2;
    end = closeEnd - 2;
    if (!isPlaceholder(input, start, end)) out.push({ start, end, kind: "sensitive-value" });
    return;
  }
  const first = input.charAt(start);
  if (
    (first === '"' || first === "'") &&
    end - start >= 2 &&
    quotedEnd(input, start + 1, first) === end - 1
  ) {
    start += 1;
    end -= 1;
  }
  if (!isPlaceholder(input, start, end)) out.push({ start, end, kind: "sensitive-value" });
}

function findPrivateKeys(input: string, out: Candidate[]): void {
  PEM_BEGIN.lastIndex = 0;
  for (let begin = PEM_BEGIN.exec(input); begin !== null; begin = PEM_BEGIN.exec(input)) {
    PEM_END.lastIndex = PEM_BEGIN.lastIndex;
    const end = PEM_END.exec(input);
    // A block cut off before its END line is masked to the end of the text.
    const stop = end === null ? input.length : end.index + end[0].length;
    out.push({ start: begin.index, end: stop, kind: "private-key" });
    PEM_BEGIN.lastIndex = stop;
  }
}

function findTokens(input: string, out: Candidate[]): void {
  for (const { kind, pattern, group, accept } of TOKEN_PATTERNS) {
    for (const match of input.matchAll(pattern)) {
      const [start, end] = match.indices?.[group ?? 0] ?? [match.index, match.index];
      if (end <= start || isWholeMarker(input, start, end)) continue;
      if (accept !== undefined && !accept(match)) continue;
      out.push({ start, end, kind });
    }
  }
}

// An `eyJ` right after a hyphen (`x-eyJ...`). The pattern above cannot start there, because a
// run of `-eyJ` with no dot would be rescanned from every start; this walk reads each
// run once, and only the first such start in a run can match (its body is the longest).
const DASHED_EYJ = /(?<=-)eyJ/g;

function tokenRunEnd(input: string, from: number): number {
  let i = from;
  while (/[A-Za-z0-9_-]/.test(input.charAt(i))) i++;
  return i;
}

function findDashedJwts(input: string, out: Candidate[]): void {
  let runEnd = 0;
  for (const match of input.matchAll(DASHED_EYJ)) {
    if (match.index < runEnd) continue;
    const first = tokenRunEnd(input, match.index + 3);
    runEnd = first;
    if (input.charAt(first) !== "." || first - (match.index + 3) < 5) continue;
    if (!input.startsWith("eyJ", first + 1)) continue;
    const second = tokenRunEnd(input, first + 4);
    if (input.charAt(second) !== "." || second - (first + 4) < 5) continue;
    out.push({ start: match.index, end: tokenRunEnd(input, second + 1), kind: "jwt" });
  }
}

function findStandaloneTokens(input: string, out: Candidate[]): void {
  for (const match of input.matchAll(STANDALONE)) {
    if (isHighEntropyToken(match[0])) {
      out.push({ start: match.index, end: match.index + match[0].length, kind: "high-entropy" });
    }
  }
}

// Where an unquoted value ends: whitespace, a quote, or a shell command separator.
// Brackets and commas do not end it, so `PASSWORD=abc]def` masks the whole word;
// the looser assignment forms stop at the first comma or bracket instead (see classify).
const UNQUOTED_STOP = new Set([..." \t\r\n\f\v\"'`;&|"]);

const SYNTAX_STOP = new Set([...",)}]>"]);

interface Ends {
  /** For each index, where an unquoted value starting there ends. */
  word: Int32Array;
  /** For each index, the next comma or closing bracket (or the text length). */
  syntax: Int32Array;
}

/** Precomputes both end tables in one backward pass, so reading any value is O(1). */
function valueEnds(input: string): Ends {
  const n = input.length;
  const word = new Int32Array(n + 1);
  const syntax = new Int32Array(n + 1);
  word[n] = n;
  syntax[n] = n;
  for (let i = n - 1; i >= 0; i--) {
    const ch = input.charAt(i);
    word[i] = UNQUOTED_STOP.has(ch) || /\s/.test(ch) ? i : (word[i + 1] ?? i);
    syntax[i] = SYNTAX_STOP.has(ch) ? i : (syntax[i + 1] ?? i);
  }
  return { word, syntax };
}

interface Value {
  start: number;
  end: number;
  /** Where the value ends in loose (code-like) forms: also at a comma or closing bracket. */
  looseEnd: number;
  quoted: boolean;
}

/** Reads the value at `at`: a quoted string up to its closing quote or line end, or an unquoted run. */
function readValue(input: string, at: number, ends: Ends): Value {
  const quote = input.charAt(at);
  if (quote === '"' || quote === "'") {
    let i = at + 1;
    while (i < input.length) {
      const ch = input.charAt(i);
      if (ch === quote || ch === "\n" || ch === "\r") break;
      i += ch === "\\" ? 2 : 1;
    }
    const end = Math.min(i, input.length);
    return { start: at + 1, end, looseEnd: end, quoted: true };
  }
  let end = ends.word[at] ?? at;
  // A reference such as `$(cat ~/.pw)` or `${{ secrets.X }}` may contain spaces;
  // the value runs through it and on to the end of the word that follows.
  const ref = referenceLength(input, at);
  if (ref > 0 && at + ref > end) end = ends.word[at + ref] ?? at + ref;
  return { start: at, end, looseEnd: Math.min(end, ends.syntax[at] ?? end), quoted: false };
}

function findAssignments(input: string, ends: Ends, out: Candidate[]): void {
  for (const match of input.matchAll(ASSIGNMENT)) {
    const name = match[2] ?? "";
    const tight = match[3] === "" && match[4] === "=";
    // `NAME= next` assigns an empty value in a shell; the next word is not it.
    if (tight && match[5] !== "") continue;
    const value = readValue(input, match.index + match[0].length, ends);
    // `NAME=value` with no spaces, as in shell and .env files and query strings.
    classify(input, name, value, value.quoted || tight, out);
  }
}

function findFlags(
  input: string,
  ends: Ends | undefined,
  out: Candidate[],
  readFlagValue = readValue,
): void {
  for (const match of input.matchAll(FLAG)) {
    const name = match[1] ?? "";
    if (!isSensitiveName(name)) continue;
    const at = match.index + match[0].length;
    if (input.charAt(at) === "-") continue;
    ends ??= valueEnds(input);
    const value = readFlagValue(input, at, ends);
    classify(input, name, value, value.quoted || match[2] === "=", out);
  }
}

/** Reads a long option left in loose text after the known wrappers were decoded. */
function readCurrentFlagValue(input: string, at: number, ends: Ends): Value {
  if (input.charAt(at) !== "\\" || !/['"]/.test(input.charAt(at + 1))) {
    return readValue(input, at, ends);
  }
  const start = at + 2;
  // Each opener follows a flag delimiter. A search ends by the next opener of
  // the same kind, so even a long line is traversed at most twice by these searches.
  const close = escapedQuoteEnd(input, at, input.length);
  const end = close > at ? close - 2 : (ends.word[start] ?? start);
  return { start, end, looseEnd: end, quoted: true };
}

/**
 * Masks the password in the short `-p` flag of `mysql`, `mysqldump`, `sshpass`, and
 * `docker|podman login`, in the rest of that command (up to a newline, `;`, `&`, or `|`).
 * `mysql` and `mysqldump` read the password only when attached (`-pSECRET`; a bare `-p`
 * prompts, and the next word is the database). `sshpass` and `login` also take `-p SECRET`.
 * `sshpass` options end at the first word that is not one, so `sshpass -p x ssh -p 2222 host`
 * masks `x` and leaves the port. Not masked: no value, or a value that is one complete
 * reference (`-p"$DB_PASS"`, `-p $TOKEN`).
 */
function findPasswordFlags(input: string, out: Candidate[], depth = 0): void {
  let from = 0;
  if (depth < MAX_SCRIPT_DEPTH) {
    for (let next = 0; next < input.length; ) {
      const at = next;
      const end = shellWordEnd(input, at, input.length, true);
      next = Math.max(at + 1, end);
      if (end === at) continue;
      const wrapper = wrapperBasename(input, at, end);
      const start = wrapperScriptStart(input, end, wrapper);
      // A registry client can sit inside an opaque quoted argument to another
      // client. Scan that word separately from the enclosing command's cursor.
      if (
        start === undefined &&
        (!/['"]/.test(input.charAt(at)) ||
          !input
            .slice(at, end)
            .matchAll(PASSWORD_COMMAND)
            .some((match) => match[3] !== undefined))
      ) {
        continue;
      }
      const script = readScriptWord(input, start ?? at, start === undefined ? undefined : wrapper);
      if (!/\s/.test(script.text)) continue;
      if (start !== undefined) {
        scanPasswordSegment(input, from, start, out, depth);
        from = script.end;
      }
      const masks: Candidate[] = [];
      findPasswordFlags(script.text, masks, depth + 1);
      appendScriptMasks(input, script, masks, out);
      next = Math.max(next, script.end);
    }
  }
  scanPasswordSegment(input, from, input.length, out, depth);
}

function appendScriptMasks(
  input: string,
  script: ReturnType<typeof readScriptWord>,
  masks: Candidate[],
  out: Candidate[],
): void {
  for (const mask of masks) {
    // Preserve quote delimiters between fragments joined by the decoded word.
    let first = script.offsets[mask.start];
    if (first === undefined) continue;
    let end = first.end;
    for (let i = mask.start + 1; i < mask.end; i++) {
      const next = script.offsets[i];
      if (next === undefined) break;
      if (next.start !== end) {
        if (!isWholeMarker(input, first.start, end)) {
          out.push({ ...mask, start: first.start, end });
        }
        first = next;
      }
      end = next.end;
    }
    if (!isWholeMarker(input, first.start, end)) {
      out.push({ ...mask, start: first.start, end });
    }
  }
}

function wrapperBasename(input: string, start: number, end: number): string {
  const word = input.slice(start, end);
  if (!/['"\\]/.test(word)) return word.slice(word.lastIndexOf("/") + 1);
  let name = "";
  for (const { char } of optionCharacters(input, start, end)) {
    if (char === "/") name = "";
    else if (name.length <= 4) name += char;
  }
  return name;
}

/** Finds a script operand after reading decoded option words within a bounded prefix. */
function wrapperScriptStart(input: string, from: number, wrapper: string): number | undefined {
  const ssh = wrapper === "ssh";
  if (!ssh && wrapper !== "eval" && !SHELLS.has(wrapper)) return undefined;
  const limit = Math.min(input.length, from + MAX_WRAPPER_PREFIX);
  let at = skipShellBlanks(input, from, limit);
  while (at < limit) {
    const end = shellWordEnd(input, at, limit, true);
    if (end === at) return undefined;
    const chars = optionCharacters(input, at, end);
    if (chars.next().value?.char !== "-") {
      if (wrapper === "eval") return at;
      if (!ssh || end === limit) return undefined;
      const remote = skipShellBlanks(input, end, limit);
      return remote < limit ? remote : undefined;
    }
    if (end === limit) return undefined;
    const first = chars.next().value?.char;
    const next = skipShellBlanks(input, end, limit);
    if (next === limit) return undefined;
    if (first === "-" && chars.next().done) {
      if (wrapper === "eval") return next;
      if (!ssh) return undefined;
      const hostEnd = shellWordEnd(input, next, limit, true);
      if (hostEnd === next || hostEnd === limit) return undefined;
      const remote = skipShellBlanks(input, hostEnd, limit);
      return remote < limit ? remote : undefined;
    }
    at = next;
    if (wrapper === "eval") return undefined;
    if (first === "-" || first === undefined) continue;
    for (
      let flag: string | undefined = first;
      flag !== undefined;
      flag = chars.next().value?.char
    ) {
      if (!ssh && flag === "c") return next;
      if ((ssh && SSH_OPERAND_OPTIONS.includes(flag)) || (!ssh && "oO".includes(flag))) {
        if (chars.next().done) {
          const argEnd = shellWordEnd(input, at, limit, true);
          if (argEnd === at) return undefined;
          at = skipShellBlanks(input, argEnd, limit);
        }
        break;
      }
    }
  }
  return undefined;
}

/** Removes one shell quoting layer. Substitutions keep their own shell syntax. */
function readScriptWord(
  input: string,
  start: number,
  wrapper?: string,
): { text: string; offsets: Array<{ start: number; end: number }>; end: number } {
  const offsets: Array<{ start: number; end: number }> = [];
  let text = "";
  let quote = "";
  let at = start;
  let balanced = true;
  let joinWords = wrapper === "eval";
  while (at < input.length) {
    const ch = input.charAt(at);
    if (ch === "\n" || ch === "\r") break;
    if (balanced && quote !== "'" && input.startsWith("$(", at)) {
      const end = substitutionEnd(input, at + 2, 0);
      if (end > at) {
        text += input.slice(at, end);
        while (at < end) {
          offsets.push({ start: at, end: at + 1 });
          at++;
        }
        continue;
      }
      balanced = false;
    }
    if (ch === quote) {
      quote = "";
    } else if (quote === "" && (ch === "'" || ch === '"')) {
      quote = ch;
    } else {
      if (quote === "" && (ch === " " || ch === "\t")) {
        // Eval joins its argv. For SSH, follow further remote arguments once
        // the first word is already a script. A plain remote command can
        // still contain a local wrapper such as `ssh host bash -c '...'`.
        joinWords ||= wrapper === "ssh" && /\s/.test(text);
        if (!joinWords) break;
        const next = skipShellBlanks(input, at);
        if (next === input.length || /[;&|`()\s]/.test(input.charAt(next))) break;
        text += " ";
        offsets.push({ start: at, end: next });
        at = next;
        continue;
      }
      if (quote === "" && (UNQUOTED_STOP.has(ch) || /\s/.test(ch) || ch === ")")) break;
      const next = input.charAt(at + 1);
      if (quote === "'" && ch === "\\" && (next === "\n" || input.startsWith("\r\n", at + 1))) {
        const end = at + (next === "\n" ? 2 : 3);
        text += input.slice(at, end);
        while (at < end) {
          offsets.push({ start: at, end: at + 1 });
          at++;
        }
        continue;
      }
      if (
        ch === "\\" &&
        next !== "" &&
        (quote === "" || (quote === '"' && '"\\$`\r\n'.includes(next)))
      ) {
        let end = at + 2;
        if (next === "\r" && input.charAt(end) === "\n") end++;
        if (next !== "\n" && end === at + 2) {
          text += next;
          offsets.push({ start: at, end });
        }
        at = end;
        continue;
      }
      text += ch;
      offsets.push({ start: at, end: at + 1 });
    }
    at++;
  }
  return { text, offsets, end: at };
}

/** Finds a substitution's close without treating its quotes as outer quotes. */
function substitutionEnd(input: string, start: number, depth: number): number {
  if (depth === MAX_SCRIPT_DEPTH) return -1;
  let quote = "";
  for (let at = start; at < input.length; at++) {
    const ch = input.charAt(at);
    if (ch === "\n" || ch === "\r") break;
    if (ch === "\\" && quote !== "'") {
      at++;
    } else if (ch === quote) {
      quote = "";
    } else if (quote === "" && (ch === "'" || ch === '"')) {
      quote = ch;
    } else if (quote !== "'" && (input.startsWith("$(", at) || (quote === "" && ch === "("))) {
      const end = substitutionEnd(input, at + (ch === "$" ? 2 : 1), depth + 1);
      if (end < 0) return -1;
      at = end - 1;
    } else if (quote === "" && ch === ")") {
      return at + 1;
    }
  }
  return -1;
}

function scanPasswordSegment(
  input: string,
  from: number,
  to: number,
  out: Candidate[],
  depth: number,
): void {
  const segment = input.slice(from, to);
  const masks: Candidate[] = from === 0 ? out : [];
  findFlags(segment, undefined, masks, readCurrentFlagValue);
  scanPasswordOptions(segment, masks);
  if (depth < MAX_SCRIPT_DEPTH) {
    let resume = 0;
    for (const match of segment.matchAll(/(?<!\\)\$\(/g)) {
      if (match.index < resume) continue;
      const start = match.index + match[0].length;
      const end = substitutionEnd(segment, start, 0);
      if (end < 0) {
        // Leave malformed text to the loose scan. Do not retry at each opener.
        const lineEnd = /[\r\n]/g;
        lineEnd.lastIndex = start;
        resume = lineEnd.exec(segment)?.index ?? segment.length;
        continue;
      }
      const nested: Candidate[] = [];
      findPasswordFlags(segment.slice(start, end - 1), nested, depth + 1);
      for (const mask of nested) {
        masks.push({ ...mask, start: mask.start + start, end: mask.end + start });
      }
      resume = end;
    }
  }
  if (from > 0) {
    for (const mask of masks) out.push({ ...mask, start: mask.start + from, end: mask.end + from });
  }
}

function scanPasswordOptions(input: string, out: Candidate[]): void {
  const mysqlUntil = { plain: 0, quoted: 0 };
  const sshpassUntil = { plain: 0, quoted: 0 };
  let operandsUntil = 0;
  let dockerUntil = 0;
  for (const match of input.matchAll(PASSWORD_COMMAND)) {
    const basenameEnd = match.index + match[0].length;
    if (input.charAt(basenameEnd) === "/") continue; // a directory component
    const end = quotedExecutableEnd(input, match.index, basenameEnd);
    if (end < 0) continue; // an assignment value
    if (match[3] !== undefined) {
      // Its own high-water mark: `docker exec db mysql -pSECRET` must still reach the mysql rule.
      if (match.index >= dockerUntil) {
        dockerUntil = scanLoginSegment(input, end, out);
      }
      continue;
    }
    // A word consumed by sshpass is an option operand, even if it names a client.
    if (match.index < operandsUntil) continue;
    if (
      end === basenameEnd &&
      /[=/]/.test(input.charAt(match.index - 1)) &&
      isCommandAssignment(input, match.index, end)
    ) {
      continue;
    }
    const sshpass = match[2] !== undefined;
    const until = sshpass ? sshpassUntil : mysqlUntil;
    // Loose matches may scan past a quoted executable or a command of the other kind.
    const mode = end === basenameEnd ? "plain" : "quoted";
    if (match.index >= until[mode]) {
      until[mode] = scanShortPasswordOptions(input, end, sshpass, out);
      if (sshpass) operandsUntil = until[mode];
    }
  }
}

/** Returns the quoted word end, the original basename end, or -1 for an assignment value. */
function quotedExecutableEnd(input: string, basename: number, end: number): number {
  const quoteAt = input.charAt(end) === "\\" ? end + 1 : end;
  const quote = input.charAt(quoteAt);
  if ((quote !== '"' && quote !== "'") || !/[ \t]/.test(input.charAt(quoteAt + 1))) return end;
  // Only visit the span since the preceding quote. Closing quotes are checked in order.
  const delimiter = input.slice(end, quoteAt + 1);
  const open = input.lastIndexOf(delimiter, basename - delimiter.length);
  if (open < 0) return end;
  const path = input.slice(open + delimiter.length, basename);
  if (path !== "") {
    if (!path.endsWith("/") || /[\r\n]/.test(path)) return end;
    if (/\s\.{0,2}$/.test(path.slice(0, path.indexOf("/")))) {
      // In `sh -c 'echo /bin/mysql'` the quoted word is a script with a path argument.
      let optionEnd = open;
      while (optionEnd > 0 && /[ \t]/.test(input.charAt(optionEnd - 1))) optionEnd--;
      if (/^-[A-Za-z]*c$/.test(input.slice(plainWordStart(input, optionEnd), optionEnd)))
        return end;
    }
  }
  return isCommandAssignment(input, open, quoteAt + 1) ? -1 : quoteAt + 1;
}

function isCommandAssignment(input: string, from: number, end: number): boolean {
  // Only look behind complete words, so directory-like matches cannot rescan one word.
  const next = skipBlanks(input, end);
  if (next === end || input.charAt(next) === "-") return false;
  const quoteAt = input.charAt(next) === "\\" ? next + 1 : next;
  const quote = input.charAt(quoteAt);
  if ((quote === '"' || quote === "'") && input.charAt(quoteAt + 1) === "-") return false;
  return /^[A-Za-z_]\w*=/.test(input.slice(plainWordStart(input, from), from));
}

function plainWordStart(input: string, end: number): number {
  let start = end;
  while (start > 0) {
    const ch = input.charAt(start - 1);
    if (UNQUOTED_STOP.has(ch) || /\s/.test(ch)) break;
    start--;
  }
  return start;
}

// Short options that can precede a password option in the same word. An
// option that accepts an argument (such as -h) owns the remainder of the word.
const MYSQL_SWITCHES = "?aAbBcCdEfFGHiKLlnNoqQrRstUvVwxX";
const SSHPASS_SWITCHES = "ev";
const ANSI_ESCAPE = /(?:x[\da-fA-F]{1,2}|u[\da-fA-F]{1,4}|U[\da-fA-F]{1,8}|[0-7]{1,3})/y;

interface OptionCharacter {
  char: string;
  end: number;
  quote: string;
}

/** Reads only as much of a shell word as needed to identify the option. */
function* optionCharacters(
  input: string,
  start: number,
  end: number,
): Generator<OptionCharacter, void> {
  let quote = "";
  for (let at = start; at < end; ) {
    if (quote !== "" && input.startsWith(quote === "$'" ? "'" : quote, at)) {
      at += quote === "$'" ? 1 : quote.length;
      quote = "";
      continue;
    }
    const ch = input.charAt(at);
    if (quote === "") {
      if (input.startsWith("$'", at)) quote = "$'";
      else if (ch === "'" || ch === '"') quote = ch;
      if (quote !== "") {
        at += quote.length;
        continue;
      }
    }
    at++;
    if (ch === "\\" && at < end && quote !== "'") {
      if (quote === "$'") {
        ANSI_ESCAPE.lastIndex = at;
        const digits = ANSI_ESCAPE.exec(input)?.[0];
        if (digits !== undefined && at + digits.length <= end) {
          at += digits.length;
          const hex = /^[xuU]/.test(digits);
          const code = Number.parseInt(hex ? digits.slice(1) : digits, hex ? 16 : 8);
          yield { char: code <= 0x7f ? String.fromCharCode(code) : "\ufffd", end: at, quote };
          continue;
        }
      }
      const next = input.charAt(at);
      if (quote === "" || quote === "$'" || next === "\\" || next === '"') {
        at++;
        if (quote !== "$'" && next === "\n") continue;
        if (quote !== "$'" && next === "\r" && input.charAt(at) === "\n") {
          at++;
          continue;
        }
        yield { char: next, end: at, quote };
        continue;
      }
    }
    yield { char: ch, end: at, quote };
  }
}

function passwordOption(
  chars: Generator<OptionCharacter, void>,
  sshpass: boolean,
): (OptionCharacter & { flag: string }) | undefined {
  const first = chars.next().value;
  if (first?.char !== "-") return undefined;
  const second = chars.next().value;
  if (second === undefined) return undefined; // lone hyphen
  if (second.char === "-") {
    let name = "";
    for (const part of chars) {
      if (part.char === "=" && !sshpass && /^password[123]?$/.test(name)) {
        return { ...part, flag: "p" };
      }
      name += part.char;
      if (name.length > "password1".length) break;
    }
    return { ...second, flag: name === "" ? "--" : "" };
  }
  const switches = sshpass ? SSHPASS_SWITCHES : MYSQL_SWITCHES;
  let part: OptionCharacter = second;
  for (;;) {
    if (part.char === "p" || (sshpass && "fdP".includes(part.char))) {
      return { ...part, flag: part.char };
    }
    if (!switches.includes(part.char)) break;
    const next = chars.next().value;
    if (next === undefined) break;
    part = next;
  }
  return { ...second, flag: "" };
}

function scanShortPasswordOptions(
  input: string,
  from: number,
  sshpass: boolean,
  out: Candidate[],
): number {
  let at = from;
  for (;;) {
    const start = skipShellBlanks(input, at);
    const end = shellWordEnd(input, start, input.length, true);
    if (end === start) return start;
    const option = passwordOption(optionCharacters(input, start, end), sshpass);
    if (sshpass && option === undefined) return start; // leave the nested command eligible
    if (sshpass && option?.flag === "--") return end;
    at = end;
    if (option === undefined || option.flag === "" || option.flag === "--") continue;
    at = scanPasswordArgument(input, option, end, sshpass, option.flag === "p", out);
  }
}

function scanPasswordArgument(
  input: string,
  option: OptionCharacter,
  end: number,
  separate: boolean,
  mask: boolean,
  out: Candidate[],
): number {
  const { quote } = option;
  let valueStart = option.end;
  if (quote !== "") {
    const delimiter = quote === "$'" ? "'" : quote;
    const close = quotedEnd(input, valueStart, delimiter, end, quote === "$'");
    if (mask) {
      if (quote === "$'") {
        // ANSI-C quoting makes a variable-looking value literal.
        if (valueStart < close && !isWholeMarker(input, valueStart, close)) {
          out.push({ start: valueStart, end: close, kind: "sensitive-value" });
        }
      } else {
        pushPassword(input, valueStart, close, out, true);
      }
    }
    valueStart = Math.min(close + delimiter.length, end);
    if (close > option.end) {
      if (mask) pushPassword(input, valueStart, end, out, true);
      return end;
    }
  }
  if (valueStart < end && (!separate || !optionCharacters(input, valueStart, end).next().done)) {
    return mask ? maskPasswordWord(input, valueStart, end, out) : end;
  }
  if (separate) {
    const value = skipShellBlanks(input, end);
    const wordEnd = shellWordEnd(input, value, input.length, true);
    return mask ? maskPasswordWord(input, value, wordEnd, out) : wordEnd;
  }
  return end;
}

/** Masks a password and returns its end so subsequent arguments stay eligible. */
function maskPasswordWord(input: string, start: number, end: number, out: Candidate[]): number {
  // Loose text can contain the escaped spelling of a quote from an unrecognized
  // wrapper. Look for a balanced pair within a small prefix of the value.
  const limit = Math.min(input.length, start + MAX_USER);
  for (let at = start; at < end && at < limit; at++) {
    const ch = input.charAt(at);
    if (ch === "'" || ch === '"') {
      at = quotedEnd(input, at + 1, ch, limit);
    } else if (ch === "$") {
      const reference = referenceLength(input, at);
      if (reference > 0) at += reference - 1;
    } else if (ch === "\\") {
      const close = escapedQuoteEnd(input, at, limit);
      if (close > at) {
        const wordEnd = shellWordEnd(input, close, input.length, true, true);
        if (at > start) pushPassword(input, start, at, out, true);
        pushPassword(input, at, wordEnd, out, true);
        return wordEnd;
      }
      at++;
    }
  }
  pushPassword(input, start, end, out, true);
  return end;
}

function skipShellBlanks(input: string, at: number, limit = input.length): number {
  let start = at;
  while (start < limit) {
    const ch = input.charAt(start);
    if (ch === " " || ch === "\t") start++;
    else if (ch === "\\" && input.charAt(start + 1) === "\n") start += 2;
    else if (ch === "\\" && input.startsWith("\r\n", start + 1)) start += 3;
    else break;
  }
  return Math.min(start, limit);
}

/**
 * Reads the rest of a `docker` or `podman` command, up to a newline, `;`, `&`, `|`, or a
 * backtick, and returns where it ends. If a whole `login` word appears in it, every `-p` and
 * `--password` value in it is masked. Global options are not parsed (they can be any number,
 * with quoted or escaped values), so `docker run -p 8080:80 img login` also loses its `8080:80`:
 * hiding a port costs less than leaking a password. A command with no `login` is left alone.
 * A word counts as `login` with its quotes and backslashes removed (`"login"`, `lo\gin`).
 * The caller starts the next scan after the returned end.
 */
function scanLoginSegment(input: string, from: number, out: Candidate[]): number {
  const found: Candidate[] = [];
  let login = false;
  let at = from;
  for (;;) {
    at = skipShellBlanks(input, at);
    const end = shellWordEnd(input, at, input.length, true);
    if (end === at) break;
    if (isPlainWord(input, at, end, "login")) {
      login = true;
    } else {
      const option = loginPasswordOption(optionCharacters(input, at, end));
      if (option !== undefined) {
        at = scanPasswordArgument(input, option, end, option.separate, true, found);
        continue;
      }
    }
    at = end;
  }
  if (login) for (const c of found) out.push(c);
  return at;
}

function loginPasswordOption(
  chars: Generator<OptionCharacter, void>,
): (OptionCharacter & { separate: boolean }) | undefined {
  if (chars.next().value?.char !== "-") return undefined;
  const second = chars.next().value;
  if (second?.char === "p") return { ...second, separate: true };
  if (second?.char !== "-") return undefined;
  let last = second;
  for (const ch of "password") {
    const next = chars.next().value;
    if (next?.char !== ch) return undefined;
    last = next;
  }
  const next = chars.next().value;
  if (next === undefined) return { ...last, separate: true };
  if (next.char === "=") return { ...next, separate: false };
  return undefined;
}

/** True if the word at `from`..`to`, with quotes and backslashes removed, is `expected`. */
function isPlainWord(input: string, from: number, to: number, expected: string): boolean {
  let matched = 0;
  for (let i = from; i < to; i++) {
    const ch = input.charAt(i);
    if (ch === '"' || ch === "'" || ch === "\\") continue;
    if (ch !== expected.charAt(matched)) return false;
    matched += 1;
  }
  return matched === expected.length;
}

function skipBlanks(input: string, at: number): number {
  let i = at;
  while (input.charAt(i) === " " || input.charAt(i) === "\t") i++;
  return i;
}

/**
 * If the value at `from` opens with an escaped quote (`\"` or `\'`, a quoted word one level
 * down inside a double-quoted `sh -c` word), the index just after the matching escaped quote;
 * otherwise `from`. The search stops at the outer double quote, a line break, or `limit`.
 * Callers without a scan cursor include at most MAX_USER characters beyond their word.
 */
function escapedQuoteEnd(input: string, from: number, limit: number): number {
  if (input.charAt(from) !== "\\") return from;
  const quote = input.charAt(from + 1);
  if (quote !== '"' && quote !== "'") return from;
  const stop = Math.min(input.length, limit);
  for (let i = from + 2; i < stop; i++) {
    const ch = input.charAt(i);
    // Shell operators inside escaped quotes are literal; only a line end or the outer word's
    // own (unescaped) closing quote ends the search (roborev 7048).
    if (ch === "\n" || ch === "\r" || ch === '"') break;
    if (ch === "\\" && input.charAt(i + 1) === quote) return i + 2;
    if (ch === "\\") i++;
  }
  return from;
}

/** Marks a shell word as a password, dropping quotes that wrap all of it. */
function pushPassword(
  input: string,
  from: number,
  to: number,
  out: Candidate[],
  wholeWord = false,
): void {
  let start = from;
  let end = to;
  const closeEnd = escapedQuoteEnd(input, start, wholeWord ? to : from + MAX_USER);
  if (closeEnd > start) {
    // `\"hunter 2\"` inside a double-quoted `sh -c` word: mask what is between the escaped quotes.
    if (!isPlaceholder(input, start + 2, closeEnd - 2)) {
      out.push({ start: start + 2, end: closeEnd - 2, kind: "sensitive-value" });
    }
    if (!wholeWord) return;
    start = closeEnd;
  } else if (wholeWord && input.charAt(start) === "\\" && /['"]/.test(input.charAt(start + 1))) {
    // Preserve an unmatched opener so the same word boundary is found on a second pass.
    start += 2;
  }
  const first = input.charAt(start);
  if (
    (first === '"' || first === "'") &&
    end - start >= 2 &&
    quotedEnd(input, start + 1, first) === end - 1
  ) {
    start += 1;
    end -= 1;
  }
  if (!isPlaceholder(input, start, end)) out.push({ start, end, kind: "sensitive-value" });
}

/**
 * End of an unquoted pair value: at a comma or bracket, except that a marker or reference
 * (a sealed number leaves `"value":[REDACTED:sensitive-value]}`) ends where it ends, and
 * anything glued to it (`[REDACTED:x]hunter2`) stays part of the value.
 */
function pairValueEnd(input: string, value: Value): number {
  const ref = referenceLength(input, value.start);
  if (ref === 0) return value.looseEnd;
  const after = value.start + ref;
  return after >= value.end || SYNTAX_STOP.has(input.charAt(after)) ? after : value.end;
}

/**
 * End of the `{...}` or `[...]` that opens at `at`, and whether it closed: quote-aware,
 * counting both bracket kinds. One that never closes runs to the end of `limit`.
 */
function balancedEnd(input: string, at: number, limit: number): { end: number; closed: boolean } {
  const stop = Math.min(input.length, limit);
  let depth = 0;
  let quote = "";
  for (let i = at; i < stop; i++) {
    const ch = input.charAt(i);
    if (quote !== "") {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "{" || ch === "[") {
      depth += 1;
    } else if ((ch === "}" || ch === "]") && --depth === 0) {
      return { end: i + 1, closed: true };
    }
  }
  return { end: stop, closed: false };
}

interface PairValue {
  /** The span to mask. */
  start: number;
  end: number;
  /** Where the value token ends, quotes included. */
  next: number;
  /** False for a string or object that has no closing quote or bracket before `limit`. */
  closed: boolean;
}

/**
 * Reads the value of a pair at `at`: a string, a number, or a whole object or array,
 * looking no further than `limit`.
 */
function readPairValue(input: string, ends: Ends, at: number, limit: number): PairValue | null {
  const first = input.charAt(at);
  // `[REDACTED:...]` opens with a bracket too, but it is a marker, read as a plain value.
  if ((first === "{" || first === "[") && referenceLength(input, at) === 0) {
    const { end, closed } = balancedEnd(input, at, limit);
    return { start: at, end, next: end, closed };
  }
  const value = readValue(input, at, ends);
  if (value.quoted) {
    const closed = input.charAt(value.end) === first && value.end < limit;
    return { start: value.start, end: value.end, next: closed ? value.end + 1 : value.end, closed };
  }
  const end = pairValueEnd(input, value);
  // JSON `null` carries nothing, and redactJson leaves it.
  if (input.slice(value.start, end) === "null") return null;
  return { start: value.start, end, next: end, closed: end <= limit };
}

/**
 * Masks the value of a text `{"name": "DB_PASSWORD", "value": ...}` pair, in either
 * property order. The two properties must sit next to each other, as `JSON.stringify` and
 * Kubernetes manifests write them; a property in between ends the match.
 */
function findNameValuePairs(input: string, ends: Ends, out: Candidate[]): void {
  // `"value"` after a sensitive name. A value that never closes runs to the end of the text,
  // so each scan is paid once: what it covers is masked, and the matches inside are skipped.
  let maskedUntil = 0;
  const anchors: Array<{ comma: number }> = [];
  for (const match of input.matchAll(PAIR_NAME)) {
    if (!isSensitiveName(match[3] ?? "")) continue;
    const nameEnd = match.index + match[0].length;
    let comma = match.index;
    while (comma > 0 && /\s/.test(input.charAt(comma - 1))) comma--;
    if (input.charAt(comma - 1) === ",") anchors.push({ comma: comma - 1 });
    if (match.index < maskedUntil) continue;
    VALUE_KEY_AFTER.lastIndex = nameEnd;
    if (VALUE_KEY_AFTER.exec(input) === null) continue;
    const value = readPairValue(input, ends, VALUE_KEY_AFTER.lastIndex, input.length);
    if (value === null) continue;
    maskedUntil = value.next;
    if (!isPlaceholder(input, value.start, value.end)) {
      out.push({ start: value.start, end: value.end, kind: "sensitive-value" });
    }
  }
  if (anchors.length === 0) return;
  // `"value"` before a sensitive name: the value must close exactly where the comma in front
  // of the name sits, so a name nested inside the value does not end it early. Candidates are
  // tried from the earliest, so the outer value wins over any `"value"` inside it.
  const starts = [...input.matchAll(VALUE_KEY)].map((m) => m.index + m[0].length);
  let budget = PAIR_SCAN_BUDGET;
  for (const { comma } of anchors) {
    for (let k = 0; k < starts.length && (starts[k] ?? 0) < comma; k++) {
      const at = starts[k] ?? 0;
      if (budget <= 0) {
        // Out of budget: mask from the first `"value"` in the text to this name. An outer value
        // that holds an earlier name starts before it, so nothing later is a safe start.
        out.push({ start: starts[0] ?? at, end: comma, kind: "sensitive-value" });
        break;
      }
      const value = readPairValue(input, ends, at, comma);
      budget -= (value?.next ?? comma) - at + 1;
      if (value === null || !value.closed || !/^\s*$/.test(input.slice(value.next, comma)))
        continue;
      if (!isPlaceholder(input, value.start, value.end)) {
        out.push({ start: value.start, end: value.end, kind: "sensitive-value" });
      }
      break;
    }
  }
}

const PAIR_NAME_TEXT = /^[A-Za-z_][A-Za-z0-9_.-]{0,99}$/;

/**
 * Masks the `"value"` of an object that also has a sensitive `"name"` or `"key"`, with any
 * other properties between them (`{"name":"DB_PASSWORD","type":"secure","value":"..."}`).
 * One quote-aware pass tracks the enclosing `{` or `[` of each key, so a name is only paired
 * with a value of its own object, never one in a sibling or a parent, and each character is
 * read a bounded number of times. A quote with no partner on its line is an apostrophe.
 */
function findObjectPairs(input: string, ends: Ends, out: Candidate[]): void {
  const frames: number[] = [];
  const doubleEnds = quoteEnds(input, '"');
  const singleEnds = quoteEnds(input, "'", true);
  const sensitive = new Set<number>();
  const values: Array<{ frame: number; at: number }> = [];
  let nextFrame = 0;
  // Where the last quote with no partner gave up: later quotes of that kind on the same line
  // are plain characters, so a line of escaped quotes is read once, not once per quote.
  const unpaired = new Map<string, number>();
  const skipSpace = (at: number): number => {
    let i = at;
    while (i < input.length && /\s/.test(input.charAt(i))) i++;
    return i;
  };
  let i = 0;
  while (i < input.length) {
    const ch = input.charAt(i);
    i += 1;
    if (ch === "{" || ch === "[") {
      frames.push(nextFrame++);
    } else if (ch === "}" || ch === "]") {
      frames.pop();
    } else if ((ch === '"' || ch === "'") && i > (unpaired.get(ch) ?? -1)) {
      const close = (ch === '"' ? doubleEnds : singleEnds)[i] ?? input.length;
      if (input.charAt(close) !== ch) {
        unpaired.set(ch, close);
        continue;
      }
      const colon = skipSpace(close + 1);
      const frame = frames.at(-1);
      if (input.charAt(colon) !== ":" || frame === undefined) continue;
      const key = input.slice(i, close).toLowerCase();
      const at = skipSpace(colon + 1);
      if (key === "value") {
        values.push({ frame, at });
      } else if (key === "name" || key === "key") {
        const quote = input.charAt(at);
        if (quote === '"' || quote === "'") {
          const end = (quote === '"' ? doubleEnds : singleEnds)[at + 1] ?? input.length;
          if (input.charAt(end) === quote) {
            const name = input.slice(at + 1, end);
            if (PAIR_NAME_TEXT.test(name) && isSensitiveName(name)) sensitive.add(frame);
          }
        }
      }
      // A quoted value is read whole, so brackets inside it are not counted. Only strings in
      // value position are skipped: a stray quote elsewhere must not desync key recognition.
      const opener = input.charAt(at);
      const valueClose =
        opener === '"' ? doubleEnds[at + 1] : opener === "'" ? singleEnds[at + 1] : undefined;
      i =
        valueClose !== undefined && input.charAt(valueClose) === opener
          ? valueClose + 1
          : colon + 1;
    }
  }
  // A value that never closes runs to the end of the text; what it covers is masked once.
  let maskedUntil = 0;
  for (const { frame, at } of values) {
    if (at < maskedUntil || !sensitive.has(frame)) continue;
    const value = readPairValue(input, ends, at, input.length);
    if (value === null) continue;
    maskedUntil = value.next;
    if (value.end > value.start && !isPlaceholder(input, value.start, value.end)) {
      out.push({ start: value.start, end: value.end, kind: "sensitive-value" });
    }
  }
}

/**
 * Masks the password in `-u user:password` style flags: everything after the first
 * colon of the shell word, which joins quoted and unquoted segments
 * (`"$API_USER"suffix:pass`). Not masked: no colon, an empty password, or a password
 * that is one complete reference (`$API_TOKEN`, `$(id -g)`). Other `-u` uses with a
 * colon, such as `rsync -u host:/srv` or `docker run -u 1000:1000`, are masked too:
 * hiding a path or group ID costs less than leaking a password.
 */
function findUserFlags(
  input: string,
  out: Candidate[],
  wordEnd: (input: string, at: number) => number,
): void {
  // A flag inside a password already masked is hidden anyway; skipping it keeps
  // `--user=a:--user=a:...` linear. A flag inside a password left readable (one
  // complete reference, at most a few hundred characters) is still read, and so is
  // one inside a user that has no colon, so `-u $(curl -u admin:pass ...)` and
  // `-u x:$(curl -u admin:pass ...)` mask the inner password.
  let maskedUntil = 0;
  for (const match of input.matchAll(USER_FLAG)) {
    if (match.index < maskedUntil) continue;
    const at = match.index + match[0].length;
    // `-u -k` has no value; `$(id -u)` ends a substitution with a bare flag.
    if (input.charAt(at) === "-" || input.charAt(at) === ")") continue;
    const separator = userSeparator(input, at);
    if (separator === null) continue;
    const { colon, quote } = separator;
    let start = colon + 1;
    let end: number;
    if (quote === "") {
      end = wordEnd(input, start);
      // `user:"pass"`: drop quotes that wrap the whole password.
      const first = input.charAt(start);
      if (
        (first === '"' || first === "'") &&
        end - start >= 2 &&
        quotedEnd(input, start + 1, first) === end - 1
      ) {
        start += 1;
        end -= 1;
      }
    } else {
      // `"user:pass"`: the password runs to the closing quote and on through any
      // segments joined to it; a closing quote that ends the word is dropped.
      const close = quotedEnd(input, start, quote);
      if (input.charAt(close) !== quote) {
        end = close;
      } else {
        end = wordEnd(input, close + 1);
        if (end === close + 1) end = close;
      }
    }
    if (isPlaceholder(input, start, end)) continue;
    out.push({ start, end, kind: "basic-auth" });
    maskedUntil = end;
  }
}

/**
 * The colon ending the user name in the shell word at `at`, and the quote open
 * around it ("" if none). Looks at most MAX_USER characters ahead, skips complete
 * references (`$(id -u)`, `${USER:-x}`) outside quotes, and gives null if the word
 * ends first.
 */
function userSeparator(input: string, at: number): { colon: number; quote: string } | null {
  const stop = Math.min(input.length, at + MAX_USER);
  let quote = "";
  let i = at;
  while (i < stop) {
    const ch = input.charAt(i);
    if (quote !== "") {
      if (ch === "\n" || ch === "\r") return null;
      if (ch === ":") return { colon: i, quote };
      const escaped = ch === "\\" && quote === '"';
      if (ch === quote) quote = "";
      i += escaped ? 2 : 1;
      continue;
    }
    if (ch === ":") return { colon: i, quote };
    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }
    const ref = referenceLength(input, i);
    if (ref > 0) {
      i += ref;
      continue;
    }
    if (UNQUOTED_STOP.has(ch) || /\s/.test(ch)) return null;
    i += 1;
  }
  return null;
}

/**
 * End of the shell word at `at`: quoted and unquoted segments joined, complete
 * references (`$(id -u)`) taken whole, backslash escapes honored. Ends at whitespace or a
 * command separator outside quotes; an unterminated quote ends it at the line end.
 */
function shellWordEnd(
  input: string,
  at: number,
  limit = input.length,
  stopAtParens = false,
  stopAtUnclosedQuote = false,
): number {
  let i = at;
  while (i < limit) {
    const ch = input.charAt(i);
    const ansi = ch === "$" && input.charAt(i + 1) === "'";
    if (ch === '"' || ch === "'" || ansi) {
      const quote = ansi ? "'" : ch;
      const close = quotedEnd(input, i + (ansi ? 2 : 1), quote, limit, ansi);
      if (close === limit || input.charAt(close) !== quote) return stopAtUnclosedQuote ? i : close;
      i = close + 1;
      continue;
    }
    const ref = referenceLength(input, i);
    if (ref > 0) {
      i += ref;
      continue;
    }
    // A backslash outside quotes escapes the next character: `pa\ ss` is one word, and a
    // backslash before a line break continues the word on the next line.
    if (ch === "\\") {
      i += input.startsWith("\r\n", i + 1) ? 3 : 2;
      continue;
    }
    if (UNQUOTED_STOP.has(ch) || /\s/.test(ch) || (stopAtParens && (ch === "(" || ch === ")"))) {
      return i;
    }
    i += 1;
  }
  return Math.min(i, limit);
}

/**
 * Index of the `quote` that closes a quoted segment whose text starts at `from`,
 * or of the line end (or text end) if none. Backslash escapes inside double quotes.
 */
function quotedEnd(
  input: string,
  from: number,
  quote: string,
  limit = input.length,
  ansi = false,
): number {
  let j = from;
  while (j < limit) {
    const ch = input.charAt(j);
    if (input.startsWith(quote, j) || ch === "\n" || ch === "\r") return j;
    j += ch === "\\" && (quote === '"' || ansi) ? 2 : 1;
  }
  return limit;
}

/**
 * For each index, what `quotedEnd(input, index, quote)` returns, from one backward pass, so
 * the close of any quoted segment is found in O(1) even in a long run of escaped quotes.
 * `escapes` makes a backslash escape inside single quotes too (JSON-like text); shell rules
 * leave it false, since a shell does not escape inside single quotes.
 */
function quoteEnds(input: string, quote: string, escapes = false): Int32Array {
  const n = input.length;
  const ends = new Int32Array(n + 2);
  ends[n] = n;
  ends[n + 1] = n;
  for (let j = n - 1; j >= 0; j--) {
    const ch = input.charAt(j);
    if (ch === quote || ch === "\n" || ch === "\r") ends[j] = j;
    else ends[j] = ends[j + (ch === "\\" && (quote === '"' || escapes) ? 2 : 1)] ?? n;
  }
  return ends;
}

/** Masks from the first parameter of a parameterized Authorization scheme to the line end. */
function findAuthParams(input: string, out: Candidate[]): void {
  let coveredUntil = 0;
  for (const match of input.matchAll(AUTH_PARAMS)) {
    const start = match.index + match[0].length;
    if (start < coveredUntil) continue;
    let end = start;
    while (end < input.length && input.charAt(end) !== "\n" && input.charAt(end) !== "\r") end++;
    coveredUntil = end;
    if (end > start) out.push({ start, end, kind: "bearer-token" });
  }
}

/**
 * Decides whether an assigned value is masked. A sensitive name masks any real
 * value when the assignment form is unambiguous (quoted, or `NAME=value`); in looser
 * forms (`name: value`, `name = value`, `--name value`) the value must also look like
 * a credential, so prose and code such as `token = getToken()` stay readable. Any
 * name masks a high-entropy value.
 */
function classify(
  input: string,
  name: string,
  value: Value,
  strict: boolean,
  out: Candidate[],
): void {
  const { start, end } = value;
  if (isPlaceholder(input, start, end)) return;
  const sensitive = isSensitiveName(name);
  if (sensitive && strict) {
    out.push({ start, end, kind: "sensitive-value" });
    return;
  }
  // Loose forms are often code (`{password: hunter2,port:5432}`), so the value ends
  // at the first comma or closing bracket, which is syntax rather than part of it.
  classifyLoose(input, start, value.looseEnd, sensitive, out);
}

function classifyLoose(
  input: string,
  start: number,
  end: number,
  sensitive: boolean,
  out: Candidate[],
): void {
  // Both looser checks reject anything longer, so skip the copy.
  if (end - start > 256) return;
  const text = input.slice(start, end);
  if (sensitive && (looksLikeCredential(text) || isHighEntropyToken(text))) {
    out.push({ start, end, kind: "sensitive-value" });
  } else if (isHighEntropyToken(text)) {
    out.push({ start, end, kind: "high-entropy" });
  }
}

/** Sorts and unions overlapping candidates; the union keeps the highest-priority kind. */
function merge(candidates: Candidate[]): Candidate[] {
  candidates.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Candidate[] = [];
  for (const c of candidates) {
    const last = merged.at(-1);
    if (last !== undefined && c.start < last.end) {
      last.end = Math.max(last.end, c.end);
      if (PRIORITY[c.kind] < PRIORITY[last.kind]) last.kind = c.kind;
    } else {
      merged.push({ ...c });
    }
  }
  return merged;
}

function applyMasks(input: string, masks: Candidate[]): RedactedText {
  let text = "";
  let at = 0;
  const spans: MaskSpan[] = [];
  for (const { start, end, kind } of masks) {
    text += input.slice(at, start);
    const marker = maskMarker(kind);
    spans.push({
      kind,
      start,
      end,
      maskedStart: text.length,
      maskedEnd: text.length + marker.length,
    });
    text += marker;
    at = end;
  }
  return { text: text + input.slice(at), spans };
}
