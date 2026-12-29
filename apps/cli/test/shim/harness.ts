// Test harness for the telemetry shim: spawns the real script under a POSIX
// shell and runs a tiny HTTP server that stands in for the engine.

import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const SHIM = join(import.meta.dirname, "..", "..", "hooks", "claude-code-shim.sh");

/** `/bin/sh` always; `dash` too where installed (Linux default sh, and present on macOS). */
export const SHELLS = ["/bin/sh", "/bin/dash"].filter((shell) => existsSync(shell));

/** A 43-character base64url token, the shape `generateSecret` produces. */
export const TOKEN = "tvTestToken_0123456789-abcdefghijklmnopqrstu";

export interface Home {
  root: string;
  home: string;
  spoolDir: string;
  spoolFile: string;
  remove(): void;
}

/** A temporary root with a Taskville home holding a CLI token (as `serve` leaves it). */
export function makeHome(options: { token?: boolean } = {}): Home {
  const root = mkdtempSync(join(tmpdir(), "taskville-shim-"));
  const home = join(root, "home");
  const spoolDir = join(home, "spool");
  mkdirSync(spoolDir, { recursive: true, mode: 0o700 });
  if (options.token !== false) {
    const write = spawnSync("sh", [
      "-c",
      `umask 077; printf '%s\\n' "$1" > "$2"`,
      "sh",
      TOKEN,
      join(home, "token"),
    ]);
    if (write.status !== 0) throw new Error("could not write token");
  }
  return {
    root,
    home,
    spoolDir,
    spoolFile: join(spoolDir, "claude-code.jsonl"),
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

export interface ShimRun {
  code: number | null;
  stdout: string;
  stderr: string;
  ms: number;
}

export interface ShimOptions {
  shell: string;
  script?: string;
  input: string | Buffer;
  env: Record<string, string>;
  /** Working directory (a relative TASKVILLE_HOME resolves against it). */
  cwd?: string;
}

/** Runs an ordinary hook in the installed tool mode, piping `input` to its stdin. */
export function runShim(options: ShimOptions): Promise<ShimRun> {
  const started = performance.now();
  return new Promise((resolve, reject) => {
    const child = spawn(options.shell, [options.script ?? SHIM, "--tool"], {
      env: options.env,
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code, stdout, stderr, ms: performance.now() - started });
    });
    // The shim may stop reading early (oversized input); that is not an error.
    child.stdin.on("error", () => {});
    child.stdin.end(options.input);
  });
}

/** Records this process as the live engine at `url`, as `serve` does (engine.json, mode 0600). */
export function writeLiveEngine(home: Home, url: string): void {
  const info = {
    url,
    pid: process.pid,
    startedAt: new Date().toISOString(),
    keyListener: false,
    proof: "Kq3_vD-8pVfOeXn1cZbT2sYh7mJwRr4aLuG0iN5oQkE",
  };
  try {
    writeFileSync(join(home.home, "engine.json"), `${JSON.stringify(info)}\n`, { mode: 0o600 });
  } catch {
    // A home the test made unwritable: the shim bails on it before reading engine.json.
  }
}

/** `shimEnv` for a hook that may post: the shim contacts only a live engine in engine.json (M7.30). */
export function liveShimEnv(home: Home, url: string, extra: Record<string, string> = {}) {
  writeLiveEngine(home, url);
  return shimEnv(home, url, extra);
}

/** The environment a hook runs with: nothing from the developer's own shell. */
export function shimEnv(home: Home, url: string, extra: Record<string, string> = {}) {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home.root,
    TASKVILLE_HOME: home.home,
    TASKVILLE_URL: url,
    ...extra,
  };
}

