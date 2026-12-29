// M12.03 (#685): the publisher's two secrets in the Taskville home. The rig's key is what the
// relay knows the rig by. The ID secret never leaves: it keeps the engine's IDs, which are made
// from real names, from being read or tried out.

import { lstatSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { letOthersRead, mode as modeOf } from "../../../engine/test/access.ts";
import { idSecret, readRigKey, storeRigKey } from "../../src/watch/secrets.ts";
import { tempDir } from "../helpers.ts";
import { rigKey } from "./helpers.ts";

// Stands for a file that is there when it is looked for and gone when it is read.
const seen = vi.hoisted(() => ({ everything: false, opened: [] as string[] }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    existsSync: (path: string) => seen.everything || fs.existsSync(path),
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      seen.opened.push(String(args[0]));
      return fs.openSync(...args);
    },
  };
});

let home: ReturnType<typeof tempDir>;
beforeEach(() => {
  home = tempDir("taskville-watch-secrets-");
});
afterEach(() => home.remove());

const file = (name: string) => join(home.path, name);
const mode = (name: string) => modeOf(file(name));

/** What a throwing call said, which must not hold the secret. */
function refusal(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return `${(error as Error).message}\n${(error as Error).stack}`;
  }
  throw new Error("nothing was refused");
}

describe("the rig's key", () => {
  it("is kept with mode 0600, and never put in place of an older one", () => {
    const [first, second] = [rigKey(), rigKey()];
    storeRigKey(home.path, first);
    expect(mode("watch-key")).toBe(0o600);
    expect(refusal(() => storeRigKey(home.path, second))).not.toContain(second.slice(4));
    expect(readRigKey(home.path)).toBe(first);
    expect(readdirSync(home.path)).toEqual(["watch-key"]);
  });

  it("is not written through a link, nor over one", () => {
    writeFileSync(file("elsewhere"), "untouched", { mode: 0o600 });
    symlinkSync(file("elsewhere"), file("watch-key"));
    expect(refusal(() => storeRigKey(home.path, rigKey()))).toContain("watch-key");
    expect(readFileSync(file("elsewhere"), "utf8")).toBe("untouched");
    expect(lstatSync(file("watch-key")).isSymbolicLink()).toBe(true);
  });

  it.each([
    ["is not a rig key", "sk-synthetic-another-kind-of-secret-000000000000"],
    ["is cut short", "tvw_abc"],
    ["holds a line break", `tvw_${"a".repeat(21)}\r\nX-Other: ${"b".repeat(11)}`],
    ["holds a space", `tvw_${"a".repeat(21)} ${"b".repeat(21)}`],
  ])("is not kept or read when it %s, and is not repeated", (_name, key) => {
    expect(refusal(() => storeRigKey(home.path, key))).not.toContain(key);
    writeFileSync(file("watch-key"), `${key}\n`, { mode: 0o600 });
    const said = refusal(() => readRigKey(home.path));
    expect(said).toContain("watch-key");
    expect(said).not.toContain(key.slice(4));
  });

  it("is refused when others can read it, and a missing one is not made", () => {
    expect(refusal(() => readRigKey(home.path))).toMatch(/no rig key/i);
    expect(readdirSync(home.path)).toEqual([]);
    const key = rigKey();
    // Windows looks at the home once in a process, so there nothing has looked at this one yet:
    // the key is written past `storeRigKey`, which would.
    const windows = process.platform === "win32";
    if (windows) writeFileSync(file("watch-key"), `${key}\n`);
    else storeRigKey(home.path, key);
    letOthersRead(file("watch-key"));
    const said = refusal(() => readRigKey(home.path));
    expect(said).toMatch(windows ? /does not start/ : /mode 644/);
    expect(said).not.toContain(key.slice(4));
  });

  it("is never made by reading, also where it vanishes just before", () => {
    seen.everything = true;
    try {
      expect(refusal(() => readRigKey(home.path))).toMatch(/no rig key/i);
    } finally {
      seen.everything = false;
    }
    expect(readdirSync(home.path)).toEqual([]);
  });

  it("is refused through a link", () => {
    writeFileSync(file("real"), `${rigKey()}\n`, { mode: 0o600 });
    symlinkSync(file("real"), file("watch-key"));
    // On Windows the check of the home says it first for some links, in its own words.
    expect(refusal(() => readRigKey(home.path))).toMatch(
      process.platform === "win32" ? /symlink|is a link/ : /symlink/,
    );
  });

  it("is not even opened through a link on Windows, which has no flag against that", () => {
    writeFileSync(file("real"), `${rigKey()}\n`, { mode: 0o600 });
    symlinkSync(file("real"), file("watch-key"));
    seen.opened.length = 0;
    expect(refusal(() => readRigKey(home.path, "win32"))).toMatch(/symlink/);
    expect(seen.opened).toEqual([]);
  });
});

describe("the ID secret", () => {
  it("is 32 random bytes made once, readable by its owner only", () => {
    const first = idSecret(home.path);
    expect(first).toHaveLength(32);
    expect(mode("watch-id-secret")).toBe(0o600);
    expect(idSecret(home.path)).toEqual(first);
    const other = tempDir("taskville-watch-secrets-");
    try {
      expect(idSecret(other.path)).not.toEqual(first);
    } finally {
      other.remove();
    }
  });

  it("is not the rig's key and does not come from it", () => {
    storeRigKey(home.path, rigKey());
    const secret = idSecret(home.path);
    rmSync(file("watch-key"));
    storeRigKey(home.path, rigKey());
    expect(idSecret(home.path)).toEqual(secret);
    expect(readRigKey(home.path)).not.toContain(secret.toString("base64url"));
  });

  it.each([
    ["short", "c2hvcnQtc2VjcmV0LXRoYXQtaXMtbG9uZy1lbm91Z2g\n".slice(0, 33), 0o600],
    ["readable by others", "A".repeat(43), 0o640],
  ])("refuses one that is %s, without repeating it", (_name, content, bits) => {
    writeFileSync(file("watch-id-secret"), content, { mode: 0o600 });
    if (bits !== 0o600) letOthersRead(file("watch-id-secret"), bits);
    expect(refusal(() => idSecret(home.path))).not.toContain(content.trim());
  });
});
