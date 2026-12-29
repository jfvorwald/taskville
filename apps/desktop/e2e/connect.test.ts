// Connect a project in the app (M13.05): the real app, real engines, throwaway homes, folders and
// repositories. What is written is compared byte for byte.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type { ClientRequest } from "node:http";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Page } from "playwright";
import { afterAll, describe, expect, it } from "vitest";
import {
  cleanUp,
  cli,
  folder,
  freePort,
  impostor,
  markingProgram,
  serve,
  startApp,
  until,
  WINDOWS,
} from "./harness.ts";

afterAll(cleanUp);

type App = Awaited<ReturnType<typeof startApp>>;

const SETTINGS = '{\n  "model": "opus"\n}\n';

/** A repository of one commit's worth of nothing, with a settings file of its own. */
function project(name = "my-app"): { repo: string; settings: string } {
  const repo = join(folder("repos"), name);
  mkdirSync(join(repo, ".claude"), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const settings = join(repo, ".claude", "settings.local.json");
  writeFileSync(settings, SETTINGS);
  // The long form of its name, which git and the engine answer with on Windows.
  const real = realpathSync.native(repo);
  return { repo: real, settings: join(real, ".claude", "settings.local.json") };
}

/** Everything below `dir`: each name, and the bytes and mode of each file. */
function contents(dir: string): Record<string, string> {
  if (!existsSync(dir)) return {};
  return Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true }).map((entry) => {
      const path = join(entry.parentPath, entry.name);
      const file = entry.isFile();
      return [path, file ? `${statSync(path).mode} ${readFileSync(path, "base64")}` : "not a file"];
    }),
  );
}

const projects = (home: string): string[] =>
  (
    JSON.parse(cli(["project", "list", "--json", "--home", home])) as {
      projects: { name: string }[];
    }
  ).projects.map((one) => one.name);

/** An engine that runs already, and the app showing its city from the home's store. */
async function cityOfAServedEngine(more: { env?: Record<string, string>; offer?: boolean } = {}) {
  const home = folder("home");
  const person = folder("person");
  const profile = folder("profile");
  const port = await freePort();
  const engine = await serve(home, port);
  const launch = { home, port, profile, ...more, env: { HOME: person, ...more.env } };
  const app = await startApp(launch);
  const ask = await app.ownPage("ask");
  await ask.getByLabel("Pairing link").fill(engine.link);
  await ask.getByLabel("Pairing link").press("Enter");
  await app.city(engine.origin);
  /** Everything that a yes can change. */
  const state = (repo: string) => ({
    repo: contents(repo),
    person: contents(person),
    hooks: contents(join(home, "hooks")),
    projects: projects(home),
  });
  return { home, person, profile, port, engine, launch, app, state };
}

const connectPages = (app: App): Page[] =>
  app.app.windows().filter((page) => page.url().endsWith("/connect.html"));

/** The window, opened from the menu. */
async function openConnect(app: App): Promise<Page> {
  await app.app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById("connect")?.click();
  });
  return until("the window that connects", () => connectPages(app)[0]);
}

/** Picks `path` in the system's dialog, which is stood in for. */
async function pick(app: App, page: Page, path: string): Promise<void> {
  await app.app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, path);
  await page.getByRole("button", { name: "Choose a folder..." }).click();
}

const says = (page: Page, text: RegExp) =>
  expect.poll(() => page.getByRole("status").textContent(), { timeout: 20_000 }).toMatch(text);
const wrong = (page: Page, text: RegExp | string) => {
  const said = expect.poll(() => page.getByRole("alert").textContent(), { timeout: 20_000 });
  // A string is the whole of what is said.
  return typeof text === "string" ? said.toBe(text) : said.toMatch(text);
};
const yes = (page: Page) => page.getByRole("button", { name: "Yes, connect" });
/**
 * For the click or key that closes its own window: the window may be gone before Playwright is done
 * with it. Whether it goes is for the caller.
 */
const closing = (done: Promise<void>) =>
  done.catch((error) => {
    if (!/has been closed/.test(String(error))) throw error;
  });
const no = (page: Page) => closing(page.getByRole("button", { name: "No" }).click());
const change = (page: Page) => page.locator("#change");
const focused = (page: Page) => page.evaluate(() => document.activeElement?.id);

