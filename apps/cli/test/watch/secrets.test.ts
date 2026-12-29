// M12.03 (#685): the publisher's two secrets in the Taskville home. The rig's key is what the
// relay knows the rig by. The ID secret never leaves: it keeps the engine's IDs, which are made
// from real names, from being read or tried out.

import { lstatSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { letOthersRead, mode as modeOf } from "../../../engine/test/access.ts";
import { type RelayAddress, relayAddress } from "../../src/watch/address.ts";
import { idSecret, readRigKey, rigLine, storeRigKey } from "../../src/watch/secrets.ts";
import { tempDir } from "../helpers.ts";
import { machinePass, putKey, rigKey } from "./helpers.ts";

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

const at = (url: string) => relayAddress(url) as RelayAddress;
const NEAR = at("http://127.0.0.1:4790");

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
    storeRigKey(home.path, first, NEAR);
    expect(mode("watch-key")).toBe(0o600);
    expect(refusal(() => storeRigKey(home.path, second, NEAR))).not.toContain(second.slice(4));
    expect(readRigKey(home.path, NEAR)).toBe(first);
    expect(readdirSync(home.path)).toEqual(["watch-key"]);
  });

  it("is not written through a link, nor over one", () => {
    writeFileSync(file("elsewhere"), "untouched", { mode: 0o600 });
    symlinkSync(file("elsewhere"), file("watch-key"));
    expect(refusal(() => storeRigKey(home.path, rigKey(), NEAR))).toContain("watch-key");
    expect(readFileSync(file("elsewhere"), "utf8")).toBe("untouched");
    expect(lstatSync(file("watch-key")).isSymbolicLink()).toBe(true);
  });

  it.each([
    ["is not a rig key", "sk-synthetic-another-kind-of-secret-000000000000"],
    ["is cut short", "tvw_abc"],
    ["holds a line break", `tvw_${"a".repeat(21)}\r\nX-Other: ${"b".repeat(11)}`],
    ["holds a space", `tvw_${"a".repeat(21)} ${"b".repeat(21)}`],
  ])("is not kept or read when it %s, and is not repeated", (_name, key) => {
    expect(refusal(() => storeRigKey(home.path, key, NEAR))).not.toContain(key);
    writeFileSync(file("watch-key"), `${key}\n`, { mode: 0o600 });
    const said = refusal(() => readRigKey(home.path, NEAR));
    expect(said).toContain("watch-key");
    expect(said).not.toContain(key.slice(4));
  });

  it("is refused when others can read it, and a missing one is not made", () => {
    expect(refusal(() => readRigKey(home.path, NEAR))).toMatch(/no rig key/i);
    expect(readdirSync(home.path)).toEqual([]);
    const key = rigKey();
    // Windows looks at the home once in a process, so there nothing has looked at this one yet:
    // the key is written past `storeRigKey`, which would.
    const windows = process.platform === "win32";
    if (windows) writeFileSync(file("watch-key"), `${key}\n`);
    else storeRigKey(home.path, key, NEAR);
    letOthersRead(file("watch-key"));
    const said = refusal(() => readRigKey(home.path, NEAR));
    expect(said).toMatch(windows ? /does not start/ : /mode 644/);
    expect(said).not.toContain(key.slice(4));
  });

  it("is never made by reading, also where it vanishes just before", () => {
    seen.everything = true;
    try {
      expect(refusal(() => readRigKey(home.path, NEAR))).toMatch(/no rig key/i);
    } finally {
      seen.everything = false;
    }
    expect(readdirSync(home.path)).toEqual([]);
  });

  it("is refused through a link", () => {
    writeFileSync(file("real"), `${rigKey()}\n`, { mode: 0o600 });
    symlinkSync(file("real"), file("watch-key"));
    // On Windows the check of the home says it first for some links, in its own words.
    expect(refusal(() => readRigKey(home.path, NEAR))).toMatch(
      process.platform === "win32" ? /symlink|is a link/ : /symlink/,
    );
  });
});

// M12.08 (#733): the line for a hosted relay holds the key and a pass for machines.
describe("a line with a pass for machines", () => {
  it("is kept and read whole, in the same private file, and taken apart", () => {
    const [key, pass] = [rigKey(), machinePass()];
    const line = `${key},${pass.id},${pass.secret}`;
    storeRigKey(home.path, line, NEAR);
    expect(mode("watch-key")).toBe(0o600);
    expect(readRigKey(home.path, NEAR)).toBe(line);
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
    const said = refusal(() => storeRigKey(home.path, line, NEAR));
    writeFileSync(file("watch-key"), `${line}\n`, { mode: 0o600 });
    const read = refusal(() => readRigKey(home.path, NEAR));
    for (const text of [said, read]) {
      expect(text).not.toContain(key.slice(4));
      expect(text).not.toContain("0a0a0a");
      expect(text).not.toContain("1b1b1b");
    }
  });
});

