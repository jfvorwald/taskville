// Taskville's hook program (M13.03): on Windows it does the work of the shell shims, run by the
// same Node as the engine, with no shell, curl or Git Bash. It keeps their rules
// (apps/cli/docs/hooks-security.md); test/shim/both-ways.test.ts holds both to one table.
//
//   node taskville-hook.mjs <claude-code|codex> tool       <home> <url> <sid>
//   node taskville-hook.mjs <claude-code|codex> context    <home> <url> <sid> <event> [--prompt-line]
//   node taskville-hook.mjs codex               permission <home> <url> <sid>
//
// Everything it needs is an argument, because an agent cannot set variables for one hook. <sid> is
// the SID of the home's owner on Windows, and "-" elsewhere. It always exits 0 and prints nothing,
// but for the permission answer the engine wrote.

import { spawnSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  accessSync,
  appendFileSync,
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { Agent, request } from "node:http";
import { join, resolve } from "node:path";

const CAP = 5 * 1024 * 1024 - 1024;
const PERMISSION_CAP = 1024 * 1024;
const ANSWER_CAP = 6400;
const LOCK_TRIES = 20;
const LOCK_NAP_MS = 50;
/** How long input that nothing needs is still read for, before the hook ends. */
const DRAIN_MS = 500;
/** 32 bytes in base64url: the engine's key in its record (apps/engine/src/auth/proof.ts). */
const PROOF_BYTES = /^[A-Za-z0-9_-]{43}$/;
const WINDOWS = process.platform === "win32";

const ALLOW =
  '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}';
const DENY_HEAD =
  '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"';
const DENY_TAIL = '"}}}';

const [provider, mode, homeArg, urlArg, sid, event, optIn] = process.argv.slice(2);

// --- Files and directories --------------------------------------------------

function stats(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * True when nobody but the owner can write the directory or file. On Windows the mode says nothing
 * (it is always 0666), so the access list decides: only the owner, SYSTEM and Administrators may
 * have an entry that allows anything. icacls /save writes the list with SIDs, which no display
 * language changes. It does not write the owner; the installer and the engine check that.
 */
function onlyOurs(path, found, home) {
  if (!WINDOWS) {
    return found.uid === process.geteuid() && (found.mode & 0o022) === 0;
  }
  // A program found from the working folder would answer for itself.
  const root = process.env.SystemRoot ?? "";
  if (!/^[A-Za-z]:[\\/]/.test(root)) return false;
  const saved = join(home, `.acl-${randomUUID()}`);
  try {
    const icacls = join(root, "System32", "icacls.exe");
    const ran = spawnSync(icacls, [path, "/save", saved, "/q"], {
      stdio: "ignore",
      timeout: 2000,
      windowsHide: true,
    });
    if (ran.status !== 0) return false;
    return allowsOnly(readFileSync(saved, "utf16le").split("\n")[1]?.trim() ?? "", sid);
  } finally {
    rmSync(saved, { force: true });
  }
}

/** Whether an access list in SDDL allows nothing to anybody else. Unread is not allowed. */
function allowsOnly(sddl, owner) {
  const list = /^D:[A-Z]*((?:\([^()]*\))+)$/.exec(sddl)?.[1];
  if (list === undefined || !/^S-1-[0-9-]+$/.test(owner)) return false;
  const trusted = ["SY", "BA", "S-1-5-18", "S-1-5-32-544", owner];
  // LA is how SDDL writes the built-in administrator, account 500 of this computer.
  if (owner.endsWith("-500")) trusted.push("LA");
  return list
    .slice(1, -1)
    .split(")(")
    .every((entry) => {
      const fields = entry.split(";");
      return fields.length === 6 && (fields[0] === "D" || trusted.includes(fields[5]));
    });
}

/** The path is a directory, or a file, that is what it says and ours. A junction is a link. */
function isPrivate(path, home, kind = "isDirectory") {
  const found = stats(path);
  if (found === undefined || found.isSymbolicLink() || !found[kind]()) return false;
  return onlyOurs(path, found, home);
}

/**
 * The Taskville home, absolute. A network share cannot be judged, so it is none. On Windows it is
 * never made here: a folder Node makes takes its parent's access list, and only the installer and
 * the engine set one.
 */
function homeDirectory(create) {
  if (!homeArg || (WINDOWS && /^[\\/]{2}/.test(homeArg))) return undefined;
  const home = resolve(homeArg);
  if (create && !WINDOWS && stats(home) === undefined) {
    mkdirSync(home, { recursive: true, mode: 0o700 });
  }
  return isPrivate(home, home) ? home : undefined;
}

/** A file's bytes from the start, at most `most` of them; a link or another kind is none. */
function readSmall(path, most = 4096) {
  if (stats(path)?.isFile() !== true) return undefined;
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const bytes = Buffer.alloc(most);
    return bytes.toString("utf8", 0, readSync(fd, bytes, 0, most, null));
  } finally {
    closeSync(fd);
  }
}

// --- Input ------------------------------------------------------------------

function read(fd, into) {
  for (;;) {
    try {
      return readSync(fd, into, 0, into.length, null);
    } catch (error) {
      if (error.code === "EOF") return 0;
      if (error.code !== "EAGAIN") throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}

/** Standard input, at most one byte over `cap`, which says there was more. */
function input(cap) {
  const parts = [];
  const chunk = Buffer.alloc(65536);
  let size = 0;
  while (size <= cap) {
    const count = read(0, chunk);
    if (count === 0) break;
    parts.push(Buffer.from(chunk.subarray(0, count)));
    size += count;
  }
  return Buffer.concat(parts).subarray(0, cap + 1);
}

/**
 * Ends the hook once what is left of its input has been read, so that the agent does not write into
 * a closed pipe, and after `DRAIN_MS` where the input stays open, as the shell shims end. What was
 * printed is written first.
 */
function drainAndEnd() {
  const end = () => process.stdout.write("", () => process.exit(0));
  setTimeout(end, DRAIN_MS);
  try {
    process.stdin.on("end", end).on("error", end).resume();
  } catch {
    end();
  }
}

// --- The engine -------------------------------------------------------------

const origin = (url) =>
  url.replace(/(?<=.)\/+$/, "").replace(/^http:\/\/localhost:/, "http://127.0.0.1:");

/**
 * The one connection of a hook to the engine: no second is made, so what proved itself on it is what
 * the token is sent to. An agent of its own, so that no proxy of the environment is used.
 */
function oneConnection() {
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const connect = agent.createConnection.bind(agent);
  let made = false;
  agent.createConnection = (options, done) => {
    if (made) return void done(new Error("the connection is gone"));
    made = true;
    return connect(options, done);
  };
  return agent;
}

/** A request on that connection, to 127.0.0.1 alone, over at `until`. No redirect is followed. */
const toEngine = (engine, until, options, answered) =>
  request(
    {
      host: "127.0.0.1",
      port: engine.port,
      agent: engine.agent,
      signal: AbortSignal.timeout(Math.max(1, until - Date.now())),
      ...options,
    },
    answered,
  );

/**
 * Whether what answers holds `key`, the record's `proof`, which only this account can read
 * (contracts/http-api.md, `/health`). No token goes with the question.
 */
function proves(engine, at, key, until) {
  const challenge = randomBytes(32).toString("base64url");
  const mac = createHmac("sha256", Buffer.from(key, "base64url"));
  const wanted = Buffer.from(
    mac.update(`taskville-engine\n${at}\n${challenge}`).digest("base64url"),
  );
  return new Promise((done) => {
    const headers = { "taskville-challenge": challenge, "user-agent": "taskville-hook" };
    const sent = toEngine(engine, until, { path: "/health", headers }, (answer) => {
      const given = Buffer.from(String(answer.headers["taskville-proof"] ?? ""));
      const held = given.length === wanted.length && timingSafeEqual(given, wanted);
      // Read to its end, which frees the connection for what follows.
      answer.resume();
      answer.on("end", () => done(held));
      answer.on("error", () => done(false));
    });
    // On `close` too: a 101 ends a request with neither an answer nor an error.
    sent.on("error", () => done(false)).on("close", () => done(false));
    sent.end();
  });
}

/**
 * The recorded engine at the address this hook was installed with, once it has proven itself.
 * Undefined, and nothing is sent: no record, another address, no key, a process that is gone, a
 * wrong proof or none by `until`.
 */
async function provenEngine(home, until) {
  const target = origin(urlArg || "http://127.0.0.1:4807");
  const port = /^http:\/\/127\.0\.0\.1:([0-9]{1,5})$/.exec(target)?.[1];
  if (port === undefined) return undefined;
  let info;
  try {
    info = JSON.parse(readSmall(join(home, "engine.json")));
  } catch {
    return undefined;
  }
  // The record's own members, and no others: an inner object says nothing.
  const { url, pid, proof } = info ?? {};
  if (typeof url !== "string" || origin(url) !== target) return undefined;
  if (!Number.isInteger(pid) || pid <= 0 || pid > 9_999_999) return undefined;
  if (typeof proof !== "string" || !PROOF_BYTES.test(proof) || !isRunning(pid)) return undefined;
  const engine = { port: Number(port), agent: oneConnection() };
  return (await proves(engine, target, proof, until)) ? engine : undefined;
}

/**
 * Whether the process is there. EPERM says so, of one this account may not signal: its lock stays,
 * and as an engine it still has to prove itself (on Windows one run as administrator answers so).
 */
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function token(home, name) {
  const first = readSmall(join(home, name))?.split(/\r?\n/)[0] ?? "";
  return /^[A-Za-z0-9_-]{32,4000}$/.test(first) ? first : undefined;
}

/**
 * One POST to the engine that proved itself. Undefined for any failure; `keep` reads at most that
 * much of the answer.
 */
function post(engine, path, bearer, body, until, keep = 0) {
  return new Promise((done) => {
    const headers = {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
      "content-length": body.length,
      "user-agent": "taskville-hook",
    };
    const sent = toEngine(engine, until, { path, method: "POST", headers }, (answer) => {
      const status = answer.statusCode;
      const parts = [];
      let size = 0;
      const finish = (body) => {
        done({ status, body });
        sent.destroy();
      };
      if (keep === 0) return finish(undefined);
      answer.on("data", (part) => {
        parts.push(part);
        size += part.length;
        if (size > keep) finish(undefined);
      });
      answer.on("end", () => finish(Buffer.concat(parts)));
      answer.on("error", () => done(undefined));
    });
    sent.on("error", () => done(undefined)).on("close", () => done(undefined));
    sent.end(body);
  });
}

// --- The spool --------------------------------------------------------------
// The layout and the lock are the shims' (claude-code-shim.sh, "Spool").

function claim(dir) {
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch {
    return false;
  }
  try {
    writeFileSync(join(dir, "pid"), `${process.pid}\n`, { flag: "wx", mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

const owner = (dir) => (readSmall(join(dir, "pid")) ?? "").split("\n")[0];

function drop(dir) {
  rmSync(join(dir, "pid"), { force: true });
  try {
    rmdirSync(dir);
  } catch {
    // Somebody claimed it meanwhile.
  }
}

function breakStaleLock(lock) {
  const breaker = `${lock}.break`;
  if (!claim(breaker)) return false;
  try {
    const held = owner(lock);
    let stale = false;
    if (held === "") stale = Date.now() - (stats(lock)?.mtimeMs ?? Date.now()) > 60_000;
    else if (/^[0-9]+$/.test(held)) stale = !isRunning(Number(held));
    // The holder may have released and a live hook taken a new lock since the read.
    if (!stale || owner(lock) !== held) return false;
    const aside = `${lock}.${randomUUID()}`;
    renameSync(lock, aside);
    rmSync(aside, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  } finally {
    drop(breaker);
  }
}

function lockSpool(lock) {
  for (let tries = 0; tries < LOCK_TRIES; tries += 1) {
    if (claim(lock)) return true;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_NAP_MS);
  }
  return breakStaleLock(lock) && claim(lock);
}

/** Appends one line to the provider's file; false when another file has to take it. */
function appendToMain(spool, line) {
  const file = join(spool, `${provider}.jsonl`);
  const lock = join(spool, `${provider}.lock`);
  const usable = () => stats(file)?.isFile() !== false;
  if (!usable() || !lockSpool(lock)) return false;
  try {
    if (!usable()) return false;
    const found = stats(file);
    if (found !== undefined && !WINDOWS) {
      if (found.uid !== process.geteuid()) return false;
      chmodSync(file, 0o600);
    }
    const fd = openSync(
      file,
      constants.O_RDWR | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      // A torn last line (a killed writer) gets its LF, so it cannot swallow ours.
      const size = fstatSync(fd).size;
      const last = Buffer.alloc(1);
      if (size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 10) {
        appendFileSync(fd, "\n");
      }
      appendFileSync(fd, line);
    } finally {
      closeSync(fd);
    }
    return true;
  } catch {
    return false;
  } finally {
    if (owner(lock) === String(process.pid)) drop(lock);
  }
}

function keepInSpool(spool, line, id) {
  if (appendToMain(spool, line)) return;
  // Its own file: complete on arrival, because a rename is atomic within a directory.
  const temporary = join(spool, `.${provider}.${id}.tmp`);
  writeFileSync(temporary, line, { flag: "wx", mode: 0o600 });
  renameSync(temporary, join(spool, `${provider}.${id}.jsonl`));
}

// --- Events -----------------------------------------------------------------

/**
 * Sends one payload, or keeps it. `extra` marks input over the cap: its payload is null, and it is
 * never sent. The home and the spool are judged before anything is read from or written to them.
 */
async function deliver(payload, extra = "") {
  const home = homeDirectory(true);
  if (home === undefined) return;
  const spool = join(home, "spool");
  if (stats(spool) === undefined) {
    try {
      mkdirSync(spool, { mode: 0o700 });
    } catch {
      // Another hook may have made it first; the check below decides.
    }
  }
  if (!isPrivate(spool, home)) return;
  accessSync(spool, constants.W_OK);

  const id = randomUUID();
  const head = [
    Buffer.from('{"payload":'),
    payload,
    Buffer.from(`${extra},"sourceEventId":"${id}"`),
  ];
  // The proof and the event together: what an event waits for the engine at most.
  const until = Date.now() + 1000;
  const engine = extra === "" ? await provenEngine(home, until) : undefined;
  const bearer = engine === undefined ? undefined : token(home, "token");
  if (bearer !== undefined) {
    const body = Buffer.concat([...head, Buffer.from("}")]);
    const answer = await post(engine, `/v1/sources/${provider}/hooks`, bearer, body, until);
    if (answer !== undefined && answer.status >= 200 && answer.status < 300) return;
  }
  const spooledAt = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  keepInSpool(spool, Buffer.concat([...head, Buffer.from(`,"spooledAt":"${spooledAt}"}\n`)]), id);
}

const oversized = () => deliver(Buffer.from("null"), `,"payloadBytesAtLeast":${CAP + 1}`);

async function toolEvent() {
  const raw = input(CAP);
  if (raw.length > CAP) return oversized();
  if (raw.every((byte) => byte === 32 || (byte >= 9 && byte <= 13))) return;
  let size = 0;
  for (const byte of raw) if (byte !== 10 && byte !== 13) raw[size++] = byte;
  return deliver(raw.subarray(0, size));
}

/**
 * A prompt or a title leaves only as the installed filter wrote it. The filter reads the input
 * itself; this program never holds the original bytes, so it cannot fall back to them.
 */
async function contextEvent() {
  const skipped = () => {
    process.stderr.write("Taskville: context hook skipped.\n");
  };
  if (event !== "SessionStart" && event !== "UserPromptSubmit") return skipped();
  const home = homeDirectory(false);
  if (home === undefined) return skipped();
  const hooks = join(home, "hooks");
  const filter = join(hooks, "context-filter.mjs");
  if (!isPrivate(hooks, home) || !isPrivate(filter, home, "isFile")) return skipped();
  const ran = spawnSync(
    process.execPath,
    ["--", filter, event, provider, String(CAP), optIn === "--prompt-line" ? optIn : ""],
    {
      stdio: [0, "pipe", "ignore"],
      env: WINDOWS ? { SystemRoot: process.env.SystemRoot } : {},
      maxBuffer: 2 * CAP,
      timeout: 3000,
      windowsHide: true,
    },
  );
  if (ran.status !== 0) return skipped();
  if (ran.stdout.length === 0) return;
  if (ran.stdout.toString("latin1") === "oversized") return oversized();
  return deliver(ran.stdout);
}

/** Only the two shapes the engine writes reach Codex, which acts on what it reads. */
function isExactAnswer(text) {
  if (text === ALLOW) return true;
  if (!text.startsWith(DENY_HEAD) || !text.endsWith(DENY_TAIL)) return false;
  const message = text.slice(DENY_HEAD.length, -DENY_TAIL.length);
  return !/\p{Cc}/u.test(message) && /^(?:[^"\\]|\\["\\/bfnrt]|\\u[0-9a-fA-F]{4})*$/.test(message);
}

/** Never spooled and never answered by a failure: with no answer, Codex asks in the terminal. */
async function permissionRequest() {
  const home = homeDirectory(false);
  if (provider !== "codex" || home === undefined) return;
  // The request first: the connection is not left to wait while it is read.
  const body = input(PERMISSION_CAP);
  if (body.length === 0 || body.length > PERMISSION_CAP) return;
  const until = Date.now() + 8000;
  const engine = await provenEngine(home, until);
  const bearer = engine === undefined ? undefined : token(home, "bridge-token");
  if (bearer === undefined) return;
  const answer = await post(
    engine,
    "/v1/bridge/codex/permission",
    bearer,
    body,
    until,
    ANSWER_CAP + 1,
  );
  if (answer?.body === undefined || !(answer.status >= 200 && answer.status < 300)) return;
  let end = answer.body.length;
  while (end > 0 && answer.body[end - 1] === 10) end -= 1;
  const bytes = answer.body.subarray(0, end);
  if (bytes.length <= ANSWER_CAP && isExactAnswer(bytes.toString("utf8"))) {
    process.stdout.write(bytes);
  }
}

process.umask?.(0o077);
try {
  if (provider === "claude-code" || provider === "codex") {
    if (mode === "tool") await toolEvent();
    else if (mode === "context") await contextEvent();
    else if (mode === "permission") await permissionRequest();
  }
} catch {
  // A hook never fails its agent: nothing is printed and the exit status stays 0.
}
drainAndEnd();
