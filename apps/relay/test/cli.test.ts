// `relay add | cancel | list | serve`.

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../src/node/cli.ts";
import { state } from "./support.ts";

const MAIN = join(import.meta.dirname, "../src/main.ts");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "relay-cli-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function relay(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, {
    env: { RELAY_HOME: dir },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    stopped: async () => {},
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const file = () => readFileSync(join(dir, "rigs.json"), "utf8");

describe("relay add, cancel and list", () => {
  it("add shows the key once, alone on the output", async () => {
    const added = await relay("add", "Desk");
    expect(added.code).toBe(0);
    expect(added.out).toMatch(/^tvw_[A-Za-z0-9_-]{43}$/);
    expect(added.err).toContain("once");
    expect(added.err).not.toContain(added.out);
    expect(file()).not.toContain(added.out);
    expect(statSync(join(dir, "rigs.json")).mode & 0o777).toBe(0o600);

    const listed = await relay("list");
    expect(listed.out).toMatch(/^Desk {2}[0-9a-f]{16} {2}never heard$/);
    expect(listed.out + listed.err).not.toContain(added.out);
  });

  it("cancel takes the rig out of the file", async () => {
    await relay("add", "Desk");
    expect((await relay("cancel", "Desk")).code).toBe(0);
    expect((await relay("list")).out).toBe("");
  });

  it("says what is wrong and changes nothing", async () => {
    await relay("add", "Desk");
    const before = file();
    for (const [args, words] of [
      [["add", "desk"], "already"],
      [["add", "a\u202eb"], "name"],
      [["cancel", "Attic"], "No rig"],
    ] as const) {
      const result = await relay(...args);
      expect(result).toMatchObject({ code: 1, out: "" });
      expect(result.err).toContain(words);
      expect(result.err).not.toContain("\u202e");
    }
    expect(file()).toBe(before);
  });

  it("says so when its port is taken", async () => {
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = taken.address() as AddressInfo;
      const result = await relay("serve", "--port", String(port));
      expect(result).toMatchObject({ code: 1, err: "Failed: EADDRINUSE" });
    } finally {
      taken.close();
    }
  });

  it("explains itself for anything else", async () => {
    for (const args of [
      [],
      ["help"],
      ["add"],
      ["add", "Desk", "Attic"],
      ["cancel"],
      ["list", "all"],
      ["serve", "--port", "many"],
      ["serve", "--port", "70000"],
      ["serve", "--host", "0.0.0.0"],
      ["serve", "--insecure"],
    ]) {
      const result = await relay(...args);
      expect(result.code, args.join(" ")).toBe(2);
      expect(result.err, args.join(" ")).toContain("relay serve");
    }
  });
});

describe("relay serve", () => {
  it("runs on 127.0.0.1, lets nobody look without settings, and stops when told", async () => {
    const key = (await relay("add", "Desk")).out;
    const env = { ...process.env, RELAY_HOME: dir };
    for (const name of ["ACCESS_TEAM_DOMAIN", "ACCESS_AUD", "ACCESS_ALLOWED_EMAILS"]) {
      delete (env as Record<string, string | undefined>)[name];
    }
    const server = spawn(process.execPath, [MAIN, "serve", "--port", "0"], { env });
    try {
      let printed = "";
      server.stdout.on("data", (chunk) => {
        printed += chunk;
      });
      server.stderr.on("data", (chunk) => {
        printed += chunk;
      });
      const exited = new Promise<number | null>((resolve) => server.once("exit", resolve));
      const origin = await new Promise<string>((resolve, reject) => {
        const look = () => {
          const found = /http:\/\/127\.0\.0\.1:\d+/.exec(printed)?.[0];
          if (found !== undefined) resolve(found);
        };
        server.stdout.on("data", look);
        void exited.then(() => reject(new Error(printed)));
      });
      expect(printed).toContain("Nobody can look");
      const sent = await fetch(`${origin}/v1/state`, {
        method: "PUT",
        headers: { authorization: `Bearer ${key}` },
        body: JSON.stringify(state("Canary Project")),
      });
      expect(sent.status).toBe(204);
      expect((await fetch(`${origin}/v1/view`)).status).toBe(401);
      server.kill("SIGTERM");
      expect(await exited).toBe(0);
      // Codes and counts: the refusal is counted, and nothing of the rig is printed.
      expect(printed).toContain("signed_out 1");
      expect(printed).not.toMatch(/Desk|Canary|tvw_/);
    } finally {
      server.kill("SIGKILL");
    }
  }, 30_000);
});
