// The real app and real engines, each with a home of its own under a temporary folder.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { _electron, type ElectronApplication, type Page } from "playwright";
import { freePort } from "../../cli/test/free-port.ts";
import { runPowerShell } from "../../engine/src/config/private-files.ts";

export { freePort };

export const WINDOWS = process.platform === "win32";

// With no separator at its end: on Windows Playwright starts Electron through cmd.exe, where a
// backslash before the closing quote takes the quote with it.
const APP = resolve(fileURLToPath(new URL("../", import.meta.url)));
const HELD = fileURLToPath(new URL("./held.ts", import.meta.url));
const PARENT_PORT = new URL("./parent-port.ts", import.meta.url).href;
const CLI = fileURLToPath(new URL("../../cli/src/main.ts", import.meta.url));
const LAUNCHER = fileURLToPath(new URL("../scripts/desktop.ts", import.meta.url));
const ELECTRON = process.env.TASKVILLE_ELECTRON as string;
/**
 * On Linux, no window on any screen unless someone wants to watch. The headless screen is 1 by 1
 * unless told: no window place could be tried on it. Elsewhere there is no such platform, and the
 * windows are shown.
 */
const SCREEN =
  process.platform !== "linux" || process.env.TASKVILLE_DESKTOP_SHOW === "1"
    ? []
    : ["--ozone-platform=headless", "--ozone-override-screen-size=1920,1080"];

/** Whether an app started here has a tray, where no test asks for the screen of `DISPLAY`. */
export const TRAY = SCREEN.length === 0;

/** A tray can only be made where there is a screen to be had, be it a virtual one. */
export const TRAY_RUNS = process.platform !== "linux" || Boolean(process.env.DISPLAY);

