import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright";
import { afterAll, it } from "vitest";
import { cleanUp, folder, freePort, record } from "./harness.ts";

afterAll(cleanUp);
const t0 = Date.now();
const log = (...a: unknown[]) => process.stdout.write(`DIAG ${((Date.now() - t0) / 1000).toFixed(1)}s ${a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")}\n`);
const APP = fileURLToPath(new URL("../", import.meta.url));
const ELECTRON = process.env.TASKVILLE_ELECTRON as string;
const args = async (more: string[]) => [APP, "--home", folder("home"), "--port", String(await freePort()), `--user-data-dir=${folder("profile")}`, ...more];

for (const [name, more, env] of [
  ["bare", [], {}],
  ["switch", ["--enable-logging"], {}],
  ["env", [], { ELECTRON_ENABLE_LOGGING: "1" }],
] as const) {
  it(`plain ${name}`, async () => {
    const child = spawn(ELECTRON, ["--remote-debugging-port=0", ...(await args([...more]))], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
    let out = "";
    child.stdout.on("data", (c) => { out += c; });
    child.stderr.on("data", (c) => { out += c; });
    await new Promise((d) => setTimeout(d, 8_000));
    log(name, "DevTools line:", String(out.includes("DevTools listening")), out.split("\n").slice(0, 6).join(" | ").slice(0, 900));
    child.kill("SIGKILL");
  }, 60_000);

  it(`playwright ${name}`, async () => {
    const home = folder("home");
    const port = await freePort();
    try {
      const app = await _electron.launch({ executablePath: ELECTRON, args: [APP, "--home", home, "--port", String(port), `--user-data-dir=${folder("profile")}`, ...more], env: { ...(process.env as Record<string, string>), ...env }, timeout: 20_000 });
      log(name, "launched");
      await new Promise((d) => setTimeout(d, 8_000));
      log(name, "windows", app.windows().map((p) => p.url()), "userData", await app.evaluate(({ app: a }) => a.getPath("userData")));
      const pid = record(home)?.pid;
      await app.close();
      log(name, "closed; record", record(home) ? "left" : "gone", "pid", String(pid));
    } catch (error) {
      log(name, String(error).slice(0, 300));
    }
  }, 100_000);
}