// M12.08 (#733): the key and the pass belong to the relay they were given for.
describe("the relay a key was given for", () => {
  it("is kept on the second line, in the one spelling it has", () => {
    const key = rigKey();
    storeRigKey(home.path, key, at("HTTPS://Relay.Example:443"));
    expect(readFileSync(file("watch-key"), "utf8")).toBe(`${key}\nhttps://relay.example\n`);
    expect(mode("watch-key")).toBe(0o600);
    expect(readRigKey(home.path, at("https://relay.example:443"))).toBe(key);
  });

  // The list may have been given while the key was asked for (M13.15). A Mac's rule, on paths that a
  // Mac can have.
  it.skipIf(process.platform === "win32").each([
    ["lets another account read", " 0: user:nobody allow list,search,file_inherit\n", "into it"],
    ["cannot be read", undefined, "cannot be read"],
  ])("is not stored in a home whose access list %s, on a Mac", (_, entries, said) => {
    const acl = (path: string) =>
      entries && `drwx------+ 2 me staff 64 Dec 29 10:00 ${path}\n${entries}`;
    const why = refusal(() => storeRigKey(home.path, rigKey(), NEAR, { acl }));
    expect(why).toContain(said);
    expect(why).toContain(`chmod -N ${home.path}`);
    expect(readdirSync(home.path)).toEqual([]);
  });

  it("is replaced, with its key, only where that is asked for", () => {
    const [first, second] = [rigKey(), rigKey()];
    storeRigKey(home.path, first, at("http://[::1]:4790"));
    const other = at("https://relay.example:8443");
    expect(refusal(() => storeRigKey(home.path, second, other))).not.toContain(second.slice(4));
    storeRigKey(home.path, second, other, { replace: true });
    expect(readRigKey(home.path, other)).toBe(second);
    expect(mode("watch-key")).toBe(0o600);
    expect(readdirSync(home.path)).toEqual(["watch-key"]);
  });

  it.each([
    ["https://relay.example", "https://relay.example:443"],
    ["https://relay.example", "HTTPS://Relay.Example"],
    ["http://127.0.0.1:4790", "http://127.0.0.1:4790"],
    // A file from before the address was kept: for this computer only.
    [undefined, "http://127.0.0.1:4791"],
    [undefined, "http://[::1]:4790"],
  ])("given for %s, the key goes to %s", (given, to) => {
    const key = rigKey();
    putKey(home.path, key, given);
    expect(readRigKey(home.path, at(to))).toBe(key);
  });

  it.each([
    ["https://relay.example", "https://relay.example:8443"],
    ["https://relay.example", "https://other.example"],
    ["https://relay.example", "http://127.0.0.1:443"],
    ["http://127.0.0.1:4790", "http://127.0.0.1:4791"],
    ["http://127.0.0.1:4790", "http://[::1]:4790"],
    ["http://127.0.0.1:4790", "https://relay.example"],
    [undefined, "https://relay.example"],
  ])("given for %s, the key and the pass do not go to %s", (given, to) => {
    const [key, pass] = [rigKey(), machinePass()];
    putKey(home.path, `${key},${pass.id},${pass.secret}`, given);
    const said = refusal(() => readRigKey(home.path, at(to)));
    expect(said).toContain(`so it is not sent to ${to}.`);
    expect(said).toContain(given ?? "kept without an address");
    expect(said).toContain(`taskville watch on --relay ${to}`);
    expect(said).not.toContain(key.slice(4));
    expect(said).not.toContain(pass.secret);
  });

  it.each([
    ["is no relay's", "http://relay.example:80"],
    ["is not in the one spelling", "https://relay.example:443"],
    ["is followed by more", "https://relay.example\nmore"],
    ["is empty", ""],
    ["is blank", "   "],
  ])("is not taken for absent where the second line %s", (_name, rest) => {
    const key = rigKey();
    writeFileSync(file("watch-key"), `${key}\n${rest}\n`, { mode: 0o600 });
    // Also not for this computer, where a file without an address would count.
    const said = refusal(() => readRigKey(home.path, NEAR));
    expect(said).toMatch(/does not say which relay/);
    expect(said).not.toContain(key.slice(4));
  });

  it("is not even opened through a link on Windows, which has no flag against that", () => {
    writeFileSync(file("real"), `${rigKey()}\n`, { mode: 0o600 });
    symlinkSync(file("real"), file("watch-key"));
    seen.opened.length = 0;
    expect(refusal(() => readRigKey(home.path, NEAR, "win32"))).toMatch(/symlink/);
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
    storeRigKey(home.path, rigKey(), NEAR);
    const secret = idSecret(home.path);
    rmSync(file("watch-key"));
    storeRigKey(home.path, rigKey(), NEAR);
    expect(idSecret(home.path)).toEqual(secret);
    expect(readRigKey(home.path, NEAR)).not.toContain(secret.toString("base64url"));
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
