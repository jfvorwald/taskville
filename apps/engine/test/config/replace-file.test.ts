import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { replaceFile } from "../../src/config/replace-file.ts";

const refusal = (code: string) => Object.assign(new Error(code), { code });

/** A rename that fails `failures` times before it succeeds. */
function flaky(failures: number, code = "EPERM") {
  const calls = { count: 0 };
  return {
    calls,
    rename: () => {
      calls.count += 1;
      if (calls.count <= failures) throw refusal(code);
    },
  };
}

describe("replaceFile", () => {
  it("tries again on Windows while the file is held open", () => {
    for (const code of ["EPERM", "EACCES", "EBUSY"]) {
      const { rename, calls } = flaky(3, code);
      replaceFile("a", "b", { platform: "win32", rename });
      expect(calls.count, code).toBe(4);
    }
  });

  it("gives up after a while and says what Windows said", () => {
    const { rename } = flaky(Number.POSITIVE_INFINITY);
    const started = Date.now();
    expect(() => replaceFile("a", "b", { platform: "win32", rename })).toThrow("EPERM");
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("does not repeat another failure, nor anything off Windows", () => {
    const missing = flaky(1, "ENOENT");
    expect(() => replaceFile("a", "b", { platform: "win32", rename: missing.rename })).toThrow();
    const linux = flaky(1);
    expect(() => replaceFile("a", "b", { platform: "linux", rename: linux.rename })).toThrow();
    expect([missing.calls.count, linux.calls.count]).toEqual([1, 1]);
  });
});

describe("replaceFile on the file system", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("replaces a file another process has open", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tv-replace-"));
    dirs.push(dir);
    const target = join(dir, "record");
    writeFileSync(target, "old");
    writeFileSync(`${target}.tmp`, "new");
    const reader = spawn(process.execPath, [
      "-e",
      "const fs = require('node:fs'); const fd = fs.openSync(process.argv[1], 'r'); process.stdout.write('open'); setTimeout(() => fs.closeSync(fd), 200);",
      target,
    ]);
    const gone = once(reader, "exit");
    await once(reader.stdout, "data");
    replaceFile(`${target}.tmp`, target);
    expect(readFileSync(target, "utf8")).toBe("new");
    await gone;
  });
});
