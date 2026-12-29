// The window, the hooks and the answer, on the copy of the build that a driver can attach to; and
// the same home used by this copy and by a checkout. Every session and request here is made up.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron, type ElectronApplication, type Page } from "playwright";
import {
  argsFor,
  end,
  freePort,
  inside,
  type Layout,
  layoutOf,
  led,
  linkTo,
  locks,
  ok,
  type Person,
  pairings,
  part,
  person,
  processes,
  programOf,
  quitAsked,
  realPath,
  record,
  say,
  sleep,
  start,
  system32,
  until,
  variant,
  WINDOWS,
} from "./kit.ts";
import { NOBODY } from "./open-folder.ts";

const CHECKOUT_CLI = fileURLToPath(new URL("../../../cli/src/main.ts", import.meta.url));
/** Windows has no signal to stop an engine with: it is asked as the app asks its own. */
const PARENT_PORT = new URL("../../e2e/parent-port.ts", import.meta.url).href;
const CLAUDE_SESSION = "00000000-0000-4000-8000-00000000c1a0";
const CODEX_SESSION = "00000000-0000-4000-8000-0000000000de";

const HOSTILE = {
  TASKVILLE_NODE: "/nowhere/node",
  NODE_PATH: "/nowhere",
  APPIMAGE: "/nowhere/Other.AppImage",
};

async function open(build: Layout, who: Person, port: number) {
  const from = Date.now();
  const app = await _electron.launch({
    executablePath: build.start,
    // Where there is no graphics card to draw with, the city is drawn in software. The build as it
    // is refuses this switch: it is for this copy alone.
    args: [...argsFor(who, port), "--enable-unsafe-swiftshader"],
    // As surroundings that try to choose what the app's own commands run.
    env: { ...who.env, ...HOSTILE },
    // Without this Playwright starts Electron on Linux with `--no-sandbox`.
    chromiumSandbox: true,
  });
  // Playwright starts it in a process group of its own.
  led(app.process(), from);
  return app;
}

