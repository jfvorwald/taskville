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

it("plain", async () => {
  const home = folder("home");
  const port = await freePort();
  const child = spawn(ELECTRON, [APP, "--home", home, "--port", String(port), `--user-data-dir=${folder("profile")}`, "--enable-logging=stderr"], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (c) => { out += c; });
  child.stderr.on("data", (c) => { out += c; });
  await new Promise((d) => setTimeout(d, 25_000));
  log("exit", child.exitCode ?? "running", "record", record(home) ? "there" : "none");
  log(out.slice(-6000));
  child.kill("SIGKILL");
}, 100_000);

it("playwright", async () => {
  const home = folder("home");
  const port = await freePort();
  log("launch");
  try {
    const app = await _electron.launch({ executablePath: ELECTRON, args: [APP, "--home", home, "--port", String(port), `--user-data-dir=${folder("profile")}`], timeout: 30_000 });
    log("launched");
    await app.evaluate(() => 1);
    log("evaluated");
    await app.close();
    log("closed", record(home) ? "record left" : "no record");
  } catch (error) {
    log(String(error).slice(0, 6000));
  }
}, 100_000);
