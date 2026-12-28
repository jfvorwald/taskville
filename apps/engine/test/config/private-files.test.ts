import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadOrCreateToken } from "../../src/auth/token-file.ts";
import { loadConfig } from "../../src/config/config.ts";
import { ensureHome } from "../../src/config/home.ts";

// M13.02: until the owner decides how private files are checked on Windows (decision #710, D2),
// the engine refuses there with one clear sentence. The platform is passed in.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "tv-private-"));
  dirs.push(dir);
  return dir;
};

const SENTENCE = /does not run on Windows itself yet.*Run it inside WSL2\./;

describe("private files on Windows", () => {
  it("makes no home and no token", () => {
    const home = join(temp(), "home");
    expect(() => ensureHome(home, "win32")).toThrow(SENTENCE);
    expect(existsSync(home)).toBe(false);
  });

  it("makes and reads no token file", () => {
    const dir = temp();
    const path = join(dir, "token");
    expect(() => loadOrCreateToken(path, "win32")).toThrow(SENTENCE);
    expect(existsSync(path)).toBe(false);
    loadOrCreateToken(path, "linux");
    expect(() => loadOrCreateToken(path, "win32")).toThrow(SENTENCE);
  });

  it("reads no config file, and needs none for the defaults", () => {
    const home = temp();
    expect(loadConfig({ home, platform: "win32" }).config.port).toBe(4807);
    writeFileSync(join(home, "config.json"), "{}", { mode: 0o600 });
    expect(() => loadConfig({ home, platform: "win32" })).toThrow(SENTENCE);
  });
});
