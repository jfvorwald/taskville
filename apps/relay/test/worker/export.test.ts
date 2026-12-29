// `relay export`: the rigs of a RELAY_HOME as the hosted relay's `RIGS` secret, digests and names
// and never a key.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/node/cli.ts";
import { rigsFile } from "../../src/node/rigs-file.ts";
import { parseRigs } from "../../src/worker/object.ts";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const newHome = () => mkdtempSync(join(tmpdir(), "tv-relay-export-"));

function owner(home = newHome()) {
  folders.push(home);
  return async (...args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(args, {
      env: { RELAY_HOME: home },
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      stopped: () => Promise.resolve(),
    });
    return { code, out, err };
  };
}

describe("relay export", () => {
  it("prints the secret the hosted relay reads, without a key in it", async () => {
    const relay = owner();
    const [key] = (await relay("add", "Desk")).out;
    await relay("add", "Laptop");
    await relay("cancel", "Laptop");
    const { code, out, err } = await relay("export");
    expect({ code, err }).toEqual({ code: 0, err: [] });
    expect(out).toHaveLength(1);
    expect(out[0]).not.toContain(key);
    const rigs = parseRigs(out[0]);
    expect(rigs?.map((rig) => rig.name)).toEqual(["Desk"]);
    expect(Object.keys(rigs?.[0] ?? {}).sort()).toEqual(["name", "rig", "sha256"]);
  });

  it("leaves out when each was heard", async () => {
    const home = newHome();
    const relay = owner(home);
    await relay("add", "Desk");
    const rigs = rigsFile(join(home, "rigs.json"));
    const [desk] = await rigs.list();
    await rigs.heard(desk?.rig as string, "2026-12-28T12:00:00Z");
    const [secret] = (await relay("export")).out;
    expect(secret).not.toContain("lastHeard");
    expect(parseRigs(secret)).toHaveLength(1);
  });

  it("prints an empty list after the last rig was cancelled", async () => {
    const relay = owner();
    await relay("add", "Desk");
    await relay("cancel", "Desk");
    expect((await relay("export")).out).toEqual(['{"rigs":[]}']);
  });

  it("prints nothing where there is no rigs file, so that a wrong folder cancels nobody", async () => {
    const relay = owner();
    const { code, out, err } = await relay("export");
    expect({ code, out }).toEqual({ code: 1, out: [] });
    expect(err.join()).toContain("RELAY_HOME");
  });

  it("is in the usage text", async () => {
    const { err } = await owner()("help");
    expect(err.join("\n")).toContain("relay export");
  });
});