export const scratch = mkdtempSync(join(tmpdir(), "tv-app-"));
const cleanups: (() => unknown)[] = [];
export async function cleanUp(): Promise<void> {
  for (const stop of cleanups.splice(0).reverse()) await stop();
  // Windows lets go of a closed program's files a moment late.
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

let folders = 0;
export function folder(name: string): string {
  const path = join(scratch, `${name}-${++folders}`);
  mkdirSync(path, { mode: 0o700 });
  return path;
}

export async function until<T>(
  what: string,
  probe: () => T | Promise<T>,
  ms = 30_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = await Promise.resolve()
      .then(probe)
      .catch(() => undefined);
    if (found) return found as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

function powershell(script: string, env: Record<string, string> = {}): string {
  const printed = runPowerShell(script, env);
  if (printed === undefined) throw new Error(`PowerShell did not do as asked: ${script}`);
  return printed;
}

/** Stops a process as `kill -STOP` does, and returns what lets it go on. */
export function suspend(pid: number): () => void {
  if (!WINDOWS) {
    process.kill(pid, "SIGSTOP");
    return () => void process.kill(pid, "SIGCONT");
  }
  // Windows has no such signal. ntdll has the two calls.
  const call = (name: string) =>
    powershell(
      "$nt = Add-Type -Namespace Tv -Name Nt -PassThru -MemberDefinition $env:TV_MEMBER; " +
        `if ($nt::${name}((Get-Process -Id ${pid}).Handle) -ne 0) { exit 1 }`,
      { TV_MEMBER: `[DllImport("ntdll.dll")] public static extern int ${name}(IntPtr process);` },
    );
  call("NtSuspendProcess");
  return () => void call("NtResumeProcess");
}

/** A program at `path` that leaves the file `mark` behind it and fails. */
export function markingProgram(path: string, mark: string): void {
  if (!WINDOWS) {
    writeFileSync(path, `#!/bin/sh\n: > '${mark}'\nexit 1\n`, { mode: 0o755 });
    return;
  }
  compiled(
    path,
    `public class Mark { public static int Main() { System.IO.File.WriteAllText(@"${mark}", ""); return 1; } }`,
  );
}

/** Windows starts a program by name only if it is one: a small one is compiled, at `path`.exe. */
function compiled(path: string, source: string): string {
  powershell(
    "Add-Type -TypeDefinition $env:TV_SOURCE -OutputType ConsoleApplication -OutputAssembly $env:TV_OUT",
    { TV_SOURCE: source, TV_OUT: `${path}.exe` },
  );
  return `${path}.exe`;
}

/** A Node that is slow to start: what the app runs with it takes a while. */
export function slowNode(): string {
  const node = join(folder("node"), "node");
  if (!WINDOWS) {
    writeFileSync(node, `#!/bin/sh\nsleep 3\nexec '${process.execPath}' "$@"\n`, { mode: 0o700 });
    return node;
  }
  // It waits, then runs Node with what it was given after its own name, on its own three streams.
  return compiled(
    node,
    `public class Slow {
  public static int Main() {
    System.Threading.Thread.Sleep(3000);
    var line = System.Environment.CommandLine;
    var rest = line.Substring(line.StartsWith("\\"") ? line.IndexOf('"', 1) + 1 : line.IndexOf(' '));
    var start = new System.Diagnostics.ProcessStartInfo(@"${process.execPath}", rest);
    start.UseShellExecute = false;
    var real = System.Diagnostics.Process.Start(start);
    real.WaitForExit();
    return real.ExitCode;
  }
}`,
  );
}

/**
 * A `pnpm` that never comes to the end of its build, to put before the real one: it starts one
 * more program, as a build does. `env` also names a web client that is not built, so `taskville
 * start` builds it; nothing of this checkout is built or emptied.
 */
export function slowBuild() {
  const dir = folder("pnpm");
  const script = join(dir, "build.cjs");
  const ran = join(dir, "pids");
  writeFileSync(
    script,
    `const { spawn } = require("node:child_process");
const fs = require("node:fs");
const more = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
fs.writeFileSync(${JSON.stringify(`${ran}.new`)}, process.pid + " " + more.pid);
fs.renameSync(${JSON.stringify(`${ran}.new`)}, ${JSON.stringify(ran)});
setInterval(() => {}, 1000);
`,
  );
  if (WINDOWS) {
    writeFileSync(join(dir, "pnpm.cmd"), `@"${process.execPath}" "${script}" %*\r\n`);
  } else {
    writeFileSync(join(dir, "pnpm"), `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`, {
      mode: 0o700,
    });
  }
  const pids = () =>
    existsSync(ran) ? readFileSync(ran, "utf8").split(" ").map(Number) : undefined;
  // A test that fails leaves nothing running.
  cleanups.push(() => {
    for (const pid of pids() ?? []) if (alive(pid)) process.kill(pid, "SIGKILL");
  });
  const path = Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  const env = {
    [path]: `${dir}${delimiter}${process.env[path]}`,
    TASKVILLE_WEB_DIR: folder("noweb"),
  };
  return { env, pids };
}

export function alive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

/** `env` on top of this process's own. Windows takes no notice of the case of a name. */
function environment(env: Record<string, string> = {}): Record<string, string> {
  const all = { ...(process.env as Record<string, string>) };
  if (!WINDOWS) return { ...all, ...env };
  // A test names the person's folder as `HOME`; on Windows it is `USERPROFILE`.
  const more = env.HOME === undefined ? env : { USERPROFILE: env.HOME, ...env };
  const named = new Set(Object.keys(more).map((name) => name.toUpperCase()));
  for (const name of Object.keys(all)) if (named.has(name.toUpperCase())) delete all[name];
  return { ...all, ...more };
}

const system32 = (program: string) =>
  join(process.env.SystemRoot ?? "C:\\Windows", "System32", program);

/** Takes back what `letOthersRead` gave. */
export function shutOthersOut(path: string): void {
  if (!WINDOWS) chmodSync(path, 0o700);
  else {
    execFileSync(system32("icacls.exe"), [path, "/remove:g", "*S-1-1-0"], { stdio: "ignore" });
  }
}

export const answering = async (origin: string): Promise<boolean> =>
  fetch(`${origin}/health`).then(
    () => true,
    () => false,
  );

/** `taskville serve --headless`, as a person has it in a terminal. */
export async function serve(home: string, port: number) {
  let out = "";
  // Windows has no signal to ask it to stop with: it is asked there as the app asks its own.
  const asked = WINDOWS ? ["--import", PARENT_PORT] : [];
  const child: ChildProcess = spawn(
    process.execPath,
    [...asked, CLI, "serve", "--headless", "--home", home, "--port", String(port)],
    { stdio: ["ignore", "pipe", "pipe", ...(WINDOWS ? (["ipc"] as const) : [])] },
  );
  child.stdout?.on("data", (chunk) => {
    out += chunk;
  });
  child.stderr?.resume();
  const exited = new Promise((done) => child.once("exit", done));
  const stop = async () => {
    if (child.exitCode === null) {
      // The channel of one that a test has killed takes nothing.
      if (WINDOWS) child.send("stop", () => {});
      else child.kill("SIGINT");
    }
    await exited;
  };
  cleanups.push(stop);
  const link = await until("the engine's link", () => /(http:\/\/\S+#pair=\S+)\n/.exec(out)?.[1]);
  return { link, stop, origin: `http://127.0.0.1:${port}` };
}

export const cli = (args: string[]): string =>
  execFileSync(process.execPath, [CLI, ...args], { encoding: "utf8" });

/** How many browsers the engine of this home has paired. */
export function pairings(home: string): number {
  const db = new DatabaseSync(join(home, "taskville.db"), { readOnly: true });
  try {
    return Number(db.prepare("select count(*) as n from pairings").get()?.n);
  } finally {
    db.close();
  }
}

/** The key of the records the tests write, and of the stand-ins that are the recorded engine. */
const KEY = randomBytes(32).toString("base64url");

/** Answers a challenge as the engine at `origin` whose record holds `KEY` does. */
export function prove(request: IncomingMessage, response: ServerResponse): void {
  const challenge = request.headers["taskville-challenge"];
  if (typeof challenge !== "string") return;
  const origin = `http://${request.headers.host}`;
  response.setHeader(
    "taskville-proof",
    createHmac("sha256", Buffer.from(KEY, "base64url"))
      .update(`taskville-engine\n${origin}\n${challenge}`)
      .digest("base64url"),
  );
}

/** An `engine.json` as an engine at `origin` would write it, naming this test's own process. */
export function writeRecord(home: string, origin: string, more: object = {}): void {
  writeFileSync(
    join(home, "engine.json"),
    JSON.stringify({ url: origin, pid: process.pid, startedAt: "a test", proof: KEY, ...more }),
    { mode: 0o600 },
  );
}

export function record(home: string): { pid: number; url: string; proof: string } | undefined {
  try {
    return JSON.parse(readFileSync(join(home, "engine.json"), "utf8"));
  } catch {
    return undefined;
  }
}

interface Seen {
  urls: string[];
  titles: string[];
  opened: string[];
  downloads: boolean[];
  /** Processes of its windows that died, whatever killed them. */
  died: number;
}

export interface Launch {
  home: string;
  port: number;
  profile: string;
  /** More of Chromium's own switches. */
  switches?: string[];
  /** More of the app's environment. */
  env?: Record<string, string>;
  /** Let the app offer to connect a project by itself, as it does once for a new profile. */
  offer?: boolean;
  /** Let the app say, at the first close, that it keeps running: a box that waits for a press. */
  tell?: boolean;
  /** Run on the screen `DISPLAY` names, for what the headless platform cannot: a tray. */
  screen?: boolean;
  /** Another main file for Electron than the app's own. */
  main?: string;
}

/** No app of a test reads or writes this account's autostart folder. */
export const config = folder("config");

/**
 * The offer to connect a project is a window of its own, and the first close a box: only the tests
 * of each want them.
 */
export function settled({ profile, offer, tell }: Launch): void {
  const file = join(profile, "taskville-desktop.json");
  const kept = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const seen = {
    ...(offer === true ? {} : { connectOffered: true }),
    ...(tell === true ? {} : { toldAboutTray: true }),
  };
  writeFileSync(file, JSON.stringify({ ...kept, ...seen }));
}

const argv = ({ home, port, profile, switches = [], screen, main = APP }: Launch) => [
  main,
  "--home",
  home,
  "--port",
  String(port),
  `--user-data-dir=${profile}`,
  ...switches,
  ...(screen === true && process.platform === "linux" ? ["--ozone-platform=x11"] : SCREEN),
];

/** A second start of the app, as a person would by hand: its exit code and what it said. */
export function startAgain(launch: Launch): Promise<{ code: number | null; said: string }> {
  const child = spawn(ELECTRON, argv(launch), {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, XDG_CONFIG_HOME: config },
  });
  let said = "";
  child.stdout?.on("data", (chunk) => {
    said += chunk;
  });
  child.stderr?.on("data", (chunk) => {
    said += chunk;
  });
  return new Promise((done) => child.once("close", (code) => done({ code, said })));
}

/** A page as some program could serve it. `mark` is what it says of its pairing. */
export const html = (mark: string | undefined, body = "") =>
  `<!doctype html><html${mark === undefined ? "" : ` data-session="${mark}"`}><meta charset="utf-8">` +
  `<div id="root"><p>page</p></div>${body}`;

/**
 * A program that answers `/health` as Taskville does, and everything else as `answer` says (an
 * unpaired page unless told). `asked` is every path it was asked for. With `proves` it holds the
 * key of the records the tests write, as the engine such a record is of does.
 */
export async function impostor(
  answer: (request: IncomingMessage, response: ServerResponse) => void = (_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(html("unpaired"));
  },
  port = 0,
  proves = false,
) {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url ?? "");
    if (proves) prove(request, response);
    if (request.url === "/health") {
      response.writeHead(401, { "content-type": "application/json" });
      response.end('{"error":{"code":"unauthorized"}}');
    } else answer(request, response);
  });
  // A test may close it and start an engine where it was.
  const wanted = port || (await freePort());
  await new Promise<void>((done) => server.listen(wanted, "127.0.0.1", done));
  const close = () =>
    new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
  cleanups.push(() => (server.listening ? close() : undefined));
  const at = (server.address() as AddressInfo).port;
  return { port: at, origin: `http://127.0.0.1:${at}`, asked, server, close };
}

