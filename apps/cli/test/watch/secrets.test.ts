// M12.03 (#685): the publisher's two secrets in the Taskville home. The rig's key is what the
// relay knows the rig by. The ID secret never leaves: it keeps the engine's IDs, which are made
// from real names, from being read or tried out.

import {
  chmodSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { idSecret, readRigKey, rigLine, storeRigKey } from "../../src/watch/secrets.ts";
import { tempDir } from "../helpers.ts";
import { machinePass, rigKey } from "./helpers.ts";

// Stands for a file that is there when it is looked for and gone when it is read.
const seen = vi.hoisted(() => ({ everything: false }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, existsSync: (path: string) => seen.everything || fs.existsSync(path) };
});

let home: ReturnType<typeof tempDir>;
beforeEach(() => {
  home = tempDir("taskville-watch-secrets-");
});
afterEach(() => home.remove());

const file = (name: string) => join(home.path, name);
const mode = (name: string) => statSync(file(name)).mode & 0o777;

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
    storeRigKey(home.path, key);
    chmodSync(file("watch-key"), 0o644);
    const said = refusal(() => readRigKey(home.path));
    expect(said).toMatch(/mode 644/);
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
    expect(refusal(() => readRigKey(home.path))).toMatch(/symlink/);
  });
});

// M12.08 (#733): the line for a hosted relay holds the key and a pass for machines.
describe("a line with a pass for machines", () => {
  it("is kept and read whole, in the same private file, and taken apart", () => {
    const [key, pass] = [rigKey(), machinePass()];
    const line = `${key},${pass.id},${pass.secret}`;
    storeRigKey(home.path, line);
    expect(mode("watch-key")).toBe(0o600);
    expect(readRigKey(home.path)).toBe(line);
    expect(rigLine(line)).toEqual({ key, pass });
    expect(rigLine(key)).toEqual({ key });
  });

  const id = `${"0a".repeat(16)}.access`;
  const secret = "1b".repeat(32);
  it.each([
    ["no secret", `,${id}`],
    ["an empty secret", `,${id},`],
    ["a comma too many", `,${id},${secret},`],
    ["a part too many", `,${id},${secret},${secret}`],
    ["an ID that is short", `,${id.slice(1)},${secret}`],
    ["an ID without .access", `,${"0a".repeat(16)},${secret}`],
    ["an ID that is no hex", `,${"0g".repeat(16)}.access,${secret}`],
    ["a secret that is short", `,${id},${secret.slice(1)}`],
    ["a secret that is long", `,${id},${secret}a`],
    ["the two the wrong way round", `,${secret},${id}`],
    ["a space", `, ${id},${secret}`],
    ["a line break", `,${id},${secret}\r\nX-Other: 1`],
  ])("is refused with %s, and no part of it is repeated", (_name, rest) => {
    const key = rigKey();
    const line = `${key}${rest}`;
    expect(rigLine(line)).toBeUndefined();
    const said = refusal(() => storeRigKey(home.path, line));
    writeFileSync(file("watch-key"), `${line}\n`, { mode: 0o600 });
    const read = refusal(() => readRigKey(home.path));
    for (const text of [said, read]) {
      expect(text).not.toContain(key.slice(4));
      expect(text).not.toContain("0a0a0a");
      expect(text).not.toContain("1b1b1b");
    }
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
    writeFileSync(file("watch-id-secret"), content);
    chmodSync(file("watch-id-secret"), bits);
    expect(refusal(() => idSecret(home.path))).not.toContain(content.trim());
  });
});