/** What each window shows, for when the city is not among them. */
const windows = (app: ElectronApplication) =>
  Promise.all(
    app.windows().map(async (page) => {
      const seen = await page
        .evaluate(() => ({
          session: document.documentElement.dataset.session,
          canvases: document.querySelectorAll("canvas").length,
          text: document.body.textContent?.slice(0, 200),
        }))
        .catch((error: Error) => error.message);
      return { url: page.url().replace(/#.*/, ""), seen };
    }),
  );

/** The window that shows the paired city, drawn. */
async function city(app: ElectronApplication, port: number): Promise<Page> {
  try {
    return await until(
      "the paired city",
      async () => {
        for (const page of app.windows()) {
          if (!page.url().startsWith(`http://127.0.0.1:${port}`)) continue;
          const paired = await page.evaluate(
            () => document.documentElement.dataset.session === "paired",
          );
          if (paired && (await page.locator('[data-testid="scene-root"] canvas').count()) > 0) {
            return page;
          }
        }
        return undefined;
      },
      60_000,
    );
  } catch (error) {
    say(`    the windows were: ${JSON.stringify(await windows(app))}`);
    throw error;
  }
}

/** Quits as the app's own Quit does: a last window may close without the app ending. */
async function quitApp(app: ElectronApplication): Promise<void> {
  const exited = new Promise((done) => app.process().once("exit", done));
  await app.evaluate(({ app: it }) => {
    setImmediate(() => it.quit());
  });
  await exited;
}

async function quit(app: ElectronApplication, work: string, who: Person): Promise<void> {
  // On Windows Playwright's child is the cmd.exe it started the app with.
  const group = app.process().pid;
  await quitApp(app);
  await until("no process of the app", () => processes(work, group).length === 0, 30_000);
  ok("quitting left no process of the app, its engine or its hooks", true);
  ok(`and no record or lock (${locks(who).join(", ") || "none"})`, locks(who).length === 0);
}

/**
 * Runs the build's command line as a screen of the app would: under Electron, as a utility
 * process. Such a process does not end by itself, so it is ended once it has printed `last`.
 */
const appCli = (app: ElectronApplication, cwd: string, args: string[], last: string) =>
  app.evaluate(
    ({ app: it, utilityProcess }, given) =>
      new Promise<{ finished: boolean; out: string }>((done) => {
        const child = utilityProcess.fork(
          `${it.getAppPath()}/engine/bin/taskville.js`,
          given.args,
          {
            cwd: given.cwd,
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let out = "";
        const over = (finished: boolean) => {
          child.kill();
          done({ finished, out });
        };
        const read = (chunk: Buffer) => {
          out += chunk;
          if (out.includes(given.last)) over(true);
        };
        child.stdout?.on("data", read);
        child.stderr?.on("data", read);
        child.once("exit", () => setTimeout(() => over(out.includes(given.last)), 200));
        setTimeout(() => over(false), 60_000);
      }),
    { cwd, args, last },
  );

/**
 * Chooses `project` as a person does: the menu, the folder. The system's own dialog to choose a
 * folder cannot be driven, so it is stood in for.
 */
async function chooseInWindow(app: ElectronApplication, project: string): Promise<Page> {
  await app.evaluate(({ Menu, dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
    Menu.getApplicationMenu()?.getMenuItemById("connect")?.click();
  }, project);
  const page = await until("the window that connects", () =>
    app.windows().find((one) => one.url().endsWith("/connect.html")),
  );
  await page.getByRole("button", { name: "Choose a folder..." }).click();
  return page;
}

/** Chooses the folder and gives the yes. */
async function connectInWindow(app: ElectronApplication, project: string): Promise<void> {
  const page = await chooseInWindow(app, project);
  await page.getByRole("button", { name: "Yes, connect" }).click();
  await until("the window to say it is connected", async () =>
    (await page.getByRole("status").textContent())?.includes("show up in Taskville"),
  );
  // The window may be gone before its click is reported as done.
  await page
    .getByRole("button", { name: "Close", exact: true })
    .click()
    .catch((error: Error) => {
      if (!/has been closed/.test(String(error))) throw error;
    });
  await until("that window to be gone", () => page.isClosed());
}

export interface Handler {
  type: string;
  command?: string;
  args?: string[];
  url?: string;
  headers?: { Authorization: string };
}
export const handler = (file: string, event: string): Handler => {
  const settings = JSON.parse(readFileSync(file, "utf8")) as {
    hooks: Record<string, { hooks: Handler[] }[]>;
  };
  const found = settings.hooks[event]?.[0]?.hooks[0];
  if (found === undefined) throw new Error(`${file} has no hook for ${event}`);
  return found;
};

/** Whether `handler` runs `node`: by itself, or as the first word of a command for a shell. */
export function runsNode(handler: Handler, node: string): boolean {
  if (!WINDOWS) return handler.command?.includes(`'${node}'`) === true;
  // On Windows Claude Code runs it with no shell, and Codex in PowerShell.
  if (handler.args !== undefined) return handler.command === node;
  return handler.command?.startsWith(`& '${node.replaceAll("'", "''")}' `) === true;
}

/**
 * Runs an installed hook as the coding tool does, the hook's JSON on stdin: with its arguments and
 * no shell where it has them, else in a shell, on Windows PowerShell as Codex does.
 */
function hook(handler: Handler, payload: object, cwd: string, env: Record<string, string>) {
  const command = handler.command as string;
  const [program, args] =
    handler.args !== undefined
      ? [command, handler.args]
      : WINDOWS
        ? [
            system32("WindowsPowerShell\\v1.0\\powershell.exe"),
            ["-NoProfile", "-NonInteractive", "-Command", command],
          ]
        : ["/bin/sh", ["-c", command]];
  return new Promise<{ out: string; complaints: string }>((done, fail) => {
    const child = spawn(program, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let complaints = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      complaints += chunk;
    });
    child.on("close", (code) => {
      if (complaints !== "") say(`    the hook said: ${complaints.trim()}`);
      if (code === 0) done({ out, complaints });
      else fail(new Error(`${command} ended with ${code}: ${complaints}`));
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

/** Selects the agent that needs the person, and answers its request. */
async function answerInWindow(
  page: Page,
  agent: string,
  answer: "Allow once" | "Deny",
  picture?: () => Promise<void>,
) {
  const row = page.getByTestId("agent-list").locator(`[data-agent-id="${agent}"]`);
  await page.locator(`[data-agent-id="${agent}"][data-urgent="true"]`).first().waitFor();
  await row.click();
  await page.getByTestId("action-card").waitFor();
  await picture?.();
  await page.getByRole("button", { name: answer, exact: true }).click();
}

export async function driven(
  build: Layout,
  work: string,
  pictures: (page: Page, name: string) => Promise<void>,
): Promise<Person> {
  part("The window, the hooks and an answer (the copy a driver can attach to)");
  const who = person(join(work, "driven-person"));
  const port = await freePort();
  // Started by a way that is a link: what is written into the hooks must name the folder itself.
  const linked = layoutOf(linkTo(build.root, join(work, "a link to the copy \u00fc")));
  const started = Date.now();
  const app = await open(linked, who, port);
  try {
    const page = await city(app, port);
    say(`    from start to the city: ${((Date.now() - started) / 1000).toFixed(1)} s`);
    const drawnBy = await page.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl2");
      const info = gl?.getExtension("WEBGL_debug_renderer_info");
      return gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "unknown";
    });
    say(`    drawn by: ${drawnBy}`);
    const engine = record(who.home);
    const own = await app.evaluate(() => ({
      node: process.env.TASKVILLE_NODE,
      dropped: [process.env.NODE_PATH, process.env.APPIMAGE].every((value) => value === undefined),
    }));
    ok(
      `started with a Node, NODE_PATH and APPIMAGE chosen for it, the app keeps none (${own.node})`,
      own.dropped && realPath(own.node as string) === realPath(build.node),
    );
    ok("the app started an engine of its own", engine !== undefined);
    const enginesProgram = programOf(engine?.pid as number);
    ok(
      `the engine runs under the build's own program (${enginesProgram})`,
      inside(enginesProgram, build.root),
    );
    ok("the window paired by itself, once", pairings(who.home) === 1);
    await pictures(page, "1-city");

    const project = join(who.dir, "synthetic project \u00fc");
    mkdirSync(project, { mode: 0o700 });
    execFileSync("git", ["init", "-q"], { cwd: project, env: who.env });
    await connectInWindow(app, project);
    ok("the project was connected in the app's own window", true);
    // Codex has no window yet: what one would do.
    const url = `http://127.0.0.1:${port}`;
    const install = ["install", "codex", "--scope", "project", "--yes", "--home", who.home];
    install.push("--url", url);
    const ran = await appCli(app, project, install, "Installed Taskville hooks");
    ok(`\`install codex\` ran from inside the app`, ran.finished);
    const claude = join(project, ".claude/settings.local.json");
    const codex = join(project, ".codex/hooks.json");
    const node = realPath(build.node);
    const written = readFileSync(claude, "utf8") + readFileSync(codex, "utf8");
    ok(
      `the hooks name the Node that the build brings, by its own path (${node})`,
      runsNode(handler(claude, "SessionStart"), node),
    );
    ok(
      "the hooks installed from inside the app name it too",
      runsNode(handler(codex, "SessionStart"), node),
    );
    const electron = [linked.fused, realPath(build.fused)];
    ok(
      "and Electron's program is named nowhere",
      // In the file's own writing too, where a backslash is two.
      !electron.some((path) => written.includes(JSON.stringify(path).slice(1, -1))),
    );

    const base = {
      session_id: CLAUDE_SESSION,
      transcript_path: join(who.env.HOME as string, `.claude/projects/p/${CLAUDE_SESSION}.jsonl`),
      cwd: project,
    };
    const tool = { tool_name: "Bash", tool_input: { command: "echo synthetic" } };
    const send = (event: string, more: object) =>
      hook(handler(claude, event), { ...base, hook_event_name: event, ...more }, project, who.env);
    await page.getByRole("button", { name: /^Agents \d+$/ }).click();
    const agent = `claude-code:${CLAUDE_SESSION}`;
    const row = page.getByTestId("agent-list").locator(`[data-agent-id="${agent}"]`);
    ok("no agent is there yet", (await row.count()) === 0);
    // SessionStart goes through the context filter, which only runs if that Node runs.
    await send("SessionStart", { source: "startup" });
    await row.waitFor();
    ok("SessionStart through the installed hook made the agent appear", true);
    await send("UserPromptSubmit", { prompt: "A made-up request" });
    await send("PreToolUse", { ...tool, tool_use_id: "synthetic-1" });
    await send("PostToolUse", { ...tool, tool_use_id: "synthetic-1", tool_response: {} });
    await pictures(page, "2-agent");

    // Claude Code's bridge is an `http` hook: it posts the request itself, with the token in the
    // variable the settings name. This does what it does.
    const bridge = handler(claude, "PermissionRequest");
    const token = readFileSync(join(who.home, "bridge-token"), "utf8").trim();
    const asked = fetch(bridge.url as string, {
      method: "POST",
      headers: {
        authorization: (bridge.headers as { Authorization: string }).Authorization.replace(
          "$TASKVILLE_BRIDGE_TOKEN",
          token,
        ),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        ...base,
        hook_event_name: "PermissionRequest",
        permission_mode: "default",
        ...tool,
        permission_suggestions: [],
      }),
    }).then((response) => response.text());
    await answerInWindow(page, agent, "Allow once", () => pictures(page, "3-request"));
    const answer = await asked;
    say(`    Claude Code's hook got: ${answer}`);
    ok("that is Allow", JSON.parse(answer).hookSpecificOutput.decision.behavior === "allow");

    // Put the answered card away, as a person would: on a small window it lies over the list.
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByTestId("action-card").waitFor({ state: "hidden" });

    // Codex has no `http` hook: the installed forwarder is a program that prints the answer.
    const codexBase = { session_id: CODEX_SESSION, cwd: project, model: "synthetic-model" };
    await hook(
      handler(codex, "SessionStart"),
      { ...codexBase, hook_event_name: "SessionStart", source: "startup" },
      project,
      who.env,
    );
    const second = `codex:${CODEX_SESSION}`;
    await page.getByTestId("agent-list").locator(`[data-agent-id="${second}"]`).waitFor();
    // A Codex request waits five seconds, and only for a window that shows its project alone
    // while there is more than one: choose it in the header, as a person would.
    // A wide header has a chip for each project, a small window a menu.
    const chip = page.locator('[aria-label="Projects"] [aria-pressed]', { hasText: "synthetic" });
    if (await chip.isVisible()) await chip.click();
    else {
      const menu = page.getByRole("combobox", { name: "Project" });
      const name = await menu.locator("option", { hasText: "synthetic" }).textContent();
      await menu.selectOption(name as string);
    }
    await sleep(500);
    const forwarded = hook(
      handler(codex, "PermissionRequest"),
      { ...codexBase, hook_event_name: "PermissionRequest", ...tool },
      project,
      who.env,
    );
    await answerInWindow(page, second, "Deny");
    const { out: printed } = await forwarded;
    say(`    Codex's forwarder printed: ${printed}`);
    ok("that is Deny", JSON.parse(printed).hookSpecificOutput.decision.behavior === "deny");

    await quit(app, work, who);
  } catch (error) {
    // What the window showed when a step failed.
    for (const page of app.windows()) await pictures(page, "failure").catch(() => {});
    await app.close().catch(() => {});
    throw error;
  }
  return who;
}

/**
 * The build unpacked where the list lets another account write (Windows): what the app says about
 * it. `build` lies in such a folder, as does the copy that a driver attaches to.
 */
export async function fromOpenFolder(
  build: Layout,
  work: string,
  beside: string,
  pictures: (page: Page, name: string) => Promise<void>,
): Promise<void> {
  const as = person(join(work, "open-folder-person"));
  const first = start(build.start, argsFor(as, await freePort()), as.env);
  try {
    await until(
      "an engine that was paired with",
      () => record(as.home) && pairings(as.home),
      60_000,
    );
    ok("as it is, it starts and pairs: it does not look at who may change its own folder", true);
    quitAsked(first);
    await until("the app to leave", () => first.code() !== undefined);
  } finally {
    await end(first, work);
  }

  const copy = variant(build, beside, {
    fuses: { runAsNode: true, nodeOptions: true, nodeCliInspect: true },
    guard: false,
  });
  const who = person(join(work, "open-folder-driven"));
  const port = await freePort();
  const app = await open(copy, who, port);
  try {
    await city(app, port);
    const project = join(who.dir, "synthetic project \u00fc");
    mkdirSync(project, { mode: 0o700 });
    execFileSync("git", ["init", "-q"], { cwd: project, env: who.env });
    const page = await chooseInWindow(app, project);
    const said = await until("the window to say why not", async () => {
      const text = await page.getByRole("status").textContent();
      const all = `${text}\n${await page.locator("body").textContent()}`;
      return all.includes("cannot be used for hooks") ? all : undefined;
    });
    await pictures(page, "4-open-folder");
    say(
      `    the window says: ${/taskville: [^\n]*|[A-Z]:\\[^\n]*cannot be used[^\n]*/.exec(said)?.[0] ?? said}`,
    );
    ok(
      "connecting a project is refused, and the window says why",
      said.includes(`another account (${NOBODY})`),
    );
    ok(
      "no yes is offered, and nothing was written into the project",
      (await page.getByRole("button", { name: "Yes, connect" }).isHidden()) &&
        !existsSync(join(project, ".claude")),
    );
    await quit(app, work, who);
  } catch (error) {
    await app.close().catch(() => {});
    throw error;
  }
}

/** A checkout's command line on a home, with this computer's Node and PATH. */
const checkout = (who: Person, cwd: string, args: string[]) =>
  execFileSync(process.execPath, [CHECKOUT_CLI, ...args, "--home", who.home], {
    cwd,
    env: { ...who.env, PATH: process.env.PATH as string },
    encoding: "utf8",
  });

/** `taskville start` of a checkout, in the foreground of nobody's terminal. */
async function checkoutEngine(who: Person, port: number) {
  const asked = WINDOWS ? ["--import", PARENT_PORT] : [];
  const started = start(
    process.execPath,
    [...asked, CHECKOUT_CLI, "start", "--no-open", "--home", who.home, "--port", String(port)],
    { ...who.env, PATH: process.env.PATH as string },
  );
  const link = await until(
    "the checkout engine's link",
    () => /(http:\/\/\S+#pair=[\w-]+)/.exec(started.said())?.[1],
    180_000,
  );
  const stop = async () => {
    if (WINDOWS) started.child.send("stop", () => {});
    else started.child.kill("SIGINT");
    await until("the checkout engine to stop", () => started.code() !== undefined);
  };
  return { link, stop, started };
}

/** One home, used by the build and by a checkout, in both directions. */
export async function homes(build: Layout, work: string, fromBuild: Person): Promise<void> {
  part("One home for a checkout and the build");
  const listed = (who: Person) => checkout(who, work, ["project", "list"]);
  {
    const engine = await checkoutEngine(fromBuild, await freePort());
    ok(
      "a checkout's engine opens the home the build made, with the project its init added",
      listed(fromBuild).includes("synthetic project \u00fc"),
    );
    await engine.stop();
  }

  const who = person(join(work, "shared-person"));
  const port = await freePort();
  const engine = await checkoutEngine(who, port);
  const first = record(who.home)?.pid;
  checkout(who, work, ["project", "add", "--name", "from-checkout"]);
  const app = await open(build, who, port);
  try {
    const ask = await until("the app to ask for a link", async () => {
      for (const page of app.windows()) {
        if (await page.locator("#link").isVisible()) return page;
      }
      return undefined;
    });
    ok("the build finds the checkout's engine and starts none", record(who.home)?.pid === first);
    await ask.locator("#link").fill(engine.link);
    await ask.locator("#connect").click();
    await city(app, port);
    ok("and shows its city once the link is pasted", true);
    await quitApp(app);
    ok("quitting the app leaves the checkout's engine running", record(who.home)?.pid === first);
  } catch (error) {
    await app.close().catch(() => {});
    await engine.stop();
    throw error;
  }
  await engine.stop();

  const own = start(build.start, argsFor(who, port), who.env);
  try {
    // Its window still holds the session of its pairing with the checkout's engine, so no second
    // link is used: what shows the home is shared is the engine and what it lists.
    await until("the build's engine", () => record(who.home), 60_000);
    const pid = record(who.home)?.pid as number;
    ok(
      "the build then starts its own engine on that home, with the checkout's project",
      listed(who).includes("from-checkout"),
    );
    const again = checkout(who, work, ["start", "--no-open"]);
    ok(
      "and a checkout finds the build's engine instead of starting one",
      again.includes("already running") && record(who.home)?.pid === pid,
    );
  } finally {
    await end(own, work);
  }
  writeFileSync(join(who.dir, "done"), "");
}
