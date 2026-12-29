import { mkdirSync, rmdirSync, symlinkSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, it } from "vitest";
import { runPowerShell } from "../../engine/src/config/private-files.ts";
import { answering, cleanUp, folder, freePort, record, startApp, until } from "./harness.ts";

afterAll(cleanUp);
let t0 = Date.now();
const log = (...a: unknown[]) => process.stdout.write(`DIAG ${((Date.now() - t0) / 1000).toFixed(1)}s ${a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")}\n`);
const LAUNCHER = fileURLToPath(new URL("../scripts/desktop.ts", import.meta.url));

it("junction home", async () => {
  t0 = Date.now();
  const home = folder("home");
  const port = await freePort();
  rmdirSync(home);
  mkdirSync(`${home}-real`, { recursive: true });
  symlinkSync(`${home}-real`, home, "junction");
  log("linked");
  const profile = folder("profile");
  const app = await startApp({ home, port, profile });
  log("started");
  await new Promise((d) => setTimeout(d, 8000));
  log("windows", app.app.windows().map((p) => p.url()));
  log("output", app.output().slice(-3000));
  log("closing");
  const race = await Promise.race([app.close().then(() => "closed"), new Promise((d) => setTimeout(d, 30_000, "stuck"))]);
  log(String(race), app.output().slice(-1500));
}, 120_000);

function preload(sigint: boolean): string {
  const file = join(folder("pre"), "pre.cjs");
  writeFileSync(file, `if (process.versions.electron && process.type === "browser") {
  const fs = require("node:fs");
  const say = (t) => fs.appendFileSync(process.env.TV_LOG, t + "\\n");
  ${sigint ? 'process.on("SIGINT", () => { say("main got SIGINT"); require("electron").app.quit(); });' : ""}
  process.on("exit", (c) => say("exit " + c));
  setImmediate(() => {
    try {
      const { app } = require("electron");
      app.setPath("userData", process.env.TV_USERDATA);
      say("set " + app.getPath("userData") + " ready=" + app.isReady());
      app.on("before-quit", () => say("before-quit"));
      app.on("will-quit", () => say("will-quit"));
    } catch (e) { say(String(e)); }
  });
}
`);
  return file;
}

for (const sigint of [false, true]) {
  it(`ctrl-c ${sigint}`, async () => {
    t0 = Date.now();
    const home = folder("home");
    const port = await freePort();
    const userData = folder("userdata");
    const logFile = join(folder("log"), "log.txt");
    writeFileSync(logFile, "");
    const origin = `http://127.0.0.1:${port}`;
    const started = runPowerShell(
      "$p = Start-Process -FilePath $env:TV_NODE -ArgumentList $env:TV_ARGS -WindowStyle Hidden -PassThru; [Console]::Out.Write($p.Id)",
      { NODE_OPTIONS: `--require="${preload(sigint).replaceAll("\\", "/")}"`, TV_USERDATA: userData, TV_LOG: logFile, TV_NODE: process.execPath, TV_ARGS: `"${LAUNCHER}" --home "${home}" --port ${port}` },
    );
    const pid = Number(started);
    await until("the engine", () => record(home), 60_000).catch((e) => log(String(e)));
    await new Promise((d) => setTimeout(d, 8000));
    log("before", "record", record(home) ? "there" : "none", "answers", await answering(origin), "profile used", existsSync(join(userData, "taskville-desktop.json")), readFileSync(logFile, "utf8"));
    const sent = runPowerShell(
      "$k = Add-Type -Namespace Tv -Name K -PassThru -MemberDefinition $env:TV_MEMBER; $k::FreeConsole() | Out-Null; if (-not $k::AttachConsole(" + pid + ")) { exit 1 }; $k::SetConsoleCtrlHandler([IntPtr]::Zero, $true) | Out-Null; $ok = $k::GenerateConsoleCtrlEvent(0, 0); Start-Sleep 1; $k::FreeConsole() | Out-Null; [Console]::Out.Write($ok)",
      { TV_MEMBER: '[DllImport("kernel32.dll")] public static extern bool FreeConsole(); [DllImport("kernel32.dll")] public static extern bool AttachConsole(uint p); [DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(System.IntPtr h, bool add); [DllImport("kernel32.dll")] public static extern bool GenerateConsoleCtrlEvent(uint e, uint g);' },
    );
    log("ctrl-c sent", String(sent));
    await new Promise((d) => setTimeout(d, 10_000));
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    log("after", "launcher", alive(), "record", record(home) ? "there" : "none", "answers", await answering(origin), readFileSync(logFile, "utf8"));
    runPowerShell(`taskkill /T /F /PID ${pid}; exit 0`, {});
  }, 180_000);
}