export interface Received {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

export type Mode = { kind: "status"; status: number } | { kind: "hang" } | { kind: "drop" };

/**
 * True for a request made by curl, the shim's only HTTP client (it never sets
 * its own User-Agent). Other local processes probe loopback listeners: an IDE
 * such as T3 Code sends `GET /` with User-Agent `node` to every new 127.0.0.1
 * port every few seconds (M4.12). Those probes are not the shim's traffic.
 */
function fromCurl(headers: IncomingHttpHeaders): boolean {
  return headers["user-agent"]?.startsWith("curl/") ?? false;
}

/**
 * A stand-in engine on 127.0.0.1. `received` records every request curl made,
 * so it holds all the shim's traffic, whatever the method, path, or target;
 * requests from other local processes go to `foreign` and are answered the same way.
 */
export async function startServer(initial: Mode = { kind: "status", status: 202 }) {
  const received: Received[] = [];
  const foreign: Received[] = [];
  const hanging = new Set<() => void>();
  let mode = initial;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      (fromCurl(req.headers) ? received : foreign).push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      if (mode.kind === "hang") {
        hanging.add(() => res.destroy());
        return;
      }
      if (mode.kind === "drop") {
        res.destroy();
        return;
      }
      res.writeHead(mode.status, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    received,
    foreign,
    setMode(next: Mode) {
      mode = next;
    },
    async close() {
      for (const end of hanging) end();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** A port nothing listens on (bound and released a moment ago). */
export async function deadUrl(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${port}`;
}

export interface SpoolLine {
  payload: unknown;
  sourceEventId: string;
  spooledAt: string;
  payloadBytesAtLeast?: number;
}

/** Every spool file (`claude-code.jsonl` and `claude-code.*.jsonl`), raw text by name. */
export function spoolFiles(home: Home): Map<string, string> {
  const files = new Map<string, string>();
  if (!existsSync(home.spoolDir)) return files;
  for (const name of readdirSync(home.spoolDir).sort()) {
    if (/^claude-code(\.[^.]+)?\.jsonl$/.test(name)) {
      files.set(name, readFileSync(join(home.spoolDir, name), "utf8"));
    }
  }
  return files;
}

/** Parses every spool line across all spool files; throws on any malformed line. */
export function spoolLines(home: Home): SpoolLine[] {
  const lines: SpoolLine[] = [];
  for (const [name, text] of spoolFiles(home)) {
    if (!text.endsWith("\n")) throw new Error(`${name} does not end with a newline`);
    for (const line of text.slice(0, -1).split("\n")) {
      lines.push(JSON.parse(line) as SpoolLine);
    }
  }
  return lines;
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const UTC_SECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** A hook payload in Claude Code's shape, padded to roughly `bytes`. */
export function hookPayload(index: number, bytes = 200): Record<string, unknown> {
  const base = {
    session_id: `session-${index}`,
    transcript_path: "/redacted/transcript.jsonl",
    cwd: "/redacted/project",
    hook_event_name: "PostToolUse",
    tool_name: "Bash",
    tool_input: { command: `echo ${index}` },
    tool_response: { stdout: "" },
    tool_use_id: `toolu_${index}`,
  };
  const pad = Math.max(0, bytes - JSON.stringify(base).length);
  // Quotes, backslashes, and non-ASCII so escaping mistakes would show.
  const filler = `${"x".repeat(pad)}`.replace(/x{40}/g, 'x"\\ é 🙂 x'.padEnd(40, "x"));
  return { ...base, tool_response: { stdout: filler } };
}

/**
 * A disposable directory for a Node copy. Context hooks refuse a runtime under a directory other
 * accounts can write, and Linux keeps its temporary directory shared.
 */
export function runtimeRoot(): { dir: string; remove(): void } {
  const shared = (dir: string): boolean =>
    (statSync(dir).mode & 0o022) !== 0 || (dirname(dir) !== dir && shared(dirname(dir)));
  let base = realpathSync(tmpdir());
  if (shared(base)) {
    base = join(homedir(), ".cache");
    mkdirSync(base, { recursive: true, mode: 0o700 });
  }
  const dir = realpathSync(mkdtempSync(join(base, "taskville-test-runtime-")));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}
