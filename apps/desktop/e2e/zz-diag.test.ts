import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, it } from "vitest";
import { cleanUp, folder, freePort, serve, startApp, until } from "./harness.ts";

afterAll(cleanUp);
let t0 = Date.now();
const log = (s: string) => process.stdout.write(`DIAG ${((Date.now() - t0) / 1000).toFixed(1)}s ${s}\n`);

for (const n of [1, 2]) {
  it(`connect timing ${n}`, async () => {
    t0 = Date.now();
    const home = folder("home");
    const port = await freePort();
    const engine = await serve(home, port);
    log("engine");
    const app = await startApp({ home, port, profile: folder("profile"), env: { HOME: folder("person") } });
    const ask = await app.ownPage("ask");
    await ask.getByLabel("Pairing link").fill(engine.link);
    await ask.getByLabel("Pairing link").press("Enter");
    await app.city(engine.origin);
    log("city");
    const times = join(folder("times"), "log.txt");
    writeFileSync(times, "");
    const module = join(folder("preload"), "first.mjs");
    writeFileSync(
      module,
      `if (process.argv.includes("--piped")) {
  const { default: cp } = await import("node:child_process");
  const { syncBuiltinESMExports } = await import("node:module");
  const { appendFileSync } = await import("node:fs");
  const born = Date.now();
  const say = (t) => appendFileSync(${JSON.stringify(times)}, process.argv.slice(3, 5).join(" ") + " +" + (Date.now() - born) + " " + t + "\\n");
  for (const name of ["spawnSync", "execFileSync"]) {
    const real = cp[name];
    cp[name] = (file, args, options) => {
      const t = Date.now();
      try { return real(file, args, options); }
      finally { say((Date.now() - t) + "ms " + String(file).split("\\\\").pop() + " " + String(args?.at(-1)).replace(/\\s+/g, " ").slice(0, 50)); }
    };
  }
  syncBuiltinESMExports();
  process.on("exit", () => say("exit"));
}
`,
    );
    await app.app.evaluate((_e, o) => {
      process.env.NODE_OPTIONS = o;
    }, `--import=${pathToFileURL(module).href}`);
    const repo = join(folder("repos"), "my-app");
    mkdirSync(join(repo, ".claude"), { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: repo });
    await app.app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu()?.getMenuItemById("connect")?.click();
    });
    const page = await until("window", () => app.app.windows().find((p) => p.url().endsWith("/connect.html")));
    await app.app.evaluate(({ dialog }, chosen) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
    }, repo);
    log("pick");
    await page.getByRole("button", { name: "Choose a folder..." }).click();
    await expect.poll(() => page.getByRole("status").textContent(), { timeout: 90_000 }).toMatch(/^Nothing is written yet/);
    log("preview");
    await page.getByRole("button", { name: "Yes, connect" }).click();
    await expect.poll(() => page.getByRole("status").textContent(), { timeout: 90_000 }).toMatch(/^Claude Code sessions/);
    log("written");
    log(`\n${readFileSync(times, "utf8")}`);
    await app.close();
  }, 240_000);
}