/**
 * A stranger on a port that an engine had: its page tells what it finds stored there (`found`,
 * one JSON text for each load), sends the first of it as a session, and calls itself paired.
 */
export async function stranger(port: number, proves = false) {
  const found: string[] = [];
  const sessions: string[] = [];
  const script =
    "<script>const [kept] = Object.values(localStorage);" +
    'fetch("/found?" + encodeURIComponent(JSON.stringify(localStorage)), ' +
    '{ headers: kept === undefined ? {} : { "x-taskville-session": kept } })' +
    '.then(() => { document.documentElement.dataset.session = "paired"; });</script>';
  const other = await impostor(
    (request, response) => {
      const told = request.url?.split("/found?")[1];
      if (told !== undefined) found.push(decodeURIComponent(told));
      response.writeHead(200, { "content-type": "text/html" });
      response.end(told === undefined ? html(undefined, script) : "");
    },
    port,
    proves,
  );
  other.server.on("request", (request) => {
    const session = request.headers["x-taskville-session"];
    if (session !== undefined) sessions.push(String(session));
  });
  return { ...other, found, sessions };
}

/**
 * The launcher passes no switch on, so these reach Electron through a stand-in that the `electron`
 * package is told to start: it becomes Electron, with the test's profile and screen.
 */
function standIn(profile: string): string {
  const dir = folder("electron");
  const executable = ELECTRON.slice(ELECTRON.lastIndexOf("/dist/") + "/dist/".length);
  const switches = [`--user-data-dir=${profile}`, ...SCREEN].map((one) => `'${one}'`).join(" ");
  mkdirSync(dirname(join(dir, executable)), { recursive: true });
  writeFileSync(join(dir, executable), `#!/bin/sh\nexec '${ELECTRON}' "$@" ${switches}\n`, {
    mode: 0o700,
  });
  return dir;
}

