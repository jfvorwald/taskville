// Generated from apps/cli/src/hooks/context-filter.mjs. Do not edit. Run `node scripts/release/src/context-filter.ts`.
import { read } from "node:fs";
import { runInNewContext } from "node:vm";
// packages/adapters/src/redact/rules.ts
/** Lower wins when two detections overlap and are merged into one span. */
const PRIORITY = {
	"private-key": 0,
	"anthropic-key": 1,
	"openai-key": 2,
	"github-token": 2,
	"aws-access-key": 2,
	"slack-token": 2,
	"stripe-key": 2,
	jwt: 2,
	"url-password": 3,
	"bearer-token": 4,
	"basic-auth": 4,
	"sensitive-value": 5,
	"high-entropy": 6
};
/** The fixed text that replaces a masked value of the given kind. */
function maskMarker(kind) {
	return `[REDACTED:${kind}]`;
}
/** True when `text.slice(start, end)` is exactly one mask marker. */
function isWholeMarker(text, start, end) {
	return end - start <= 64 && /^\[REDACTED:[a-z-]+\]$/.test(text.slice(start, end));
}
const REFERENCE = /\[REDACTED:[a-z-]+\]|\$(?:[A-Z_][A-Z0-9_]*(?![A-Za-z0-9_])|\{\{[^{}\r\n]{0,200}\}\}|\{[^{}\r\n]{0,200}\}|\([^()\r\n]{0,200}\))/y;
/** Length of a mask marker or complete reference starting at `at`, or 0. */
function referenceLength(text, at) {
	REFERENCE.lastIndex = at;
	return REFERENCE.exec(text)?.[0].length ?? 0;
}
const SECRET_WORDS = /* @__PURE__ */ new Set([
	"token",
	"secret",
	"password",
	"passwd",
	"passphrase",
	"credential",
	"credentials",
	"apikey",
	"pat",
	"authorization"
]);
const KEY_QUALIFIERS = /* @__PURE__ */ new Set([
	"api",
	"private",
	"secret",
	"access",
	"client",
	"encryption",
	"signing",
	"master",
	"auth",
	"license",
	"subscription"
]);
/**
* True for names whose value is a secret: `*_TOKEN`, `*_SECRET`, `*_PASSWORD`,
* `apiKey`, `client_secret`, `PGPASSWORD`, `DB_PASS`, `MYSQL_PWD`, `SECRET_KEY_BASE`, and so
* on. Judged by the last word of the name.
* An all-uppercase environment-style name ending in `_KEY` is always sensitive.
*/
function isSensitiveName(name) {
	const words = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 0);
	const last = words.at(-1);
	if (last === void 0) return false;
	if (SECRET_WORDS.has(last)) return true;
	if (last.length > 8 && last.endsWith("password")) return true;
	if ((last === "pass" || last === "pwd") && words.length >= 2) return true;
	if (last === "base" && words.at(-2) === "key" && words.at(-3) === "secret") return true;
	if (last !== "key" || words.length < 2) return false;
	if (/^[A-Z0-9_]+$/.test(name)) return true;
	return KEY_QUALIFIERS.has(words.at(-2) ?? "");
}
/**
* Values that name a secret elsewhere rather than being one: empty, all `*`, or
* exactly one mask marker or reference (`$NAME`, `${...}`, `$(...)`) with nothing
* after it. `$ecret123`, `${hunter2`, and `[REDACTED:x]hunter2` are literal values.
*/
function isPlaceholder(text, start, end) {
	if (end <= start) return true;
	const ref = referenceLength(text, start);
	if (ref > 0) return start + ref === end;
	for (let i = start; i < end; i++) if (text.charCodeAt(i) !== 42) return false;
	return true;
}
/**
* Loose check for an unquoted value after `name: ` or `name = `, where prose and
* code are common: at least 6 characters, a letter and a digit, and none of the
* punctuation that marks code, paths, or sentences.
*/
function looksLikeCredential(value) {
	return value.length >= 6 && value.length <= 256 && /[A-Za-z]/.test(value) && /[0-9]/.test(value) && !/[.()[\]{}<>;,/\\]/.test(value);
}
const IMAGE_PREFIXES = [
	"iVBORw0KGgo",
	"/9j/",
	"R0lGOD",
	"UklGR",
	"PHN2Zy"
];
/**
* True for a random-looking token: 20 to 256 characters of base64 or base64url,
* upper and lower case and digits, Shannon entropy close to what random text of
* that length reaches, and not mostly made of word-like runs (camelCase
* identifiers; random base62 text stays under the 0.7 cutoff about 99% of the time).
* Hex-only strings (Git SHAs), UUIDs, base64 images, integrity digests, and
* path-like runs do not qualify.
*/
function isHighEntropyToken(value) {
	if (value.length < 20 || value.length > 256) return false;
	if (!/^[A-Za-z0-9+/=_-]+$/.test(value)) return false;
	if (!/[a-z]/.test(value) || !/[A-Z]/.test(value) || !/[0-9]/.test(value)) return false;
	if (IMAGE_PREFIXES.some((p) => value.startsWith(p))) return false;
	if (/^sha(?:1|256|384|512)-/.test(value)) return false;
	if (isPathLike(value)) return false;
	if (/^(?:toolu|srvtoolu|msg|req)_/.test(value)) return false;
	if (wordCoverage(value) >= .7) return false;
	return shannonEntropy(value) >= Math.min(.85 * Math.log2(value.length), 4.5);
}
/** A run with slashes that starts with a plain lowercase directory name, like `assets/index-x1`. */
function isPathLike(value) {
	const first = value.split("/").find((segment) => segment.length > 0) ?? "";
	return value.includes("/") && /^[a-z]{3,}$/.test(first);
}
function wordCoverage(value) {
	let covered = 0;
	for (const match of value.matchAll(/[A-Z][a-z]{2,}|[a-z]{4,}/g)) covered += match[0].length;
	return covered / value.length;
}
function shannonEntropy(value) {
	const counts = /* @__PURE__ */ new Map();
	for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
	let bits = 0;
	for (const count of counts.values()) {
		const p = count / value.length;
		bits -= p * Math.log2(p);
	}
	return bits;
}
// packages/adapters/src/redact/text.ts
const TOKEN_PATTERNS = [
	{
		kind: "anthropic-key",
		pattern: /(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{20,}/dg
	},
	{
		kind: "openai-key",
		pattern: /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/dg,
		accept: (match) => /[0-9]/.test(match[0].slice(3))
	},
	{
		kind: "github-token",
		pattern: /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{36,}/dg
	},
	{
		kind: "github-token",
		pattern: /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{22,}/dg
	},
	{
		kind: "aws-access-key",
		pattern: /(?<![A-Za-z0-9+/])(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}(?![A-Za-z0-9])/dg
	},
	{
		kind: "slack-token",
		pattern: /(?<![A-Za-z0-9])(?:xox[abposre]|xapp)-[A-Za-z0-9-]{10,}/dg
	},
	{
		kind: "stripe-key",
		pattern: /(?<![A-Za-z0-9])(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/dg
	},
	{
		kind: "jwt",
		pattern: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/dg
	},
	{
		kind: "url-password",
		pattern: /(?<![A-Za-z0-9+.-])[A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/[^\s/?#@:]*:([^\s/?#@]+)@/dg,
		group: 1
	},
	{
		kind: "bearer-token",
		pattern: /(?<![A-Za-z0-9])bearer[ \t]+([A-Za-z0-9._~+/-]{16,}=*)/dgi,
		group: 1
	},
	{
		kind: "basic-auth",
		pattern: /(?<![A-Za-z0-9])authorization:[ \t]*basic[ \t]+([A-Za-z0-9+/]{8,}={0,2})/dgi,
		group: 1
	},
	{
		kind: "bearer-token",
		pattern: /(?<![A-Za-z0-9_])authorization["']?[ \t]*[:=][ \t]*["']?([A-Za-z][A-Za-z0-9._-]{0,31})[ \t]+([A-Za-z0-9._~+/=:-]{8,})/dgi,
		group: 2,
		accept: isSchemeCredential
	}
];
const AUTH_SCHEMES = /* @__PURE__ */ new Set([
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
	"token"
]);
/**
* Evidence that the word after `Authorization:` and a scheme is a credential and
* not prose (`Authorization: handled internally`): a known scheme, or a value
* with a digit, or 16+ characters with both upper and lower case.
*/
function isSchemeCredential(match) {
	if (AUTH_SCHEMES.has((match[1] ?? "").toLowerCase())) return true;
	const value = match[2] ?? "";
	return /[0-9]/.test(value) || value.length >= 16 && /[a-z]/.test(value) && /[A-Z]/.test(value);
}
const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;
const PEM_END = /-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;
const ASSIGNMENT = /(?<![A-Za-z0-9_.$-])(["']?)([A-Za-z_][A-Za-z0-9_.-]{0,99})\1([ \t]*)(=(?![=>~])|:(?![:/]))([ \t]*)/g;
const STANDALONE = /(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/_-]{20,256}={0,2}(?![A-Za-z0-9+/=_-])/g;
const FLAG = /(?<![A-Za-z0-9_-])--([A-Za-z][A-Za-z0-9-]{0,63})(=|[ \t]+)/g;
const AUTH_PARAMS = /(?<![A-Za-z0-9_])authorization["']?[ \t]*[:=][ \t]*["']?[A-Za-z][A-Za-z0-9._-]{0,31}[ \t]+(?=[A-Za-z0-9_.-]{1,64}[ \t]*=[ \t]*(?:\\?"(?![\s"]|$)|\\?"(?:[^"\\\r\n]|\\.){0,256}?\\?"[ \t]*,|[A-Za-z0-9_.~+/-]))/gi;
const USER_FLAG = /(?<![A-Za-z0-9_-])(?:-[uU][ \t]*|--(?:proxy-)?user(?:=|[ \t]+))/g;
const MAX_USER = 128;
const PASSWORD_COMMAND = /(?<![A-Za-z0-9_.-])(?:(mysqldump|mysql)|(sshpass)|(docker\.exe|docker|podman|nerdctl|finch|helm|oras|skopeo|crane|buildah))(?![A-Za-z0-9_-]|\.[A-Za-z0-9])/g;
const PAIR_NAME = /(["'])(?:name|key)\1\s*:\s*(["'])([A-Za-z_][A-Za-z0-9_.-]{0,99})\2/gi;
const VALUE_KEY_AFTER = /\s*,\s*(["'])value\1\s*:\s*/iy;
const VALUE_KEY = /(["'])value\1\s*:\s*/gi;
const PAIR_SCAN_BUDGET = 5e5;
/** Masks secret-looking values in a string. Deterministic and idempotent. */
function redactText(input) {
	const candidates = [];
	findPrivateKeys(input, candidates);
	findTokens(input, candidates);
	findDashedJwts(input, candidates);
	const ends = valueEnds(input);
	findAssignments(input, ends, candidates);
	findFlags(input, ends, candidates);
	findPasswordFlags(input, candidates);
	findNameValuePairs(input, ends, candidates);
	findObjectPairs(input, ends, candidates);
	findAuthParams(input, candidates);
	findUserFlags(input, candidates);
	findStandaloneTokens(input, candidates);
	return applyMasks(input, merge(candidates));
}
function findPrivateKeys(input, out) {
	PEM_BEGIN.lastIndex = 0;
	for (let begin = PEM_BEGIN.exec(input); begin !== null; begin = PEM_BEGIN.exec(input)) {
		PEM_END.lastIndex = PEM_BEGIN.lastIndex;
		const end = PEM_END.exec(input);
		const stop = end === null ? input.length : end.index + end[0].length;
		out.push({
			start: begin.index,
			end: stop,
			kind: "private-key"
		});
		PEM_BEGIN.lastIndex = stop;
	}
}
function findTokens(input, out) {
	for (const { kind, pattern, group, accept } of TOKEN_PATTERNS) for (const match of input.matchAll(pattern)) {
		const [start, end] = match.indices?.[group ?? 0] ?? [match.index, match.index];
		if (end <= start || isWholeMarker(input, start, end)) continue;
		if (accept !== void 0 && !accept(match)) continue;
		out.push({
			start,
			end,
			kind
		});
	}
}
const DASHED_EYJ = /(?<=-)eyJ/g;
function tokenRunEnd(input, from) {
	let i = from;
	while (/[A-Za-z0-9_-]/.test(input.charAt(i))) i++;
	return i;
}
function findDashedJwts(input, out) {
	let runEnd = 0;
	for (const match of input.matchAll(DASHED_EYJ)) {
		if (match.index < runEnd) continue;
		const first = tokenRunEnd(input, match.index + 3);
		runEnd = first;
		if (input.charAt(first) !== "." || first - (match.index + 3) < 5) continue;
		if (!input.startsWith("eyJ", first + 1)) continue;
		const second = tokenRunEnd(input, first + 4);
		if (input.charAt(second) !== "." || second - (first + 4) < 5) continue;
		out.push({
			start: match.index,
			end: tokenRunEnd(input, second + 1),
			kind: "jwt"
		});
	}
}
function findStandaloneTokens(input, out) {
	for (const match of input.matchAll(STANDALONE)) if (isHighEntropyToken(match[0])) out.push({
		start: match.index,
		end: match.index + match[0].length,
		kind: "high-entropy"
	});
}
const UNQUOTED_STOP = /* @__PURE__ */ new Set([..." 	\r\n\f\v\"'`;&|"]);
const SYNTAX_STOP = /* @__PURE__ */ new Set([...",)}]>"]);
/** Precomputes both end tables in one backward pass, so reading any value is O(1). */
function valueEnds(input) {
	const n = input.length;
	const word = new Int32Array(n + 1);
	const syntax = new Int32Array(n + 1);
	word[n] = n;
	syntax[n] = n;
	for (let i = n - 1; i >= 0; i--) {
		const ch = input.charAt(i);
		word[i] = UNQUOTED_STOP.has(ch) || /\s/.test(ch) ? i : word[i + 1] ?? i;
		syntax[i] = SYNTAX_STOP.has(ch) ? i : syntax[i + 1] ?? i;
	}
	return {
		word,
		syntax
	};
}
/** Reads the value at `at`: a quoted string up to its closing quote or line end, or an unquoted run. */
function readValue(input, at, ends) {
	const quote = input.charAt(at);
	if (quote === "\"" || quote === "'") {
		let i = at + 1;
		while (i < input.length) {
			const ch = input.charAt(i);
			if (ch === quote || ch === "\n" || ch === "\r") break;
			i += ch === "\\" ? 2 : 1;
		}
		const end = Math.min(i, input.length);
		return {
			start: at + 1,
			end,
			looseEnd: end,
			quoted: true
		};
	}
	let end = ends.word[at] ?? at;
	const ref = referenceLength(input, at);
	if (ref > 0 && at + ref > end) end = ends.word[at + ref] ?? at + ref;
	return {
		start: at,
		end,
		looseEnd: Math.min(end, ends.syntax[at] ?? end),
		quoted: false
	};
}
function findAssignments(input, ends, out) {
	for (const match of input.matchAll(ASSIGNMENT)) {
		const name = match[2] ?? "";
		const tight = match[3] === "" && match[4] === "=";
		if (tight && match[5] !== "") continue;
		const value = readValue(input, match.index + match[0].length, ends);
		classify(input, name, value, value.quoted || tight, out);
	}
}
function findFlags(input, ends, out) {
	for (const match of input.matchAll(FLAG)) {
		const name = match[1] ?? "";
		if (!isSensitiveName(name)) continue;
		const at = match.index + match[0].length;
		if (input.charAt(at) === "-") continue;
		const value = readValue(input, at, ends);
		classify(input, name, value, value.quoted || match[2] === "=", out);
	}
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
function findPasswordFlags(input, out) {
	let scannedUntil = 0;
	let dockerUntil = 0;
	let flatUntil = 0;
	for (const match of input.matchAll(PASSWORD_COMMAND)) {
		if (match[3] !== void 0) {
			if (match.index >= dockerUntil) dockerUntil = scanLoginSegment(input, match.index + match[0].length, out, false);
			if (match.index >= flatUntil) flatUntil = scanLoginSegment(input, match.index + match[0].length, out, true);
			continue;
		}
		if (match.index < scannedUntil) continue;
		const spaced = match[1] === void 0;
		const sshpass = match[2] !== void 0;
		let at = match.index + match[0].length;
		for (;;) {
			at = skipBlanks(input, at);
			const end = shellWordEnd(input, at);
			if (end === at) break;
			scannedUntil = end;
			if (input.charAt(at) !== "-") {
				if (sshpass) break;
				at = end;
				continue;
			}
			const flag = input.charAt(at + 1);
			if (flag === "p" && end - at > 2) pushPassword(input, at + 2, end, out);
			else if (flag === "p" && end - at === 2 && spaced) {
				const start = skipBlanks(input, end);
				const valueEnd = shellWordEnd(input, start);
				pushPassword(input, start, valueEnd, out);
				scannedUntil = Math.max(scannedUntil, valueEnd);
				at = Math.max(end, valueEnd);
				continue;
			} else if (sshpass && end - at === 2 && (flag === "f" || flag === "d" || flag === "P")) {
				const start = skipBlanks(input, end);
				at = Math.max(end, shellWordEnd(input, start));
				scannedUntil = Math.max(scannedUntil, at);
				continue;
			}
			at = end;
		}
	}
}
/**
* Reads the rest of a `docker` or `podman` command, up to a newline, `;`, `&`, `|`, or a
* backtick, and returns where it ends. If a whole `login` word appears in it, every `-p` and
* `--password` value in it is masked. Global options are not parsed (they can be any number,
* with quoted or escaped values), so `docker run -p 8080:80 img login` also loses its `8080:80`:
* hiding a port costs less than leaking a password. A command with no `login` is left alone.
* A word counts as `login` with its quotes and backslashes removed (`"login"`, `lo\gin`). With
* `flat` set, quotes do not group words, so the inside of a quoted word is read as well.
* Each character is read once per mode, and the caller starts the next scan after the returned end.
*/
function scanLoginSegment(input, from, out, flat) {
	const found = [];
	let login = false;
	let at = from;
	for (;;) {
		at = skipBlanks(input, at);
		const end = shellWordEnd(input, at, flat);
		if (end === at) break;
		if (isPlainWord(input, at, end, "login")) login = true;
		else if (input.charAt(at) === "-") {
			const attached = input.startsWith("-p", at) && end - at > 2;
			const spaced = input.startsWith("-p", at) && end - at === 2 || input.startsWith("--password", at) && end - at === 10;
			if (attached) pushPassword(input, at + 2, end, found);
			else if (input.startsWith("--password=", at)) pushPassword(input, at + 11, end, found);
			else if (spaced) {
				const start = skipBlanks(input, end);
				const valueEnd = shellWordEnd(input, start);
				pushPassword(input, start, valueEnd, found);
				at = Math.max(end, valueEnd);
				continue;
			}
		}
		at = end;
	}
	if (login) for (const c of found) out.push(c);
	return at;
}
/** True if the word at `from`..`to`, with quotes and backslashes removed, is `expected`. */
function isPlainWord(input, from, to, expected) {
	let matched = 0;
	for (let i = from; i < to; i++) {
		const ch = input.charAt(i);
		if (ch === "\"" || ch === "'" || ch === "\\") continue;
		if (ch !== expected.charAt(matched)) return false;
		matched += 1;
	}
	return matched === expected.length;
}
function skipBlanks(input, at) {
	let i = at;
	while (input.charAt(i) === " " || input.charAt(i) === "	") i++;
	return i;
}
/**
* If the value at `from` opens with an escaped quote (`\"` or `\'`, a quoted word one level
* down inside a double-quoted `sh -c` word), the index just after the matching escaped quote;
* otherwise `from`. The search stops at a line break, `;`, `&`, `|`, a backtick, or MAX_USER
* characters, so an unmatched one falls back to the plain word end and stays bounded.
*/
function escapedQuoteEnd(input, from) {
	if (input.charAt(from) !== "\\") return from;
	const quote = input.charAt(from + 1);
	if (quote !== "\"" && quote !== "'") return from;
	const stop = Math.min(input.length, from + MAX_USER);
	for (let i = from + 2; i < stop; i++) {
		const ch = input.charAt(i);
		if (ch === "\n" || ch === "\r" || ch === "\"") break;
		if (ch === "\\" && input.charAt(i + 1) === quote) return i + 2;
		if (ch === "\\") i++;
	}
	return from;
}
/** Marks a shell word as a password, dropping quotes that wrap all of it. */
function pushPassword(input, from, to, out) {
	let start = from;
	let end = to;
	const closeEnd = escapedQuoteEnd(input, start);
	if (closeEnd > start) {
		start += 2;
		end = closeEnd - 2;
		if (!isPlaceholder(input, start, end)) out.push({
			start,
			end,
			kind: "sensitive-value"
		});
		return;
	}
	const first = input.charAt(start);
	if ((first === "\"" || first === "'") && end - start >= 2 && quotedEnd(input, start + 1, first) === end - 1) {
		start += 1;
		end -= 1;
	}
	if (!isPlaceholder(input, start, end)) out.push({
		start,
		end,
		kind: "sensitive-value"
	});
}
/**
* End of an unquoted pair value: at a comma or bracket, except that a marker or reference
* (a sealed number leaves `"value":[REDACTED:sensitive-value]}`) ends where it ends, and
* anything glued to it (`[REDACTED:x]hunter2`) stays part of the value.
*/
function pairValueEnd(input, value) {
	const ref = referenceLength(input, value.start);
	if (ref === 0) return value.looseEnd;
	const after = value.start + ref;
	return after >= value.end || SYNTAX_STOP.has(input.charAt(after)) ? after : value.end;
}
/**
* End of the `{...}` or `[...]` that opens at `at`, and whether it closed: quote-aware,
* counting both bracket kinds. One that never closes runs to the end of `limit`.
*/
function balancedEnd(input, at, limit) {
	const stop = Math.min(input.length, limit);
	let depth = 0;
	let quote = "";
	for (let i = at; i < stop; i++) {
		const ch = input.charAt(i);
		if (quote !== "") {
			if (ch === "\\") i += 1;
			else if (ch === quote) quote = "";
		} else if (ch === "\"" || ch === "'") quote = ch;
		else if (ch === "{" || ch === "[") depth += 1;
		else if ((ch === "}" || ch === "]") && --depth === 0) return {
			end: i + 1,
			closed: true
		};
	}
	return {
		end: stop,
		closed: false
	};
}
/**
* Reads the value of a pair at `at`: a string, a number, or a whole object or array,
* looking no further than `limit`.
*/
function readPairValue(input, ends, at, limit) {
	const first = input.charAt(at);
	if ((first === "{" || first === "[") && referenceLength(input, at) === 0) {
		const { end, closed } = balancedEnd(input, at, limit);
		return {
			start: at,
			end,
			next: end,
			closed
		};
	}
	const value = readValue(input, at, ends);
	if (value.quoted) {
		const closed = input.charAt(value.end) === first && value.end < limit;
		return {
			start: value.start,
			end: value.end,
			next: closed ? value.end + 1 : value.end,
			closed
		};
	}
	const end = pairValueEnd(input, value);
	if (input.slice(value.start, end) === "null") return null;
	return {
		start: value.start,
		end,
		next: end,
		closed: end <= limit
	};
}
/**
* Masks the value of a text `{"name": "DB_PASSWORD", "value": ...}` pair, in either
* property order. The two properties must sit next to each other, as `JSON.stringify` and
* Kubernetes manifests write them; a property in between ends the match.
*/
function findNameValuePairs(input, ends, out) {
	let maskedUntil = 0;
	const anchors = [];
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
		if (!isPlaceholder(input, value.start, value.end)) out.push({
			start: value.start,
			end: value.end,
			kind: "sensitive-value"
		});
	}
	if (anchors.length === 0) return;
	const starts = [...input.matchAll(VALUE_KEY)].map((m) => m.index + m[0].length);
	let budget = PAIR_SCAN_BUDGET;
	for (const { comma } of anchors) for (let k = 0; k < starts.length && (starts[k] ?? 0) < comma; k++) {
		const at = starts[k] ?? 0;
		if (budget <= 0) {
			out.push({
				start: starts[0] ?? at,
				end: comma,
				kind: "sensitive-value"
			});
			break;
		}
		const value = readPairValue(input, ends, at, comma);
		budget -= (value?.next ?? comma) - at + 1;
		if (value === null || !value.closed || !/^\s*$/.test(input.slice(value.next, comma))) continue;
		if (!isPlaceholder(input, value.start, value.end)) out.push({
			start: value.start,
			end: value.end,
			kind: "sensitive-value"
		});
		break;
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
function findObjectPairs(input, ends, out) {
	const frames = [];
	const doubleEnds = quoteEnds(input, "\"");
	const singleEnds = quoteEnds(input, "'", true);
	const sensitive = /* @__PURE__ */ new Set();
	const values = [];
	let nextFrame = 0;
	const unpaired = /* @__PURE__ */ new Map();
	const skipSpace = (at) => {
		let i = at;
		while (i < input.length && /\s/.test(input.charAt(i))) i++;
		return i;
	};
	let i = 0;
	while (i < input.length) {
		const ch = input.charAt(i);
		i += 1;
		if (ch === "{" || ch === "[") frames.push(nextFrame++);
		else if (ch === "}" || ch === "]") frames.pop();
		else if ((ch === "\"" || ch === "'") && i > (unpaired.get(ch) ?? -1)) {
			const close = (ch === "\"" ? doubleEnds : singleEnds)[i] ?? input.length;
			if (input.charAt(close) !== ch) {
				unpaired.set(ch, close);
				continue;
			}
			const colon = skipSpace(close + 1);
			const frame = frames.at(-1);
			if (input.charAt(colon) !== ":" || frame === void 0) continue;
			const key = input.slice(i, close).toLowerCase();
			const at = skipSpace(colon + 1);
			if (key === "value") values.push({
				frame,
				at
			});
			else if (key === "name" || key === "key") {
				const quote = input.charAt(at);
				if (quote === "\"" || quote === "'") {
					const end = (quote === "\"" ? doubleEnds : singleEnds)[at + 1] ?? input.length;
					if (input.charAt(end) === quote) {
						const name = input.slice(at + 1, end);
						if (PAIR_NAME_TEXT.test(name) && isSensitiveName(name)) sensitive.add(frame);
					}
				}
			}
			const opener = input.charAt(at);
			const valueClose = opener === "\"" ? doubleEnds[at + 1] : opener === "'" ? singleEnds[at + 1] : void 0;
			i = valueClose !== void 0 && input.charAt(valueClose) === opener ? valueClose + 1 : colon + 1;
		}
	}
	let maskedUntil = 0;
	for (const { frame, at } of values) {
		if (at < maskedUntil || !sensitive.has(frame)) continue;
		const value = readPairValue(input, ends, at, input.length);
		if (value === null) continue;
		maskedUntil = value.next;
		if (value.end > value.start && !isPlaceholder(input, value.start, value.end)) out.push({
			start: value.start,
			end: value.end,
			kind: "sensitive-value"
		});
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
function findUserFlags(input, out) {
	let maskedUntil = 0;
	for (const match of input.matchAll(USER_FLAG)) {
		if (match.index < maskedUntil) continue;
		const at = match.index + match[0].length;
		if (input.charAt(at) === "-" || input.charAt(at) === ")") continue;
		const separator = userSeparator(input, at);
		if (separator === null) continue;
		const { colon, quote } = separator;
		let start = colon + 1;
		let end;
		if (quote === "") {
			end = shellWordEnd(input, start);
			const first = input.charAt(start);
			if ((first === "\"" || first === "'") && end - start >= 2 && quotedEnd(input, start + 1, first) === end - 1) {
				start += 1;
				end -= 1;
			}
		} else {
			const close = quotedEnd(input, start, quote);
			if (input.charAt(close) !== quote) end = close;
			else {
				end = shellWordEnd(input, close + 1);
				if (end === close + 1) end = close;
			}
		}
		if (isPlaceholder(input, start, end)) continue;
		out.push({
			start,
			end,
			kind: "basic-auth"
		});
		maskedUntil = end;
	}
}
/**
* The colon ending the user name in the shell word at `at`, and the quote open
* around it ("" if none). Looks at most MAX_USER characters ahead, skips complete
* references (`$(id -u)`, `${USER:-x}`) outside quotes, and gives null if the word
* ends first.
*/
function userSeparator(input, at) {
	const stop = Math.min(input.length, at + MAX_USER);
	let quote = "";
	let i = at;
	while (i < stop) {
		const ch = input.charAt(i);
		if (quote !== "") {
			if (ch === "\n" || ch === "\r") return null;
			if (ch === ":") return {
				colon: i,
				quote
			};
			const escaped = ch === "\\" && quote === "\"";
			if (ch === quote) quote = "";
			i += escaped ? 2 : 1;
			continue;
		}
		if (ch === ":") return {
			colon: i,
			quote
		};
		if (ch === "\"" || ch === "'") {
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
* command separator outside quotes; an unterminated quote ends it at the line end. With `flat`
* set, quote characters are ordinary characters and do not group words.
*/
function shellWordEnd(input, at, flat = false) {
	let i = at;
	while (i < input.length) {
		const ch = input.charAt(i);
		if (!flat && (ch === "\"" || ch === "'")) {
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
		if (ch === "\\") {
			i += input.startsWith("\r\n", i + 1) ? 3 : 2;
			continue;
		}
		if (flat && (ch === "\"" || ch === "'")) {
			i += 1;
			continue;
		}
		if (UNQUOTED_STOP.has(ch) || /\s/.test(ch)) return i;
		i += 1;
	}
	return Math.min(i, input.length);
}
/**
* Index of the `quote` that closes a quoted segment whose text starts at `from`,
* or of the line end (or text end) if none. Backslash escapes inside double quotes.
*/
function quotedEnd(input, from, quote) {
	let j = from;
	while (j < input.length) {
		const ch = input.charAt(j);
		if (ch === quote || ch === "\n" || ch === "\r") return j;
		j += ch === "\\" && quote === "\"" ? 2 : 1;
	}
	return input.length;
}
/**
* For each index, what `quotedEnd(input, index, quote)` returns, from one backward pass, so
* the close of any quoted segment is found in O(1) even in a long run of escaped quotes.
* `escapes` makes a backslash escape inside single quotes too (JSON-like text); shell rules
* leave it false, since a shell does not escape inside single quotes.
*/
function quoteEnds(input, quote, escapes = false) {
	const n = input.length;
	const ends = new Int32Array(n + 2);
	ends[n] = n;
	ends[n + 1] = n;
	for (let j = n - 1; j >= 0; j--) {
		const ch = input.charAt(j);
		if (ch === quote || ch === "\n" || ch === "\r") ends[j] = j;
		else ends[j] = ends[j + (ch === "\\" && (quote === "\"" || escapes) ? 2 : 1)] ?? n;
	}
	return ends;
}
/** Masks from the first parameter of a parameterized Authorization scheme to the line end. */
function findAuthParams(input, out) {
	let coveredUntil = 0;
	for (const match of input.matchAll(AUTH_PARAMS)) {
		const start = match.index + match[0].length;
		if (start < coveredUntil) continue;
		let end = start;
		while (end < input.length && input.charAt(end) !== "\n" && input.charAt(end) !== "\r") end++;
		coveredUntil = end;
		if (end > start) out.push({
			start,
			end,
			kind: "bearer-token"
		});
	}
}
/**
* Decides whether an assigned value is masked. A sensitive name masks any real
* value when the assignment form is unambiguous (quoted, or `NAME=value`); in looser
* forms (`name: value`, `name = value`, `--name value`) the value must also look like
* a credential, so prose and code such as `token = getToken()` stay readable. Any
* name masks a high-entropy value.
*/
function classify(input, name, value, strict, out) {
	const { start, end } = value;
	if (isPlaceholder(input, start, end)) return;
	const sensitive = isSensitiveName(name);
	if (sensitive && strict) {
		out.push({
			start,
			end,
			kind: "sensitive-value"
		});
		return;
	}
	classifyLoose(input, start, value.looseEnd, sensitive, out);
}
function classifyLoose(input, start, end, sensitive, out) {
	if (end - start > 256) return;
	const text = input.slice(start, end);
	if (sensitive && (looksLikeCredential(text) || isHighEntropyToken(text))) out.push({
		start,
		end,
		kind: "sensitive-value"
	});
	else if (isHighEntropyToken(text)) out.push({
		start,
		end,
		kind: "high-entropy"
	});
}
/** Sorts and unions overlapping candidates; the union keeps the highest-priority kind. */
function merge(candidates) {
	candidates.sort((a, b) => a.start - b.start || b.end - a.end);
	const merged = [];
	for (const c of candidates) {
		const last = merged.at(-1);
		if (last !== void 0 && c.start < last.end) {
			last.end = Math.max(last.end, c.end);
			if (PRIORITY[c.kind] < PRIORITY[last.kind]) last.kind = c.kind;
		} else merged.push({ ...c });
	}
	return merged;
}
function applyMasks(input, masks) {
	let text = "";
	let at = 0;
	const spans = [];
	for (const { start, end, kind } of masks) {
		text += input.slice(at, start);
		const marker = maskMarker(kind);
		spans.push({
			kind,
			start,
			end,
			maskedStart: text.length,
			maskedEnd: text.length + marker.length
		});
		text += marker;
		at = end;
	}
	return {
		text: text + input.slice(at),
		spans
	};
}
// packages/adapters/src/redact/context.ts
const MAX_CODE_POINTS = 96;
const MAX_WRAPS = 8;
const MAX_PIECE = 512;
const WRAP = /[\s\u0085"'`\\+,;()[\]]+/u;
const ATTACHED_MASK = /[^\s(]\[REDACTED:|\[REDACTED:[a-z-]+\](?![,.;:!?)]*(?:\s|…?$))/u;
const LINE_BREAK = /[\r\n\v\f\u0085\u2028\u2029]/u;
const UNSAFE = /[\p{Cs}\uFFFD]/u;
const CONTROLS = /[\p{Cc}\p{Bidi_Control}]/gu;
const EMBEDDED_CONTROLS = /[^\s\p{Cc}\p{Bidi_Control}][[\p{Cc}\p{Bidi_Control}]--[\t\r\n\v\f\u0085]]+[^\s\p{Cc}\p{Bidi_Control}]/v;
const HIDDEN_BOUNDARY = /[[\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zs}\u2800]--[ \p{Bidi_Control}]]/v;
const NON_ASCII_EMOJI = /(?=\P{ASCII})\p{RGI_Emoji}/gv;
const AMBIGUOUS_TAB = /\S *\t[ \t]*\S/u;
/** Tokens whose whole extent the format fixes. Any other match may leave part of a value behind. */
const FIXED_FORMATS = /* @__PURE__ */ new Set([
	"private-key",
	"anthropic-key",
	"openai-key",
	"github-token",
	"aws-access-key",
	"slack-token",
	"stripe-key",
	"jwt"
]);
const QUOTING = /["'`\\]|\$\{[^{}\s]{0,64}\}|\$[@*]|\$\(\)/g;
const BETWEEN_STRINGS = /["'`][\s\u0085\\+,;.&()[\]]*["'`]/gu;
/** The readings of a line that a shell or a program could make by joining its pieces. */
const readings = (line) => [
	line,
	line.replace(QUOTING, ""),
	line.replace(BETWEEN_STRINGS, "").replace(QUOTING, "")
];
const CREDENTIAL_USE = [
	/(?:^|[^A-Za-z0-9])(?:-[uU]|--(?:proxy-)?user)/u,
	/(?:^|[^A-Za-z0-9])-a[\s=]{0,8}[^\s:/]{1,128}:\S/u,
	/(?:^|[^A-Za-z0-9])--?(?:pass(?:in|out)?|pwd?|storepass|keypass|auth|cookie|from-literal|[a-z]{0,32}-?stdin)(?![A-Za-z])/u,
	/(?:^|[^A-Za-z0-9])--?pass(?:word|wd|phrase|code)/iu,
	/\bidentified\s+(?:by|with)\b/iu,
	/(?<![A-Za-z$])(?:(?:pw|pwd|pass)=|(?:pw|pwd):)/iu,
	/sqlplus|masterauth|chpasswd|mkpasswd|openssl +passwd|xfreerdp|securestring|\bnet +use\b|\bsecrets? +(?:set|put)\b/iu,
	/(?<![A-Za-z])AUTH\s+\S/u,
	/redis-cli(?![A-Za-z])[^\n]{0,256}\sauth\s/iu,
	/(?<![A-Za-z])basic\s+(?=[A-Za-z0-9+/]{0,512}?[0-9+=])[A-Za-z0-9+/=]{8}/iu,
	/:\/\/[^\s/@:[]*:(?![0-9]{1,5}(?![^\s/?#)\]>.,;"'`]))/u
];
const CREDENTIAL_PROGRAM = /mysql|mariadb|sshpass|(?:curl|wget|login|redis-cli|mongo[a-z]{0,12}|sqlcmd|bcp|useradd|usermod|rdesktop|htpasswd|smbclient|ldap[a-z]{0,12}|keytool|zip|7z[a-z]?|rar|openssl|ssh-keygen|sudo)(?![A-Za-z0-9])/iu;
const ANY_FLAG = /(?:^|[^A-Za-z0-9])-[A-Za-z-]/u;
const NAMED = /(-{1,2})?([A-Za-z_][A-Za-z0-9_.-]*)((?:\[[^\]\s]{0,32}\])?\]?\s*[+?]?[=:])?/gu;
const PRIVATE_KEY_HEADER = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/gu;
const MARKER = /\[REDACTED:[a-z-]{1,32}\]/gu;
const TOKEN_START = /(?<![A-Za-z0-9])(?:gh[pousr]_|github_pat_|sk-(?!learn)|[srp]k_(?:live|test)_|(?:xox[a-z]|xapp)-|eyJ[A-Za-z0-9]|(?:AKIA|ASIA|ABIA|ACCA)(?![a-z]))/u;
const KEY_WORDS = /(?<![A-Za-z])(api|access|private|secret|client|encryption|signing)[ -]+(?=keys?(?![A-Za-z]))/giu;
const CREDENTIAL_WORD = /^(?:bearer|passcode|(?:.*[^A-Za-z])?(?:password|passwd|passphrase|passcode|secret|[a-z]+_key)s)$/iu;
const JOINED_PASS = /(?<!(?:^|[^A-Za-z])(?:by|com|encom|over|sur|tres|under))(?<=[A-Za-z0-9])pass$/iu;
const FEATURE = /\s+(?:reset|counter|count|counts|copy|page|screen|dialog|form|flow|support|handling|refresh|rotation|expiry|expiration|validation|policy|rules|strength|manager|managers|usage|budget|limit|limits|docs|bug|endpoint|storage|hashing|parser)(?=[,.;:!?)]*(?:\s|…?$))/iuy;
const FEATURE_VALUE = /(?<![A-Za-z])(?:codes?|links?|pins?|otp|keys?|tokens?)(?![A-Za-z])|(?:[0-9][ .-]{0,2}){3}|[\\/]\S/iu;
const FEATURE_FIELD = /[:=]\s{0,8}\S{1,256}\s*$/u;
const FEATURE_MARK = "";
const VALUE_FIELD = /(?<![A-Za-z])value["'`]?\s*[:=]/iu;
const CONTINUATION = /\||[\\&]$/u;
const TOKEN_RUN = /[A-Za-z0-9+/=_-]{20,256}/gu;
/** A random-looking run. The redactor's own scan judges each side of an inner `=` alone. */
const hasOpaqueRun = (line) => (line.match(TOKEN_RUN) ?? []).some(isHighEntropyToken);
/**
* How a text mentions credentials: not at all, only as the name of a feature with nothing beside
* it that could be a secret, or in a way that may pass one.
*/
function credentialMention(value) {
	const text = value.replace(PRIVATE_KEY_HEADER, "").replace(MARKER, "").replace(KEY_WORDS, "$1_").replace(/(?<![A-Za-z])bearer\s+(?=token(?![A-Za-z]))/giu, "bearer_");
	let rest = "";
	let from = 0;
	for (const match of text.matchAll(NAMED)) {
		const [whole, flag, name = "", assigned] = match;
		if (assigned && /(?:cookie|(?:^|[_-])auth)$/iu.test(name)) return "passes";
		const word = name.replace(/(?<![._-])[._-]+$/u, "");
		if (!isSensitiveName(word) && !CREDENTIAL_WORD.test(word) && !JOINED_PASS.test(word)) continue;
		if (flag || assigned || text.charAt(match.index - 1) === "<") return "passes";
		FEATURE.lastIndex = match.index + whole.length;
		if (!FEATURE.test(text)) return "passes";
		rest += text.slice(from, match.index) + FEATURE_MARK;
		from = FEATURE.lastIndex;
	}
	if (from === 0) return "none";
	rest += text.slice(from);
	return rest.split(LINE_BREAK).some((line) => {
		const at = line.indexOf(FEATURE_MARK);
		return at !== -1 && (FEATURE_VALUE.test(line) || FEATURE_FIELD.test(line.slice(at)));
	}) ? "passes" : "feature";
}
/** A basic header value decodes to `user:password`. `basic authentication` does not. */
function hasBasicPair(line) {
	for (const [, value = ""] of line.matchAll(/(?<![A-Za-z])basic\s+([A-Za-z0-9+/]{4,})/giu)) try {
		if (atob(value.slice(0, value.length - (value.length % 4 === 1 ? 1 : 0))).includes(":")) return true;
	} catch {}
	return false;
}
/** A word such as `user:password@host`, with or without a URL scheme. */
function hasUserInfo(line) {
	return line.split(/\s+/u).some((word) => {
		const colon = word.indexOf(":");
		return colon !== -1 && word.lastIndexOf("@") > colon + 1;
	});
}
/**
* True when a line may pass a credential. The line is then omitted, not parsed: shells allow too
* many spellings of one argument to prove that a mask covers all of it.
*/
function mayPassCredential(first) {
	if (first.includes("$'") || first.includes("$\"")) return true;
	return readings(first).some((line) => CREDENTIAL_USE.some((pattern) => pattern.test(line)) || CREDENTIAL_PROGRAM.test(line) && ANY_FLAG.test(line) || hasUserInfo(line) || hasBasicPair(line) || credentialMention(line) === "passes");
}
/** True when a character could hide or create a credential boundary. */
function hasAmbiguousContextText(value) {
	return EMBEDDED_CONTROLS.test(value) || AMBIGUOUS_TAB.test(value) || HIDDEN_BOUNDARY.test(value) && HIDDEN_BOUNDARY.test(value.replace(NON_ASCII_EMOJI, ""));
}
function maskAtBoundary(masked, boundary) {
	const last = masked.spans.findLast((span) => span.start < boundary);
	const end = last === void 0 ? boundary : last.maskedEnd + Math.max(0, boundary - last.end);
	return masked.text.slice(0, end);
}
function normalizeControls(value) {
	return value.replaceAll("	", " ").replace(CONTROLS, "");
}
const mayShowToken = (text) => readings(text).some((line) => TOKEN_START.test(line) || hasOpaqueRun(line) || redactText(line).spans.length > 0);
/** `text` with an ellipsis, less any last words that no longer read as harmless without the rest. */
function clipWords(text) {
	let kept = text.trimEnd();
	while (kept !== "") {
		const line = `${kept}…`;
		if (!mayPassCredential(line) && !mayShowToken(line) && !hasAmbiguousContextText(line)) return line;
		kept = kept.slice(0, Math.max(0, kept.lastIndexOf(" "))).trimEnd();
	}
}
/** An optional local excerpt: the first line, or nothing when it may pass a credential. */
function localLine(value) {
	if (typeof value !== "string") return void 0;
	const lineBreak = value.search(LINE_BREAK);
	const boundary = lineBreak === -1 ? value.length : lineBreak;
	const first = value.slice(0, boundary);
	if (UNSAFE.test(first) || first.trim() === "" || hasAmbiguousContextText(value)) return;
	const plain = normalizeControls(first);
	if (boundary < value.length && (VALUE_FIELD.test(plain) || CONTINUATION.test(plain.trimEnd()) || mayPassCredential(value.slice(boundary))) || mayPassCredential(plain)) return void 0;
	if (FEATURE_VALUE.test(plain) && credentialMention(value.slice(boundary)) !== "none") return;
	const redacted = redactText(value.replaceAll("", "\n"));
	if (redacted.spans.some(({ start, kind }) => start < boundary && !FIXED_FORMATS.has(kind))) return;
	const pieces = (text) => text.replace(BETWEEN_STRINGS, "").split(WRAP).filter((piece) => /[^.&]/u.test(piece));
	let joined = pieces(first).at(-1)?.slice(-512) ?? "";
	const from = first.lastIndexOf(joined);
	const masked = from !== -1 && redacted.spans.some((span) => span.start <= from && span.end > from && /^[?!]*$/u.test(first.slice(span.end, from + joined.length)));
	const later = value.slice(boundary, boundary + MAX_PIECE * MAX_WRAPS);
	for (const next of masked ? [] : pieces(later).slice(0, MAX_WRAPS)) {
		const held = joined.length;
		joined += next.slice(0, MAX_PIECE);
		if (hasOpaqueRun(joined) || redactText(joined).spans.some((span) => span.start < held)) return;
	}
	const text = normalizeControls(maskAtBoundary(redacted, boundary)).trim();
	if (ATTACHED_MASK.test(text)) return void 0;
	if (text === "" || mayShowToken(text)) return void 0;
	let points = 0;
	let offset = 0;
	let clipAt = 0;
	for (const point of text) {
		if (points === MAX_CODE_POINTS) {
			const cut = [...text.matchAll(MARKER)].find(({ index, 0: mask }) => index < clipAt && index + mask.length > clipAt);
			return clipWords(text.slice(0, cut?.index ?? clipAt));
		}
		clipAt = offset;
		offset += point.length;
		points += 1;
	}
	return text;
}
// packages/adapters/src/claude-code/core/ids.ts
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.@-]*$/;
/**
* True when `value` can be copied into an ID field. ID fields are stored unmasked (events.md
* "Masking"), so a value the redactor would mask is refused rather than stored.
*/
function isHookId(value, max) {
	return typeof value === "string" && value.length <= max && ID_PATTERN.test(value) && redactText(value).spans.length === 0;
}
// apps/cli/src/commands/install-settings.ts
/** The async command-hook events of ARCHITECTURE.md 8.1. PermissionRequest is the bridge's. */
const HOOK_EVENTS = [
	"SessionStart",
	"SessionEnd",
	"UserPromptSubmit",
	"PreToolUse",
	"PostToolUse",
	"PostToolUseFailure",
	"Notification",
	"Stop",
	"StopFailure",
	"SubagentStart",
	"SubagentStop",
	"TeammateIdle",
	"TaskCreated",
	"TaskCompleted",
	"Elicitation"
];
/** Codex telemetry hook events, grouped by whether the caller waits for delivery. */
const CODEX_ASYNC_EVENTS = [
	"SessionStart",
	"UserPromptSubmit",
	"PreToolUse",
	"PostToolUse",
	"Stop",
	"Interrupt",
	"SubagentStart",
	"PostModelRequest"
];
const CODEX_SYNC_EVENTS = ["SessionEnd", "SubagentStop"];
/** The route of the permission bridge, appended to the engine URL. */
const BRIDGE_ROUTE = "/v1/bridge/claude-code/permission";
/** File name of the installed shim. Distinctive, because it is how entries are recognized. */
const SHIM_NAME = "taskville-claude-code-shim.sh";
const CONTEXT_SHIM_NAME = "taskville-claude-code-context.sh";
/** The `otelHeadersHelper` script (M5.12): prints the Authorization header from the home's token. */
const OTEL_HELPER_NAME = "taskville-claude-code-otel-headers.sh";
const QUOTED = `'(?:[^']|'\\\\'')*'`;
const ABSOLUTE_QUOTED = `'/(?:[^']|'\\\\'')*'`;
function commandMarker(name, mode) {
	const prefix = `^(?:TASKVILLE_HOME=${QUOTED} )?(?:TASKVILLE_URL=${QUOTED} )?`;
	const shim = `'(?:[^']|'\\\\'')*/${name.replaceAll(".", "\\.")}'`;
	const paths = ` ${ABSOLUTE_QUOTED} '(?:[^']|'\\\\'')*/hooks/context-filter\\.mjs'`;
	const context = ` --context (?:SessionStart${paths}|UserPromptSubmit${paths}(?: --prompt-line)?)`;
	const suffix = mode === "shim" ? `(?: --tool|${context})?` : mode === "context" ? context : "";
	return new RegExp(`${prefix}${shim}${suffix}(?![\\s\\S])`);
}
commandMarker(SHIM_NAME, "shim");
commandMarker(CONTEXT_SHIM_NAME, "context");
new RegExp(`^http://(?:127\\.0\\.0\\.1|localhost):[0-9]{1,5}${BRIDGE_ROUTE}$`);
/**
* The first key that appears twice in one object of `text`, which must already be valid JSON.
* A small scanner: strings are skipped as literals, and only object keys are compared, decoded.
*/
function duplicateKey(text) {
	const stack = [];
	let i = 0;
	while (i < text.length) {
		const ch = text[i];
		if (ch === "\"") {
			let j = i + 1;
			while (j < text.length && text[j] !== "\"") j += text[j] === "\\" ? 2 : 1;
			const top = stack.at(-1);
			if (top?.expectKey) {
				const key = JSON.parse(text.slice(i, j + 1));
				if (top.keys.has(key)) return key;
				top.keys.add(key);
				top.expectKey = false;
			}
			i = j + 1;
			continue;
		}
		if (ch === "{") stack.push({
			object: true,
			keys: /* @__PURE__ */ new Set(),
			expectKey: true
		});
		else if (ch === "[") stack.push({
			object: false,
			keys: /* @__PURE__ */ new Set(),
			expectKey: false
		});
		else if (ch === "}" || ch === "]") stack.pop();
		else if (ch === ",") {
			const top = stack.at(-1);
			if (top?.object === true) top.expectKey = true;
		}
		i += 1;
	}
}
new RegExp(`^TASKVILLE_HOME=${QUOTED} TASKVILLE_URL='http://127\\.0\\.0\\.1:([0-9]{1,5})' '(?:[^']|'\\\\'')*/${OTEL_HELPER_NAME.replaceAll(".", "\\.")}'$`);
// apps/cli/src/hooks/context-filter.mjs
const [, , event, source, limit, optIn] = process.argv;
const telemetry = new Set(source === "claude-code" ? HOOK_EVENTS : source === "codex" ? [...CODEX_ASYNC_EVENTS, ...CODEX_SYNC_EVENTS] : []);
const cap = Number(limit);
const input = Buffer.allocUnsafe(cap + 1);
const deadline = Date.now() + 1e3;
const MAX_ROLE_CODE_POINTS = 200;
const timer = setTimeout(() => process.kill(process.pid, "SIGKILL"), 1e3);
let size = 0;
function isUnsafeContext(value, separator) {
	return hasAmbiguousContextText(value) || redactText(value).spans.length > 0 || value.split(separator).some((part) => part !== "" && redactText(part).spans.length > 0);
}
function isSafeClaudeRole(role) {
	if (typeof role !== "string" || role.length > 400) return false;
	return role.trim() !== "" && [...role].length <= MAX_ROLE_CODE_POINTS && !/[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(role) && !isUnsafeContext(role, /[\s:/\\]+/u);
}
function project(text) {
	const value = JSON.parse(text);
	if (value === null || Array.isArray(value) || typeof value !== "object") return null;
	if (duplicateKey(text) !== void 0) return null;
	const hook = value.hook_event_name;
	const legacy = event === "legacy";
	if (hook !== "UserPromptSubmit" && hook !== "SessionStart") {
		if (!legacy || !telemetry.has(hook) || [
			"prompt",
			"session_title",
			"promptLine"
		].some((key) => Object.hasOwn(value, key))) return null;
		if (!Object.hasOwn(value, "title")) return text.replace(/[\r\n]/g, "");
		if (source !== "claude-code" || hook !== "Notification") return null;
		delete value.title;
		return JSON.stringify(value);
	}
	if (!legacy && hook !== event) return null;
	if (!legacy && hook === "UserPromptSubmit" && source === "claude-code" && typeof value.prompt === "string" && /^[\s\u0085]*<task-notification>/u.test(value.prompt)) return;
	if (!isHookId(value.session_id, 100)) return null;
	const helper = Object.hasOwn(value, "agent_id");
	if (helper && !isHookId(value.agent_id, 64)) return null;
	const payload = {
		hook_event_name: hook,
		session_id: value.session_id
	};
	const cwd = value.cwd;
	if (typeof cwd === "string") {
		const absolute = cwd.startsWith("/");
		if (absolute && (cwd.length > 4096 || /[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u.test(cwd))) return null;
		if (cwd.length <= 4096) {
			if (isUnsafeContext(cwd, "/")) return null;
			if (absolute) payload.cwd = cwd;
		}
	}
	if (helper) payload.agent_id = value.agent_id;
	if (legacy || hook === "SessionStart") {
		if ([
			"startup",
			"resume",
			"clear",
			"compact"
		].includes(value.source)) payload.source = value.source;
		const role = value.agent_type;
		if (source === "claude-code" && hook === "SessionStart" ? isSafeClaudeRole(role) : isHookId(role, MAX_ROLE_CODE_POINTS)) payload.agent_type = role;
	}
	if (legacy || helper) return JSON.stringify(payload);
	if (hook === "UserPromptSubmit") {
		if (optIn === "--prompt-line") payload.promptLine = localLine(value.prompt);
	} else payload.title = localLine(value.session_title);
	return JSON.stringify(payload);
}
function next(error, count) {
	if (error) process.exit(1);
	size += count;
	if (size > cap) {
		clearTimeout(timer);
		process.stdout.write("oversized");
		return;
	}
	if (count !== 0) {
		read(0, input, size, input.length - size, null, next);
		return;
	}
	clearTimeout(timer);
	const remaining = deadline - Date.now();
	if (remaining <= 0) process.exit(1);
	try {
		const text = new TextDecoder("utf-8", { fatal: true }).decode(input.subarray(0, size));
		const payload = runInNewContext("project(text)", {
			project,
			text
		}, { timeout: remaining });
		if (payload === null) process.exitCode = 1;
		else if (payload !== void 0) process.stdout.write(payload);
	} catch {
		process.exitCode = 1;
	}
}
read(0, input, size, input.length, null, next);
export {};
