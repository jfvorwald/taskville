import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, it } from "vitest";
import { runPowerShell } from "../../engine/src/config/private-files.ts";
import { answering, cleanUp, folder, freePort, record, until } from "./harness.ts";

afterAll(cleanUp);
const t0 = Date.now();
const log = (...a: unknown[]) => process.stdout.write(`DIAG ${((Date.now() - t0) / 1000).toFixed(1)}s ${a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")}\n`);
const LAUNCHER = fileURLToPath(new URL("../scripts/desktop.ts", import.meta.url));

function preload(sigint: boolean): string {
  const file = join(folder("pre"), "pre.cjs");
  writeFileSync(file, `if (process.versions.electron && process.type === "browser") {
  const fs = require("node:fs");
  const say = (t) => fs.appendFileSync(process.env.TV_LOG, t + "\\n");
  try {
    const { app } = require("electron");
    app.setPath("userData", process.env.TV_USERDATA);
    say("set " + app.getPath("userData"));
    ${sigint ? 'process.on("SIGINT", () => { say("main got SIGINT"); app.quit(); });' : ""}
    app.on("before-quit", () => say("before-quit"));
    app.on("will-quit", () => say("will-quit"));
    process.on("exit", (c) => say("exit " + c));
  } catch (e) { say(String(e)); }
}
`);
  return file;
}

for (const sigint of [false, true]) {
  it(`ctrl-c ${sigint}`, async () => {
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
    const fs = await import("node:fs");
    log("before", "record", record(home) ? "there" : "none", "answers", await answering(origin), fs.readFileSync(logFile, "utf8"));
    const sent = runPowerShell(
      "$k = Add-Type -Namespace Tv -Name K -PassThru -MemberDefinition $env:TV_MEMBER; $k::FreeConsole() | Out-Null; if (-not $k::AttachConsole(" + pid + ")) { exit 1 }; $k::SetConsoleCtrlHandler([IntPtr]::Zero, $true) | Out-Null; $ok = $k::GenerateConsoleCtrlEvent(0, 0); Start-Sleep 1; $k::FreeConsole() | Out-Null; [Console]::Out.Write($ok)",
      { TV_MEMBER: '[DllImport("kernel32.dll")] public static extern bool FreeConsole(); [DllImport("kernel32.dll")] public static extern bool AttachConsole(uint p); [DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(System.IntPtr h, bool add); [DllImport("kernel32.dll")] public static extern bool GenerateConsoleCtrlEvent(uint e, uint g);' },
    );
    log("ctrl-c sent", String(sent));
    await new Promise((d) => setTimeout(d, 10_000));
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    log("after", "launcher", alive(), "record", record(home) ? "there" : "none", "lock", fs.existsSync(join(home, "engine.lock")), "answers", await answering(origin), fs.readFileSync(logFile, "utf8"));
    runPowerShell(`taskkill /T /F /PID ${pid}; exit 0`, {});
  }, 180_000);
}