/**
 * A module for the main process of an app started from a terminal, where no test drives it.
 * `profile` becomes its profile (on Windows no script can stand for Electron and add a switch), and
 * `seen` is written with what its windows say.
 */
function preload(profile: string | undefined, seen: string | undefined): string {
  const file = join(folder("preload"), "app.cjs");
  writeFileSync(
    file,
    `if (process.type === "browser") {
  const [profile, seen] = ${JSON.stringify([profile, seen])};
  // \`electron\` is not to be had until the preload is done.
  setImmediate(() => {
    const { app, webContents } = require("electron");
    if (profile !== null) app.setPath("userData", profile);
    if (seen === null) return;
    setInterval(async () => {
      if (!app.isReady()) return;
      const said = webContents.getAllWebContents().map((one) =>
        one.executeJavaScript("document.body.innerText").catch(() => ""),
      );
      require("node:fs").writeFileSync(seen, (await Promise.all(said)).join("\\n"));
    }, 200).unref();
  });
}
`,
  );
  return `--require=${JSON.stringify(file.replaceAll("\\", "/"))}`;
}

const CONSOLE_CALLS = ["FreeConsole()", "AttachConsole(uint pid)"]
  .concat("SetConsoleCtrlHandler(System.IntPtr handler, bool add)")
  .concat("GenerateConsoleCtrlEvent(uint type, uint group)")
  .map((call) => `[DllImport("kernel32.dll")] public static extern bool ${call};`)
  .join(" ");

