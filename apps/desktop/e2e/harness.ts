// The real app and real engines, each with a home of its own under a temporary folder.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import {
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
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { _electron, type ElectronApplication, type Page } from "playwright";

const APP = fileURLToPath(new URL("../", import.meta.url));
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

/** The engine refuses to run on Windows itself (contracts/cli.md): tests that start one do not. */
export const ENGINE_RUNS = process.platform !== "win32";

export const scratch = mkdtempSync(join(tmpdir(), "tv-desktop-e2e-"));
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

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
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

export const answering = async (origin: string): Promise<boolean> =>
  fetch(`${origin}/health`).then(
    () => true,
    () => false,
  );

/** `taskville serve --headless`, as a person has it in a terminal. */
export async function serve(home: string, port: number) {
  if (!ENGINE_RUNS) throw new Error("no engine runs here: skip this test with ENGINE_RUNS");
  let out = "";
  const child: ChildProcess = spawn(
    process.execPath,
    [CLI, "serve", "--headless", "--home", home, "--port", String(port)],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  child.stdout?.on("data", (chunk) => {
    out += chunk;
  });
  child.stderr?.resume();
  const exited = new Promise((done) => child.once("exit", done));
  const stop = async () => {
    if (child.exitCode === null) child.kill("SIGINT");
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
  await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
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
 * `pnpm desktop` in a terminal of its own, with `more` on its command line; `--home` only where one
 * is given. `ctrlC` signals its whole process group, as a terminal does, and resolves when the
 * command has ended.
 */
export function startFromTerminal(
  { home, port, profile }: Omit<Launch, "home"> & { home?: string },
  more: string[] = [],
  where: { cwd?: string; env?: Record<string, string> } = {},
) {
  const named = home === undefined ? [] : ["--home", home];
  const child = spawn(process.execPath, [LAUNCHER, ...named, "--port", String(port), ...more], {
    detached: true,
    stdio: "ignore",
    cwd: where.cwd,
    env: {
      ...process.env,
      XDG_CONFIG_HOME: config,
      ...where.env,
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
    args: argv(launch),
    env: { ...(process.env as Record<string, string>), XDG_CONFIG_HOME: config, ...launch.env },
  });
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
    const stuck = setTimeout(() => app.process().kill("SIGKILL"), 15_000);
    await app.close();
    clearTimeout(stuck);
  };
  cleanups.push(close);
  // Listens from before the first window: what the app loads and names its windows, and what it
  // would have handed to the system (which the test keeps from happening).
  await app.evaluate(({ app: electron, shell }) => {
    const seen = {
      urls: [] as string[],
      titles: [] as string[],
      opened: [] as string[],
      downloads: [] as boolean[],
    };
    Object.assign(globalThis, { seen });
    shell.openExternal = async (url) => {
      seen.opened.push(url);
    };
    electron.on("web-contents-created", (_event, contents) => {
      contents.on("did-start-navigation", (event) => seen.urls.push(event.url));
      contents.on("page-title-updated", (_e, title) => seen.titles.push(title));
    });
    electron.on("session-created", () => {});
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
          `in front: ${open ? await Promise.race([shownAddress(), stop]).catch(String) : "nothing"}`,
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
  return { app, appUntil, seen, city, ownPage, shownAddress, storeOf, close, output: () => output };
}

/** Where `secret` was written: in any file below `dirs`, as bytes or as UTF-16. */
export function filesHolding(secret: string, ...dirs: string[]): string[] {
  const forms = [Buffer.from(secret, "latin1"), Buffer.from(secret, "utf16le")];
  return dirs.flatMap((dir) =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((path) => {
        const bytes = readFileSync(path);
        return forms.some((form) => bytes.includes(form));
      }),
  );
}

export const processList = (): string =>
  execFileSync("ps", ["-ww", "-eo", "args"], { encoding: "utf8" });