/** What a `claude` that only says its token is given by `line`, run as a person runs it. */
function tokenGivenBy(line: string): string {
  const tools = folder("claude");
  if (WINDOWS) writeFileSync(join(tools, "claude.cmd"), "@echo %TASKVILLE_BRIDGE_TOKEN%\r\n");
  else {
    const program = '#!/bin/sh\nprintf %s "$TASKVILLE_BRIDGE_TOKEN"\n';
    writeFileSync(join(tools, "claude"), program, { mode: 0o755 });
  }
  const env = { ...process.env };
  // Windows calls it `Path`, and a copy of the environment has one case only.
  const name = Object.keys(env).find((one) => one.toUpperCase() === "PATH") ?? "PATH";
  env[name] = `${tools}${delimiter}${env[name]}`;
  const [shell, args] = WINDOWS
    ? ["powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", line]]
    : ["/bin/sh", ["-c", line]];
  return execFileSync(shell, args, { encoding: "utf8", env }).trim();
}
const startLine = (page: Page) => page.locator("#start");

describe("connecting a project", () => {
  it("shows the whole change, writes it after a yes by keyboard, and says what now happens", async () => {
    // With a space in its path: the line that starts Claude Code names a file in it.
    const home = folder("home of mine");
    const person = folder("person");
    const port = await freePort();
    // The app's own engine, as a person with no terminal has it.
    const app = await startApp({ home, port, profile: folder("profile"), env: { HOME: person } });
    await app.city(`http://127.0.0.1:${port}`);
    const { repo, settings } = project();
    const before = { repo: contents(repo), person: contents(person), projects: projects(home) };

    const page = await openConnect(app);
    await says(page, /^Choose a project's folder/);
    expect(await focused(page)).toBe("pick");
    expect(await yes(page).isVisible()).toBe(false);
    expect(
      await page.evaluate(() => Object.keys((window as never as { taskville: object }).taskville)),
    ).toEqual(["view", "pick", "yes", "close"]);
    // One at a time.
    await openConnect(app);
    expect(connectPages(app)).toHaveLength(1);

    await page.setViewportSize({ width: 480, height: 360 });
    await pick(app, page, repo);
    await says(page, /^Nothing is written yet/);
    expect(await startLine(page).isVisible()).toBe(false);
    const shown = (await change(page).textContent()) ?? "";
    for (const part of [
      "Project: add my-app (my-app)",
      `Settings file: ${settings}`,
      `${settings}.taskville-backup`,
      "SessionStart",
      "PermissionRequest",
    ]) {
      expect(shown).toContain(part);
    }
    expect(await page.locator("#question").textContent()).toContain("Add my-app and write");
    expect({ repo: contents(repo), person: contents(person), projects: projects(home) }).toEqual(
      before,
    );
    expect(existsSync(join(home, "hooks"))).toBe(false);
    // It is read from its top: the sentence that nothing is written is what is seen first.
    expect(await page.evaluate(() => document.querySelector("main")?.scrollTop)).toBe(0);
    // At 480 x 360: nothing runs off to the side, all of it is reached by scrolling, and yes and
    // no stay in view.
    const inView = () =>
      page.evaluate(() =>
        [...document.querySelectorAll("footer button:not([hidden])")].every((button) => {
          const box = button.getBoundingClientRect();
          return box.top >= 0 && box.bottom <= innerHeight && box.right <= innerWidth;
        }),
      );
    expect(await inView()).toBe(true);
    const sizes = await page.evaluate(() => {
      const main = document.querySelector("main") as HTMLElement;
      const pre = document.querySelector("#change") as HTMLElement;
      return [main.scrollHeight - main.clientHeight, pre.scrollWidth - pre.clientWidth];
    });
    expect(sizes[0]).toBeGreaterThan(0);
    expect(sizes[1]).toBeLessThanOrEqual(0);
    // The keyboard starts on what is read, not on a button that writes, and scrolls it.
    expect(await focused(page)).toBe("change");
    await page.keyboard.press("End");
    await expect
      .poll(() => page.locator("#question").evaluate((q) => q.getBoundingClientRect().top))
      .toBeLessThan(360);
    expect(await inView()).toBe(true);
    for (const id of ["close", "pick", "yes"]) {
      await page.keyboard.press("Tab");
      expect(await focused(page)).toBe(id);
    }
    await page.keyboard.press("Enter");

    await says(page, /^Claude Code sessions started in that folder from now on show up/);
    expect(await change(page).textContent()).toMatch(/Added project my-app[\s\S]*Installed/);
    expect(await yes(page).isVisible()).toBe(false);
    expect(readFileSync(settings, "utf8")).toContain("SessionStart");
    // The hooks name a Node to run their programs with, never the app's own program.
    // As JSON writes it: a Windows path has backslashes.
    expect(readFileSync(settings, "utf8")).toContain(
      JSON.stringify(realpathSync(process.execPath)).slice(1, -1),
    );
    expect(readFileSync(settings, "utf8")).not.toMatch(/electron/i);
    expect(projects(home)).toContain("my-app");
    expect(contents(person)).toEqual(before.person);
    // How to start Claude Code so that the app can answer it: one line, above all the rest, that
    // works as it stands and does not show the token.
    const token = readFileSync(join(home, "bridge-token"), "utf8").trim();
    await says(page, /start Claude Code there with this line:$/);
    const start = (await startLine(page).textContent()) ?? "";
    expect(tokenGivenBy(start)).toBe(token);
    expect(await page.locator("body").textContent()).not.toContain(token);
    expect(await change(page).textContent()).toContain(start);
    const seen = () =>
      startLine(page).evaluate((line) => {
        const box = line.getBoundingClientRect();
        const footer = document.querySelector("footer") as HTMLElement;
        return box.top >= 0 && box.bottom <= footer.getBoundingClientRect().top;
      });
    await page.setViewportSize({ width: 640, height: 640 });
    expect(await seen()).toBe(true);
    // One click selects the whole of it, and nothing else.
    await startLine(page).click();
    expect(await page.evaluate(() => getSelection()?.toString())).toBe(start);

    // Picked again: it is connected, and there is nothing to say yes to. The line is said again.
    await pick(app, page, repo);
    await says(page, /^That folder is connected already.* with this line:$/);
    expect(await yes(page).isVisible()).toBe(false);
    expect(await startLine(page).textContent()).toBe(start);
    await app.close();
  });

  it("leaves everything as it was after a no, a closed window and a quit", async () => {
    const { app, state } = await cityOfAServedEngine();
    const { repo } = project();
    const before = state(repo);
    const preview = async () => {
      const page = await openConnect(app);
      await pick(app, page, repo);
      await says(page, /^Nothing is written yet/);
      return page;
    };
    const gone = () => until("the window to be gone", () => connectPages(app).length === 0);
    await no(await preview());
    await gone();
    expect(state(repo)).toEqual(before);
    await (await preview()).close();
    await gone();
    expect(state(repo)).toEqual(before);
    await preview();
    await app.close();
    expect(state(repo)).toEqual(before);
  });

  it("writes nothing where the settings changed meanwhile, and shows the change again", async () => {
    const { app, state } = await cityOfAServedEngine();
    const { repo, settings } = project();
    const page = await openConnect(app);
    await pick(app, page, repo);
    await says(page, /^Nothing is written yet/);
    writeFileSync(settings, '{\n  "model": "haiku"\n}\n');
    const changed = state(repo);
    await yes(page).click();
    await says(page, /^Something changed while you read/);
    expect(await change(page).textContent()).toContain('"haiku"');
    expect(state(repo)).toEqual(changed);
    await yes(page).click();
    await says(page, /^Claude Code sessions/);
    expect(readFileSync(settings, "utf8")).toContain("SessionStart");
    expect(readFileSync(settings, "utf8")).toContain("haiku");
    await app.close();
  });

  it("sends nothing to what took the engine's place between the change and the yes", async () => {
    const { app, engine, port } = await cityOfAServedEngine();
    const { repo } = project();
    const page = await openConnect(app);
    await pick(app, page, repo);
    await says(page, /^Nothing is written yet/);
    const before = contents(repo);
    await engine.stop();
    const other = await impostor(undefined, port);
    await yes(page).click();
    await wrong(page, /stopped or changed, so nothing was sent/);
    expect(other.asked.filter((path) => path !== "/health")).toEqual([]);
    expect(contents(repo)).toEqual(before);
    await app.close();
    await other.close();
  });

  /** A `PATH` of a folder that holds Node and nothing else. */
  const nodeAlone = () => {
    const dir = folder("tools");
    if (WINDOWS) copyFileSync(process.execPath, join(dir, "node.exe"));
    else symlinkSync(process.execPath, join(dir, "node"));
    return { PATH: dir };
  };

  /**
   * Every command the app runs from here on loads `code` before anything, in its own Node. Said in
   * the app's own environment, which its commands get: Playwright takes it out of a launch's.
   */
  const inCommands = async (app: App, code: string) => {
    const module = join(folder("preload"), "first.mjs");
    writeFileSync(module, `if (process.argv.includes("--piped")) {\n${code}\n}\n`);
    await app.app.evaluate(
      (_electron, options) => {
        process.env.NODE_OPTIONS = options;
      },
      `--import=${pathToFileURL(module).href}`,
    );
  };

  it.each([
    [
      "a folder that is no repository",
      () => folder("plain"),
      /not inside a Git repository\. Choose your project's folder/,
      false,
    ],
    [
      "settings that cannot be read, and none of what stands in them",
      () => {
        const { repo, settings } = project();
        writeFileSync(settings, '{ "key": hunter2 }\n');
        return repo;
      },
      /settings\.local\.json is not valid JSON\. Fix it first; nothing was written\.$/,
      false,
    ],
    [
      "a link in the place of the settings folder",
      () => {
        const { repo } = project();
        const other = project("other");
        rmSync(join(repo, ".claude"), { recursive: true });
        // By a junction on Windows, which anybody may make; elsewhere the type says nothing.
        symlinkSync(join(other.repo, ".claude"), join(repo, ".claude"), "junction");
        return repo;
      },
      // The whole of it, whatever stands in the path: a temporary folder may have a space in it.
      (repo: string) =>
        `${join(repo, ".claude")} is a symlink, so nothing was written. Put a real file or folder there, then try again.`,
      false,
    ],
    ["no git", () => project().repo, /^git was not found\. Install Git/, true],
  ])("says in one sentence what is wrong: %s", async (_what, make, sentence, noGit) => {
    const repo = make();
    const { app, state } = await cityOfAServedEngine(noGit ? { env: nodeAlone() } : {});
    const before = state(repo);
    const page = await openConnect(app);
    await pick(app, page, repo);
    await wrong(page, typeof sentence === "function" ? sentence(repo) : sentence);
    expect(await page.getByRole("alert").textContent()).not.toContain("hunter2");
    expect(await yes(page).isVisible()).toBe(false);
    expect(await change(page).isVisible()).toBe(false);
    expect(state(repo)).toEqual(before);
    await app.close();
  });

  const planted = (dir: string, mark: string) => {
    mkdirSync(dir, { recursive: true });
    for (const name of ["node", "git"]) markingProgram(join(dir, name), mark);
  };

  // A folder somebody cloned is picked, and `PATH` has a `.` in it.
  it("runs no program that lies in the picked folder", async () => {
    const ran = join(folder("marks"), "ran");
    const { repo } = project();
    planted(repo, ran);
    const { app } = await cityOfAServedEngine({
      env: { PATH: `.${delimiter}${process.env.PATH}` },
    });
    const page = await openConnect(app);
    await pick(app, page, repo);
    await says(page, /^Nothing is written yet/);
    expect(existsSync(ran)).toBe(false);
    await app.close();
  });

  it.each([
    ["node is looked for", {}],
    ["node is named", { TASKVILLE_NODE: process.execPath }],
  ])("starts nothing where no path is left to search, while %s", async (_what, more) => {
    const ran = join(folder("marks"), "ran");
    const { repo } = project();
    planted(repo, ran);
    const { app, state } = await cityOfAServedEngine({ env: { PATH: ".", ...more } });
    const before = state(repo);
    const page = await openConnect(app);
    await pick(app, page, repo);
    await wrong(page, /^Nothing was run: this app's PATH names no folder/);
    expect(existsSync(ran)).toBe(false);
    expect(state(repo)).toEqual(before);
    await app.close();
  });

  it("searches no whole path that lies in the picked folder", async () => {
    const ran = join(folder("marks"), "ran");
    const { repo } = project();
    planted(join(repo, "bin"), ran);
    const PATH = `${join(repo, "bin")}${delimiter}${process.env.PATH}`;
    const { app } = await cityOfAServedEngine({ env: { PATH } });
    const page = await openConnect(app);
    await pick(app, page, repo);
    await says(page, /^Nothing is written yet/);
    expect(existsSync(ran)).toBe(false);
    await app.close();
  });

  // The engine's answer to the new project comes late for the folder "slow".
  it("lets a yes finish however late the engine answers, and quits only then", async () => {
    const { app, home } = await cityOfAServedEngine();
    await inCommands(
      app,
      // Its whole process sleeps when the engine's answer arrives, before it is read.
      `const { subscribe } = await import("node:diagnostics_channel");
subscribe("http.client.response.finish", ({ request }) => {
  if (request.method !== "POST" || !process.cwd().endsWith("slow")) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10_000);
});`,
    );
    const slow = project("slow");
    const quick = project("quick");
    const page = await openConnect(app);
    await pick(app, page, slow.repo);
    await says(page, /^Nothing is written yet/);
    // The half minute of the limit is half a second while the yes is given.
    await app.app.evaluate(() => {
      const real = globalThis.setTimeout;
      Object.assign(globalThis, { real });
      globalThis.setTimeout = ((step: () => void, ms?: number) =>
        real(step, ms === 30_000 ? 500 : ms)) as typeof setTimeout;
    });
    await yes(page).click();
    await until("the project to be added", () => projects(home).includes("slow"));
    await app.app.evaluate(() => {
      globalThis.setTimeout = (globalThis as unknown as { real: typeof setTimeout }).real;
    });
    // Its window is closed, and another folder is connected while it still writes.
    await page.close();
    await until("the window to be gone", () => connectPages(app).length === 0);
    const next = await openConnect(app);
    await pick(app, next, quick.repo);
    await says(next, /^Nothing is written yet/);
    await yes(next).click();
    await says(next, /^Claude Code sessions/);
    expect(readFileSync(slow.settings, "utf8")).toBe(SETTINGS);
    // Read when the app's process ends: closing it here also waits for what it left running.
    let atExit = "";
    app.app.process().once("exit", () => {
      atExit = readFileSync(slow.settings, "utf8");
    });
    await app.close();
    expect(atExit).toContain("SessionStart");
    expect(readFileSync(quick.settings, "utf8")).toContain("SessionStart");
  });

  it("starts nothing for a window that closed while the engine was asked", async () => {
    const runs = join(folder("marks"), "runs");
    const { app, home, state } = await cityOfAServedEngine();
    await inCommands(
      app,
      `const { appendFileSync } = await import("node:fs");
appendFileSync(${JSON.stringify(runs)}, "run\\n");`,
    );
    const { repo } = project();
    const page = await openConnect(app);
    await says(page, /^Choose a project's folder/);
    // The proof is slow here, within the two seconds it is given.
    await app.app.evaluate(() => {
      Object.assign(globalThis, { asked: 0 });
      const { subscribe } = process.getBuiltinModule("node:diagnostics_channel");
      subscribe("http.client.request.created", (message) => {
        const { request } = message as { request: ClientRequest };
        if (!request.hasHeader("Taskville-Challenge")) return;
        (globalThis as unknown as { asked: number }).asked++;
        const end = request.end.bind(request);
        request.end = (() => {
          setTimeout(end, 1200);
          return request;
        }) as typeof request.end;
      });
    });
    const asked = () => app.app.evaluate(() => (globalThis as unknown as { asked: number }).asked);
    /** The record names another start, so the engine is asked anew. */
    const renew = () => {
      const file = join(home, "engine.json");
      const record = JSON.parse(readFileSync(file, "utf8"));
      writeFileSync(file, JSON.stringify({ ...record, startedAt: `${record.startedAt}.` }));
    };
    const closeWhileAsked = async (open: Page, step: () => Promise<unknown>) => {
      const before = await asked();
      renew();
      await step();
      await until("the engine to be asked", async () => (await asked()) > before);
      await open.close();
      await new Promise((done) => setTimeout(done, 4000));
    };
    const before = state(repo);
    await closeWhileAsked(page, () => pick(app, page, repo));
    expect(existsSync(runs)).toBe(false);
    // The same between the yes and its write.
    const again = await openConnect(app);
    await pick(app, again, repo);
    await says(again, /^Nothing is written yet/);
    await closeWhileAsked(again, () => yes(again).click());
    expect(state(repo)).toEqual(before);
    await app.close();
  });

  it("ends a run that takes too long, and says so", async () => {
    const { app } = await cityOfAServedEngine();
    await inCommands(app, "await new Promise((done) => setTimeout(done, 8000));");
    const { repo } = project();
    const before = contents(repo);
    // The half minute of the limit is half a second here.
    await app.app.evaluate(() => {
      const real = globalThis.setTimeout;
      globalThis.setTimeout = ((step: () => void, ms?: number) =>
        real(step, ms === 30_000 ? 500 : ms)) as typeof setTimeout;
    });
    const page = await openConnect(app);
    await pick(app, page, repo);
    await wrong(page, /^That took too long and was stopped/);
    expect(contents(repo)).toEqual(before);
    await app.close();
  });

  it("says that the engine is gone, and starts nothing against what is there", async () => {
    const { app, engine, port } = await cityOfAServedEngine();
    const { repo } = project();
    const page = await openConnect(app);
    await says(page, /^Choose a project's folder/);
    await engine.stop();
    const other = await impostor(undefined, port);
    await pick(app, page, repo);
    await wrong(page, /stopped or changed, so nothing was sent/);
    expect(other.asked.filter((path) => path !== "/health")).toEqual([]);
    expect(existsSync(`${join(repo, ".claude", "settings.local.json")}.taskville-backup`)).toBe(
      false,
    );
    await app.close();
    await other.close();
  });

  it("says of an engine known by its link where its projects are connected", async () => {
    const port = await freePort();
    const theirs = await serve(folder("home"), port);
    const app = await startApp({ home: folder("home"), port, profile: folder("profile") });
    const ask = await app.ownPage("ask");
    await ask.getByLabel("Pairing link").fill(theirs.link);
    await ask.getByLabel("Pairing link").press("Enter");
    await app.city(theirs.origin);
    const page = await openConnect(app);
    await says(page, /by its link alone\. Connect its projects where it runs, with taskville init/);
    expect(await page.getByRole("button", { name: "Choose a folder..." }).isVisible()).toBe(false);
    // The window closes under the key.
    await closing(page.keyboard.press("Enter"));
    await until("the window to be gone", () => connectPages(app).length === 0);
    await app.close();
  });

  it("shows a mark that turns the text round as a mark", async () => {
    const { app } = await cityOfAServedEngine();
    const { repo } = project("my\u202eppa");
    const page = await openConnect(app);
    await pick(app, page, repo);
    await says(page, /^Nothing is written yet/);
    const shown = `${await change(page).textContent()}${await page.locator("#question").textContent()}`;
    expect(shown).toContain("my[U+202E]ppa");
    expect(shown).not.toContain("\u202e");
    await app.close();
  });

  it("comes up the next time where its page could not be loaded", async () => {
    const { app } = await cityOfAServedEngine();
    await app.app.evaluate(({ BrowserWindow, Menu }) => {
      const real = BrowserWindow.prototype.loadFile;
      BrowserWindow.prototype.loadFile = async () => {
        BrowserWindow.prototype.loadFile = real;
        throw new Error("not loaded");
      };
      Menu.getApplicationMenu()?.getMenuItemById("connect")?.click();
    });
    const page = await openConnect(app);
    await says(page, /^Choose a project's folder/);
    await app.close();
  });

  it("is offered once, by itself, to a home with no project of its own", async () => {
    const home = folder("home");
    const port = await freePort();
    const launch = { home, port, profile: folder("profile"), offer: true };
    const env = { HOME: folder("person") };
    const app = await startApp({ ...launch, env });
    await app.city(`http://127.0.0.1:${port}`);
    const page = await until("the offer", () => connectPages(app)[0]);
    await says(page, /^Choose a project's folder/);
    await closing(page.getByRole("button", { name: "Not now" }).click());
    await until("the window to be gone", () => connectPages(app).length === 0);
    // The menu has it for later, with its key, on a bar that stays out of sight.
    expect(
      await app.app.evaluate(({ Menu, BrowserWindow }) => [
        Menu.getApplicationMenu()?.getMenuItemById("connect")?.accelerator,
        // macOS has one menu bar for the screen, and nothing to hide.
        BrowserWindow.getAllWindows().every(
          (window) => process.platform === "darwin" || window.isMenuBarAutoHide(),
        ),
      ]),
    ).toEqual(["CmdOrCtrl+O", true]);
    await app.close();

    const again = await startApp({ ...launch, env });
    await again.city(`http://127.0.0.1:${port}`);
    await new Promise((done) => setTimeout(done, 3000));
    expect(connectPages(again)).toHaveLength(0);
    await again.close();
  });

  it("is not offered to a home that has a project, and still is to the next empty one", async () => {
    const home = folder("home");
    const port = await freePort();
    const engine = await serve(home, port);
    cli(["project", "add", "--name", "Early", "--root", project().repo, "--home", home]);
    await engine.stop();
    const env = { HOME: folder("person") };
    const profile = folder("profile");
    const app = await startApp({ home, port, profile, offer: true, env });
    await app.city(engine.origin);
    await new Promise((done) => setTimeout(done, 3000));
    expect(connectPages(app)).toHaveLength(0);
    await app.close();

    // Nothing was offered, so the profile has not had its turn.
    const next = await freePort();
    const launch = { home: folder("home"), port: next, profile, offer: true, env };
    const other = await startApp(launch);
    await other.city(`http://127.0.0.1:${next}`);
    await until("the offer", () => connectPages(other)[0], 10_000);
    await other.close();
  });
});