/** Where a command is run from a terminal, and `seen`, a file to write what the app then says. */
interface Where {
  cwd?: string;
  env?: Record<string, string>;
  seen?: string;
}

/** `startFromTerminal` on Windows: a console of its own, and the Ctrl-C that its keys would give. */
function inConsole(args: string[], profile: string, where: Where) {
  const pid = Number(
    powershell(
      "$p = Start-Process -FilePath $env:TV_NODE -ArgumentList $env:TV_ARGS " +
        "-WorkingDirectory $env:TV_CWD -WindowStyle Hidden -PassThru; [Console]::Out.Write($p.Id)",
      {
        ...where.env,
        NODE_OPTIONS: preload(profile, where.seen),
        TV_NODE: process.execPath,
        TV_ARGS: args.map((one) => `"${one}"`).join(" "),
        TV_CWD: where.cwd ?? process.cwd(),
      },
    ),
  );
  const running = () => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  cleanups.push(() => {
    if (running()) execFileSync(system32("taskkill.exe"), ["/T", "/F", "/PID", String(pid)]);
  });
  const ctrlC = async () => {
    powershell(
      "$k = Add-Type -Namespace Tv -Name K -PassThru -MemberDefinition $env:TV_MEMBER; " +
        `$k::FreeConsole(); if (-not $k::AttachConsole(${pid})) { exit 1 }; ` +
        "$k::SetConsoleCtrlHandler([IntPtr]::Zero, $true); " +
        "$sent = $k::GenerateConsoleCtrlEvent(0, 0); Start-Sleep 1; if (-not $sent) { exit 1 }",
      { TV_MEMBER: CONSOLE_CALLS },
    );
    await until("the command to end", () => !running());
  };
  return { ctrlC };
}

