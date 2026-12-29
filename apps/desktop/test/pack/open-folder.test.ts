// How the proof opens a folder to show a refusal: to an account that no computer has, and only
// while the step runs, also when it is stopped halfway.
import { execFileSync, spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { privateHomeProblem, programCheck } from "../../../engine/src/config/private-files.ts";
import { accountsThatMayOpen, NOBODY, openedToNobody } from "../../scripts/proof/open-folder.ts";

const windows = process.platform === "win32";
const source = new URL("../../scripts/proof/open-folder.ts", import.meta.url).href;
const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "tv-open-folder-")));
// Windows lets go of an ended program's file a moment late.
afterAll(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }));

const system32 = (file: string) => join(process.env.SystemRoot ?? "C:\\Windows", "System32", file);

function fake() {
  const calls: string[][] = [];
  const stops = Object.assign(new EventEmitter(), { exit: vi.fn() });
  return { calls, stops, options: { run: (args: string[]) => void calls.push(args), stops } };
}
const GRANT = ["F", "/grant", `*${NOBODY}:(OI)(CI)M`];
// Not `/remove`: icacls ends with 1332 there, for an account that has no name (seen on Windows).
const BACK = ["F", "/reset"];

describe("a folder opened for the proof", () => {
  it("is open only while the step runs, and to an account of no computer", async () => {
    const { calls, stops, options } = fake();
    await openedToNobody("F", async () => expect(calls).toEqual([GRANT]), options);
    expect(calls).toEqual([GRANT, BACK]);
    // A computer's or a domain's accounts begin with three numbers of its own.
    expect(NOBODY).toMatch(/^S-1-5-21(-\d+){3}-\d+$/);
    expect(stops.eventNames()).toEqual([]);
  });

  it("is closed where the step fails", async () => {
    const { calls, options } = fake();
    const failing = openedToNobody("F", () => Promise.reject(new Error("NOT TRUE")), options);
    await expect(failing).rejects.toThrow("NOT TRUE");
    expect(calls).toEqual([GRANT, BACK]);
  });

  it.each(["SIGINT", "SIGBREAK", "SIGHUP", "SIGTERM"])(
    "is closed at once where the proof is stopped by %s",
    async (signal) => {
      const { calls, stops, options } = fake();
      let finish = () => {};
      const running = openedToNobody(
        "F",
        () => new Promise<void>((done) => (finish = done)),
        options,
      );
      stops.emit(signal);
      expect(calls).toEqual([GRANT, BACK]);
      expect(stops.exit).toHaveBeenCalledWith(130);
      finish();
      await running;
    },
  );

  // Windows cannot be told to send a signal: its Ctrl-C is below.
  it.runIf(!windows)("is closed when a real signal ends the process", async () => {
    const log = join(scratch, "calls");
    const script = `
      import { appendFileSync } from "node:fs";
      const { openedToNobody } = await import(${JSON.stringify(source)});
      const step = () => new Promise(() => {
        setInterval(() => {}, 1000);
        process.stdout.write("open");
      });
      await openedToNobody("F", step, {
        run: (args) => appendFileSync(${JSON.stringify(log)}, args[1] + "\\n"),
      });`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    await once(child.stdout, "data");
    child.kill("SIGINT");
    expect((await once(child, "exit"))[0]).toBe(130);
    expect(readFileSync(log, "utf8")).toBe("/grant\n/reset\n");
  });
});

describe.runIf(windows)("on Windows", () => {
  const folderWith = (name: string) => {
    const folder = mkdtempSync(join(scratch, name));
    writeFileSync(join(folder, "program.exe"), "");
    return folder;
  };

  it("the installer refuses a program in the folder, and no account can use the grant", async () => {
    const folder = folderWith("nobody-");
    await openedToNobody(folder, async () => {
      expect(programCheck(join(folder, "program.exe"))).toMatchObject({
        problem: expect.stringContaining(NOBODY),
      });
      expect(accountsThatMayOpen(folder)).toEqual([]);
    });
    expect(privateHomeProblem(folder, { fresh: true })).toBeUndefined();
  });

  it("an account that the computer has is seen, also one that may only read", () => {
    const folder = folderWith("somebody-");
    // Every account that has signed in, to read: nothing that such a test opens can be replaced.
    const grant = [folder, "/grant", "*S-1-5-11:(OI)(CI)R"];
    spawn(system32("icacls.exe"), grant).unref();
    return vi.waitFor(() => expect(accountsThatMayOpen(folder)).toEqual(["S-1-5-11"]), {
      timeout: 60_000,
      interval: 1000,
    });
  });

  it("Ctrl-C while the folder is open closes it", { timeout: 180_000 }, async () => {
    const folder = folderWith("stopped-");
    const ready = join(scratch, "ready");
    // The child has no window that anybody sees: what becomes of it is written down.
    const log = join(scratch, "stopped.log");
    const script = join(scratch, "stopped.mjs");
    writeFileSync(
      script,
      `import { appendFileSync, writeFileSync } from "node:fs";
       process.on("uncaughtException", (error) => {
         appendFileSync(${JSON.stringify(log)}, String(error.stack));
         process.exit(1);
       });
       appendFileSync(${JSON.stringify(log)}, "started\\n");
       const { openedToNobody } = await import(${JSON.stringify(source)});
       await openedToNobody(${JSON.stringify(folder)}, () => new Promise(() => {
         setInterval(() => {}, 1000);
         writeFileSync(${JSON.stringify(ready)}, String(process.pid));
       }));`,
    );
    const powershell = (code: string, env: Record<string, string>) =>
      execFileSync(
        system32("WindowsPowerShell\\v1.0\\powershell.exe"),
        ["-NoProfile", "-NonInteractive", "-Command", "Invoke-Expression $env:TV_CODE"],
        { env: { ...process.env, ...env, TV_CODE: code }, encoding: "utf8" },
      );
    // In a console of its own: Ctrl-C goes to everything that is attached to one.
    powershell(
      "Start-Process -WindowStyle Hidden -FilePath $env:TV_NODE -ArgumentList ('\"' + $env:TV_SCRIPT + '\"')",
      { TV_NODE: process.execPath, TV_SCRIPT: script },
    );
    const written = () => {
      const pid = existsSync(ready) ? readFileSync(ready, "utf8") : "";
      if (pid !== "") return pid;
      const said = existsSync(log) ? readFileSync(log, "utf8") : "nothing";
      throw new Error(`The child has not opened the folder. It wrote: ${said}`);
    };
    const pid = Number(await vi.waitFor(written, { timeout: 60_000, interval: 200 }));
    try {
      expect(privateHomeProblem(folder, { fresh: true })).toContain(NOBODY);
      powershell(
        `Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class Keys {
  [DllImport("kernel32.dll")] public static extern bool FreeConsole();
  [DllImport("kernel32.dll")] public static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
  [DllImport("kernel32.dll")] public static extern bool GenerateConsoleCtrlEvent(uint type, uint group);
}
'@
[void][Keys]::FreeConsole()
if (-not [Keys]::AttachConsole($env:TV_PID)) { throw 'no console' }
[void][Keys]::SetConsoleCtrlHandler([IntPtr]::Zero, $true)
if (-not [Keys]::GenerateConsoleCtrlEvent(0, 0)) { throw 'not sent' }
Start-Sleep -Seconds 2`,
        { TV_PID: String(pid) },
      );
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), {
        timeout: 60_000,
        interval: 200,
      });
      expect(privateHomeProblem(folder, { fresh: true })).toBeUndefined();
    } finally {
      try {
        process.kill(pid);
      } catch {
        // Ended, as it should.
      }
    }
  });
});
