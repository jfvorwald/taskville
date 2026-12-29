import { once } from "node:events";
import { accessSync, constants, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import type { Writable } from "node:stream";
import { type ParseArgsConfig, parseArgs } from "node:util";
import { givenHome } from "@taskville/engine/src/config/home.ts";
import { enterHome, type RunPowerShell } from "@taskville/engine/src/config/private-files.ts";
import { type AskedBy, DEFAULT_URL, EngineClient } from "./client.ts";
import { CliError, EXIT } from "./errors.ts";
import { type Refused, recordText } from "./runtime-info.ts";

/** Where the CLI reads and writes; injected so tests run it in process. */
export interface Io {
  stdout(text: string): void;
  stderr(text: string): void;
  /** Resolves when stdout can take more (`events follow --all`); absent, it always can. */
  drained?: (() => Promise<void>) | undefined;
  env: Record<string, string | undefined>;
  cwd: string;
  /** Aborted on SIGINT or SIGTERM; ends `serve` and `events follow`. */
  signal?: AbortSignal | undefined;
  /** Engine clock for `serve` (tests); defaults to the system clock. */
  now?: (() => Date) | undefined;
  /** Asks a yes/no question on the terminal; absent when stdin is not a TTY (`install`). */
  confirm?: ((question: string) => Promise<boolean>) | undefined;
  /** The terminal's input, for `serve`'s keypress (M2.12). Used only when it is a TTY. */
  stdin?: KeyInput | undefined;
  /** Whether a process is alive, for `<home>/engine.json`'s pid; defaults to `process.kill(pid, 0)`. */
  isAlive?: ((pid: number) => boolean) | undefined;
  /** Whether stdout is a terminal: quiet banner, log file, browser opening (M7.08). Absent is false. */
  stdoutIsTTY?: boolean | undefined;
  /** Opens a URL in the default browser; rejects on failure (`start`). */
  openUrl?: ((url: string) => Promise<void>) | undefined;
  /** The OS platform; absent is `process.platform`. macOS opens the http link, others a redirect page (M7.19). */
  platform?: string | undefined;
  /** Runs the PowerShell that reads access lists on Windows; a test passes a stand-in (M13.03). */
  checkWindows?: RunPowerShell | undefined;
  /** Schedules deleting the redirect page `start` opened after `delayMs` (M7.08); absent means a short internal timer. */
  scheduleCleanup?: ((cleanup: () => void, delayMs: number) => void) | undefined;
  /** True when the CLI runs from a source checkout, so the web client can be built (`start`). */
  sourceCheckout?: boolean | undefined;
  /** Builds the web client once (`start`, source checkout only); `signal` ends the build. */
  buildWeb?: ((signal?: AbortSignal) => Promise<void>) | undefined;
  /** Milliseconds between `import` status polls (M8.08); absent is 500. */
  importPollMs?: number | undefined;
  /** The facts `doctor` checks about the machine; each one left out falls back to the real probe (M7.10). */
  doctor?: Partial<DoctorProbes> | undefined;
}

/** What `taskville doctor` asks the machine, injected so tests need no real engine or build. */
export interface DoctorProbes {
  nodeVersion: string;
  webClientBuilt(): boolean;
  /**
   * true or false (nothing answered); "unauthorized" when the engine rejected the CLI token; or why
   * the token was not sent.
   */
  engineHealthy(url: string): Promise<boolean | "unauthorized" | { why: string; fix?: string }>;
  onPath(command: string): boolean;
  listProjects(): Promise<{ id: string; name: string; roots: string[] }[]>;
}

/**
 * Resolves once `out` has written enough of what it was given to take more. Rejects with an
 * AbortError when `signal` aborts, and with a CliError when the reader has gone.
 */
export async function drained(out: Writable, signal?: AbortSignal): Promise<void> {
  if (!out.writableNeedDrain) return;
  try {
    await once(out, "drain", signal === undefined ? {} : { signal });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new CliError(EXIT.failure, `Cannot write to stdout: ${(error as Error).message}`);
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * What `<home>/engine.json` leads to: the URL of its engine if that is loopback and alive, why the
 * file is not read, or undefined. Refused is not absent: nothing else is to be taken for it.
 */
export function discover(io: Io, home: string): string | Refused | undefined {
  try {
    const text = recordText(home, undefined, io.checkWindows);
    if (typeof text !== "string") return text;
    const record: unknown = JSON.parse(text);
    if (typeof record !== "object" || record === null || Array.isArray(record)) return undefined;
    const { url, pid } = record as { url?: unknown; pid?: unknown };
    if (
      typeof url !== "string" ||
      typeof pid !== "number" ||
      !Number.isInteger(pid) ||
      pid < 1 ||
      pid > 2147483647
    ) {
      return undefined;
    }
    const parsed = new URL(url);
    if (
      parsed.protocol !== "http:" ||
      (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") ||
      parsed.port === "" ||
      parsed.username !== "" ||
      parsed.password !== ""
    ) {
      return undefined;
    }
    return (io.isAlive ?? pidAlive)(pid) ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

/** The running engine's URL from `<home>/engine.json`, or undefined where there is none to use. */
export function discoverUrl(io: Io, home: string): string | undefined {
  const found = discover(io, home);
  return typeof found === "string" ? found : undefined;
}

/** The part of `process.stdin` that `serve` uses. */
export interface KeyInput {
  isTTY?: boolean;
  setRawMode?(raw: boolean): unknown;
  on(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  off(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  resume(): unknown;
  pause(): unknown;
}

type Options = NonNullable<ParseArgsConfig["options"]>;

/** Options every command accepts (contracts/cli.md). */
export const GLOBAL: Options = {
  home: { type: "string" },
  url: { type: "string" },
  json: { type: "boolean" },
};

export interface Context {
  io: Io;
  home: string;
  /** The home's path as it was given, where `home` is the folder it led to. */
  given: string;
  /** The engine's address, looked for in the home when first asked for. */
  readonly url: string;
  /** Why the address was not to be had from the home's record, where it was looked for there. */
  readonly refused: string | undefined;
  json: boolean;
  /** How the person named `url`, where they did. */
  askedBy: AskedBy | undefined;
  /** A client for `url`, which sends to none but the live engine recorded in the home. */
  client(): EngineClient;
}

export type Values = Record<string, string | boolean | (string | boolean)[] | undefined>;

/** True for http://127.0.0.1:<port> or http://localhost:<port>, with no userinfo, path or query. */
export function isLoopbackUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return (
      u.protocol === "http:" &&
      (u.hostname === "127.0.0.1" || u.hostname === "localhost") &&
      u.port !== "" &&
      u.username === "" &&
      u.password === "" &&
      (u.pathname === "/" || u.pathname === "") &&
      u.search === "" &&
      u.hash === ""
    );
  } catch {
    return false;
  }
}

/**
 * Parses a command's options and settles its home, which on Windows comes through the door
 * (`private-files.ts`) before anything reads from it.
 */
export function parseCommand(
  io: Io,
  args: string[],
  options: Options,
  usage: string,
  {
    homedir,
    refused = (why) => new CliError(EXIT.failure, why),
  }: {
    /** Where `~/.taskville` is, for a command that goes by `$HOME`. */
    homedir?: string;
    /** The error for a home the door turns away. */
    refused?: (why: string) => CliError;
  } = {},
) {
  let values: Values;
  try {
    ({ values } = parseArgs({
      args,
      options: { ...GLOBAL, ...options },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    throw new CliError(EXIT.failure, `${(error as Error).message}\nUsage: ${usage}`);
  }
  const given = givenHome({
    flag: values.home as string | undefined,
    env: io.env,
    cwd: io.cwd,
    ...(homedir === undefined ? {} : { homedir }),
  });
  const entered = enterHome(given, { platform: io.platform, run: io.checkWindows });
  if ("problem" in entered) throw refused(entered.problem);
  const { home } = entered;
  const explicit = (values.url as string | undefined) ?? io.env.TASKVILLE_URL;
  const askedBy =
    values.url !== undefined ? "--url" : explicit !== undefined ? "TASKVILLE_URL" : undefined;
  if (explicit !== undefined && !isLoopbackUrl(explicit)) {
    // The engine listens on loopback only; never send the CLI token anywhere else.
    throw new CliError(
      EXIT.failure,
      `The engine URL must be http://127.0.0.1:<port> or http://localhost:<port>, got ${JSON.stringify(explicit)}.\nUsage: ${usage}`,
    );
  }
  // Not part of parsing: finding it opens a file of the home, which may not have passed its check.
  let looked: { url: string; refused: string | undefined } | undefined;
  const engine = () => {
    if (looked === undefined) {
      const found = explicit === undefined ? discover(io, home) : undefined;
      looked = {
        url: explicit ?? (typeof found === "string" ? found : DEFAULT_URL),
        refused: typeof found === "object" ? found.refused : undefined,
      };
    }
    return looked;
  };
  const context: Context = {
    io,
    home,
    given,
    get url() {
      return engine().url;
    },
    get refused() {
      return engine().refused;
    },
    json: values.json === true,
    askedBy,
    client: () => new EngineClient({ url: engine().url, home, signal: io.signal, io, askedBy }),
  };
  return { values, context };
}

export function required(values: Values, name: string, usage: string): string {
  const value = values[name];
  if (typeof value !== "string" || value === "") {
    throw new CliError(EXIT.failure, `--${name} is required\nUsage: ${usage}`);
  }
  return value;
}

export function printJson(io: Io, value: unknown): void {
  io.stdout(`${JSON.stringify(value, null, 2)}\n`);
}

/** Why a folder could not be made or written, by the code of the failure, and what to do. */
const UNUSABLE: Record<string, readonly [why: string, mend: string]> = {
  EACCES: ["permission denied", "give this account the right to read and write it"],
  EPERM: ["permission denied", "give this account the right to read and write it"],
  EROFS: ["the disk can only be read", "use a disk that can be written"],
  ENOSPC: ["the disk is full", "free some space"],
  ENOTDIR: ["a file is where a folder has to be", "move that file out of the way"],
  EEXIST: ["a file is where a folder has to be", "move that file out of the way"],
  ENAMETOOLONG: ["the name is too long", "shorten it"],
  ELOOP: ["its links go round in a circle", "mend the links"],
};

const within = (folder: string, path: string): boolean =>
  path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);

function folderUsable(path: string): boolean {
  try {
    accessSync(path, constants.R_OK | constants.W_OK | constants.X_OK);
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Where `error` is the Taskville folder's failing to be made or used, a clause that says so and
 * what to do; undefined for any other failure.
 */
export function homeUnusable(home: string, error: unknown): string | undefined {
  const { code, path } = error as NodeJS.ErrnoException;
  const known = code === undefined ? undefined : UNUSABLE[code];
  if (known === undefined || path === undefined) return undefined;
  const at = resolve(path);
  if (!within(home, at) && !within(at, home)) return undefined;
  const [why, mend] = known;
  // The folder is named where it is the trouble, and the path in it where only that is. Either is
  // shown on one line, whatever its names hold.
  const what =
    folderUsable(home) && at !== home
      ? `${visible(at)}, in the Taskville folder`
      : `the Taskville folder ${visible(home)}`;
  return `cannot use ${what} (${why}); ${mend}, or name another with --home or TASKVILLE_HOME`;
}

/**
 * A text on the terminal with nothing in it that acts on the terminal or breaks its line: control,
 * format, line and paragraph characters are replaced.
 */
export const visible = (text: string): string =>
  text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "\u{FFFD}");