/**
 * `pnpm desktop` in a terminal of its own, with `more` on its command line; `--home` only where one
 * is given. `ctrlC` signals its whole process group, as a terminal does, and resolves when the
 * command has ended.
 */
export function startFromTerminal(
  { home, port, profile }: Omit<Launch, "home"> & { home?: string },
  more: string[] = [],
  where: Where = {},
) {
  const named = home === undefined ? [] : ["--home", home];
  const args = [LAUNCHER, ...named, "--port", String(port), ...more];
  if (WINDOWS) return inConsole(args, profile, where);
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: "ignore",
    cwd: where.cwd,
    env: {
      ...process.env,
      XDG_CONFIG_HOME: config,
      ...where.env,
      ...(where.seen === undefined ? {} : { NODE_OPTIONS: preload(undefined, where.seen) }),
      ELECTRON_OVERRIDE_DIST_PATH: standIn(profile),
    },
  });
  const exited = new Promise((done) => child.once("exit", done));
  const signal = (name: NodeJS.Signals) => {
    if (child.exitCode === null && child.signalCode === null) {
      process.kill(-(child.pid as number), name);
    }
  };
  cleanups.push(() => signal("SIGKILL"));
  const ctrlC = async () => {
    signal("SIGINT");
    await exited;
  };
  return { ctrlC };
}

