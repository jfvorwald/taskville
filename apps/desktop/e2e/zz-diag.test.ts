import { fileURLToPath } from "node:url";
import { _electron } from "playwright";
import { resolve } from "node:path";
import { afterAll, it } from "vitest";
import { runPowerShell } from "../../engine/src/config/private-files.ts";
import { answering, cleanUp, folder, freePort, processList, record, until } from "./harness.ts";

afterAll(cleanUp);
const t0 = Date.now();
const log = (...a: unknown[]) => process.stdout.write(`DIAG ${((Date.now() - t0) / 1000).toFixed(1)}s ${a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")}\n`);
const APP = resolve(fileURLToPath(new URL("../", import.meta.url)));
const LAUNCHER = fileURLToPath(new URL("../scripts/desktop.ts", import.meta.url));
const ELECTRON = process.env.TASKVILLE_ELECTRON as string;

it("appdata", async () => {
  const appdata = folder("appdata");
  const app = await _electron.launch({ executablePath: ELECTRON, args: [APP, "--home", folder("home"), "--port", String(await freePort())], env: { ...(process.env as Record<string, string>), APPDATA: appdata } });
  log("userData", await app.evaluate(({ app: a }) => a.getPath("userData")), "wanted below", appdata);
  await app.close();
}, 90_000);

it("ctrl-c", async () => {
  const home = folder("home");
  const port = await freePort();
  const appdata = folder("appdata");
  const origin = `http://127.0.0.1:${port}`;
  const started = runPowerShell(
    "$p = Start-Process -FilePath $env:TV_NODE -ArgumentList $env:TV_ARGS -WindowStyle Hidden -PassThru; [Console]::Out.Write($p.Id)",
    { APPDATA: appdata, TV_NODE: process.execPath, TV_ARGS: `"${LAUNCHER}" --home "${home}" --port ${port}` },
  );
  log("launcher", String(started));
  const pid = Number(started);
  await until("the engine", () => record(home), 60_000).catch((e) => log(String(e)));
  await new Promise((d) => setTimeout(d, 6000));
  log("before", "record", record(home) ? "there" : "none", "answers", await answering(origin));
  log(processList().split("\n").filter((l) => l.includes(home)).join(" || ").slice(0, 1500));
  const sent = runPowerShell(
    "$k = Add-Type -Namespace Tv -Name K -PassThru -MemberDefinition $env:TV_MEMBER; $k::FreeConsole() | Out-Null; if (-not $k::AttachConsole(" + pid + ")) { exit 1 }; $k::SetConsoleCtrlHandler([IntPtr]::Zero, $true) | Out-Null; $ok = $k::GenerateConsoleCtrlEvent(0, 0); Start-Sleep 1; $k::FreeConsole() | Out-Null; [Console]::Out.Write($ok)",
    { TV_MEMBER: '[DllImport("kernel32.dll")] public static extern bool FreeConsole(); [DllImport("kernel32.dll")] public static extern bool AttachConsole(uint p); [DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(System.IntPtr h, bool add); [DllImport("kernel32.dll")] public static extern bool GenerateConsoleCtrlEvent(uint e, uint g);' },
  );
  log("ctrl-c sent", String(sent));
  await new Promise((d) => setTimeout(d, 10_000));
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  log("after", "launcher", alive(), "record", record(home) ? "there" : "none", "answers", await answering(origin));
  log(processList().split("\n").filter((l) => l.includes(home)).join(" || ").slice(0, 1500));
  runPowerShell(`taskkill /T /F /PID ${pid}; exit 0`, {});
}, 180_000);