export async function startApp(launch: Launch) {
  settled(launch);
  const app: ElectronApplication = await _electron.launch({
    executablePath: ELECTRON,
    args: ["-r", HELD, ...argv(launch)],
    env: environment({ XDG_CONFIG_HOME: config, ...launch.env }),
  });
  // On Windows Playwright's child is the cmd.exe it started the app with: the app says who it is.
  const pid = await app.evaluate(() => process.pid);
  const kill = () => void process.kill(pid, "SIGKILL");
  let output = "";
  app.process().stdout?.on("data", (chunk) => {
    output += chunk;
  });
  app.process().stderr?.on("data", (chunk) => {
    output += chunk;
  });
  let open = true;
  app.once("close", () => {
    open = false;
  });
  const close = async () => {
    if (!open) return;
    // An app that will not close is a failed test, not a process left behind.
    const stuck = setTimeout(kill, 15_000);
    await app.close();
    clearTimeout(stuck);
  };
  cleanups.push(close);
  // Listens from before the first window: what the app loads and names its windows, how many of
  // their processes died, and what it would have handed to the system (which the test keeps from
  // happening).
  await app.evaluate(({ app: electron, BrowserWindow, shell }) => {
    if (BrowserWindow.getAllWindows().length > 0) throw new Error("the app did not wait");
    const seen = {
      urls: [] as string[],
      titles: [] as string[],
      opened: [] as string[],
      downloads: [] as boolean[],
      died: 0,
    };
    Object.assign(globalThis, { seen });
    shell.openExternal = async (url) => {
      seen.opened.push(url);
    };
    electron.on("web-contents-created", (_event, contents) => {
      contents.on("did-start-navigation", (event) => seen.urls.push(event.url));
      contents.on("page-title-updated", (_e, title) => seen.titles.push(title));
      contents.on("render-process-gone", () => {
        seen.died++;
      });
    });
    electron.on("session-created", () => {});
    (globalThis as unknown as { startTheApp: () => void }).startTheApp();
  });
  const seen = () => app.evaluate(() => (globalThis as unknown as { seen: Seen }).seen);
  /** The address of the window a person sees. */
  const shownAddress = () =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((window) => window.isVisible())
        ?.webContents.getURL(),
    );
  const shownPage = async (matches: (address: URL) => boolean): Promise<Page | undefined> => {
    const address = await shownAddress();
    if (address === undefined || !matches(new URL(address))) return undefined;
    return app.windows().find((page) => page.url() === address);
  };
  /** Every window as the app's main process sees it: a page whose process died says nothing. */
  const windowsNow = () =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((window) => {
        const { webContents: page } = window;
        const life = page.isCrashed() ? "its process has died" : `process ${page.getOSProcessId()}`;
        return `  ${window.isVisible() ? "in front" : "hidden"}: ${page.getURL()} (${life})`;
      }),
    );
  /** `until`, and what the app was doing instead: without that, a crash looks like a slow start. */
  const appUntil = <T>(what: string, probe: () => Promise<T>): Promise<NonNullable<T>> =>
    until(what, probe).catch(async (error: Error) => {
      const { exitCode, signalCode } = app.process();
      const windows = app.windows().map(async (page) => {
        const says = page.evaluate(
          () =>
            `[${document.documentElement.dataset.session}] ${document.body.textContent.slice(0, 400)}`,
        );
        return `  ${page.url()} ${await says.catch(String)}`;
      });
      const stop = new Promise<string[]>((done) => setTimeout(done, 5000, ["  no answer"]));
      throw new Error(
        [
          error.message,
          open ? "the app is open" : `the app has ended (${exitCode ?? signalCode})`,
          ...(open ? await Promise.race([windowsNow(), stop]).catch((why) => [String(why)]) : []),
          ...(await Promise.race([Promise.all(windows), stop])),
          `it printed: ${output.slice(-2000)}`,
        ].join("\n"),
      );
    });
  /** Waits for the city of `origin`, paired, in front. */
  const city = (origin: string): Promise<Page> =>
    appUntil(`the paired city of ${origin}`, async () => {
      const page = await shownPage((url) => url.origin === origin);
      // The page's own word that it is paired, and something of the city on the screen.
      const paired = await page?.evaluate(
        () =>
          document.documentElement.dataset.session === "paired" &&
          [...document.querySelectorAll("#root *")].some((one) => one.getClientRects().length > 0),
      );
      return paired ? page : undefined;
    });
  /** Waits for the app's own page in one of its states. */
  const ownPage = (state: string): Promise<Page> =>
    appUntil(`the app's page "${state}"`, () =>
      shownPage((url) => url.protocol === "file:" && url.searchParams.get("state") === state),
    );
  /** The store of the window a person sees: the name of its partition's folder. */
  const storeOf = () =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((window) => window.isVisible())
        ?.webContents.session.storagePath?.split(/[\\/]/)
        .pop(),
    );
  /** The engine the app has started, or is starting: its utility process. */
  const enginePid = () =>
    app.evaluate(
      ({ app: electron }) =>
        electron.getAppMetrics().find((one) => one.name === "Taskville engine")?.pid,
    );
  return {
    app,
    appUntil,
    enginePid,
    running: () => alive(pid),
    seen,
    city,
    ownPage,
    shownAddress,
    storeOf,
    close,
    kill,
    output: () => output,
  };
}

/**
 * Where `secret` was written: in any file below `dirs`, as bytes or as UTF-16. While a program
 * runs, Windows lets no other read some of its files: with `running` those are passed over, and a
 * test looks again once the program has ended.
 */
export function filesHolding(secret: string, dirs: string[], running = false): string[] {
  const forms = [Buffer.from(secret, "latin1"), Buffer.from(secret, "utf16le")];
  const read = (path: string): Buffer => {
    try {
      return readFileSync(path);
    } catch (error) {
      const held = WINDOWS && running && (error as NodeJS.ErrnoException).code === "EBUSY";
      if (!held) throw error;
      return Buffer.alloc(0);
    }
  };
  return dirs.flatMap((dir) =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((path) => {
        const bytes = read(path);
        return forms.some((form) => bytes.includes(form));
      }),
  );
}

export const processList = (): string =>
  WINDOWS
    ? powershell("Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }")
    : execFileSync("ps", ["-ww", "-eo", "args"], { encoding: "utf8" });
