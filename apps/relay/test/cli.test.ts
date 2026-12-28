// `relay add | cancel | list | serve`.

import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { jwkOf } from "../../../deploy/staging/test/access-support.ts";
import { runCli } from "../src/node/cli.ts";
import { AUDIENCE, OWNER, signInKey, state, TEAM } from "./support.ts";

const MAIN = join(import.meta.dirname, "../src/main.ts");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "relay-cli-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The local signer's public keys, as a file of the shape Access publishes. */
async function keys(name = "keys.json") {
  const at = join(dir, name);
  const { pair } = await signInKey();
  writeFileSync(at, JSON.stringify({ keys: [await jwkOf(pair, "k1")] }), { mode: 0o600 });
  return at;
}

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
      const result = await relay("serve", "--port", String(port), "--keys", await keys());
      expect(result).toMatchObject({ code: 1, err: "Failed: EADDRINUSE" });
    } finally {
      taken.close();
    }
  });

  it("does not serve without a file of sign-in keys it can trust", async () => {
    for (const args of [["serve"], ["serve", "--port", "0"], ["serve", "--keys", ""]]) {
      expect((await relay(...args)).code, args.join(" ")).toBe(2);
    }
    const bad = join(dir, "bad.json");
    const serve = () => relay("serve", "--port", "0", "--keys", bad);
    const refused = { code: 1, out: "" };
    expect(await serve()).toMatchObject(refused);
    for (const text of ["", "not json", "{}", '{"keys":[]}', '{"keys":[{"kty":"oct"}]}']) {
      writeFileSync(bad, text, { mode: 0o600 });
      const result = await serve();
      expect(result, text).toMatchObject(refused);
      expect(result.err, text).toContain(bad);
    }
    // Whoever can write the keys can sign in as anybody.
    const good = await keys();
    chmodSync(good, 0o666);
    const written = await relay("serve", "--port", "0", "--keys", good);
    expect(written.code).toBe(1);
    expect(written.err).toContain("cannot be trusted");
    expect(written.err).toContain("a source you trust");
    expect(written.err).toContain(`chmod 600 ${good}`);
  });

  it("does not serve with keys the verifier could not import", async () => {
    const [good] = JSON.parse(readFileSync(await keys(), "utf8")).keys;
    const bad = join(dir, "bad.json");
    const { n, e, ...bare } = good;
    for (const list of [
      [bare],
      [{ ...bare, n }],
      [{ ...bare, e }],
      [{ ...good, alg: "RS512" }],
      // One it cannot import, and the verifier has none of them.
      [good, { ...bare, kid: "k2" }],
    ]) {
      const text = JSON.stringify({ keys: list });
      writeFileSync(bad, text, { mode: 0o600 });
      const result = await relay("serve", "--port", "0", "--keys", bad);
      expect(result, text).toMatchObject({ code: 1, out: "" });
      expect(result.err, text).toContain(bad);
    }
  });

  it("does not use a folder or a rigs file that others can write to, and says why", async () => {
    await relay("add", "Desk");
    const trusted = await keys();
    for (const [at, loose, strict] of [
      [dir, 0o777, 0o700],
      [join(dir, "rigs.json"), 0o666, 0o600],
    ] as const) {
      chmodSync(at, loose);
      for (const args of [
        ["list"],
        ["add", "Attic"],
        ["serve", "--port", "0", "--keys", trusted],
      ]) {
        const result = await relay(...args);
        expect(result, args.join(" ")).toMatchObject({ code: 1, out: "" });
        expect(result.err, args.join(" ")).toContain(at);
      }
      chmodSync(at, strict);
    }
    expect((await relay("list")).out).toContain("Desk");
  });

  it("says that a change of the allowed list or the keys file needs a restart", async () => {
    const usage = (await relay("help")).err;
    expect(usage).toContain("--keys");
    expect(usage).toMatch(/keys file is read once/);
    expect(usage).toMatch(/restart/);
    expect(usage).toMatch(/10 minutes/);
  });

  it("takes a port from 1024 up", async () => {
    // It gets as far as the keys file, which is not there.
    const result = await relay("serve", "--port", "1024", "--keys", join(dir, "none.json"));
    expect(result).toMatchObject({ code: 1, out: "" });
  });

  it("explains itself for anything else", async () => {
    for (const args of [
      [],
      ["help"],
      ["add"],
      ["add", "Desk", "Attic"],
      ["cancel"],
      ["list", "all"],
      ["serve", "--keys", "keys.json", "--port", "many"],
      ["serve", "--keys", "keys.json", "--port", "70000"],
      // A browser leaves :80 out of Host, and the low ports are the system's.
      ["serve", "--keys", "keys.json", "--port", "80"],
      ["serve", "--keys", "keys.json", "--port", "1"],
      ["serve", "--keys", "keys.json", "--port", "1023"],
      ["serve", "--host", "0.0.0.0"],
      ["serve", "--insecure"],
      ["serve", "--keys", "keys.json", "--keys-url", "https://keys.example"],
    ]) {
      const result = await relay(...args);
      expect(result.code, args.join(" ")).toBe(2);
      expect(result.err, args.join(" ")).toContain("relay serve");
    }
  });
});

describe("relay serve", () => {
  /** `relay serve` as its own process. It is gone when `during` returns, however it returns. */
  async function served(
    settings: Record<string, string>,
    during: (running: {
      origin: string;
      printed: () => string;
      stop: () => Promise<number | null>;
    }) => Promise<void>,
  ) {
    const env: Record<string, string | undefined> = { ...process.env, RELAY_HOME: dir };
    for (const name of ["ACCESS_TEAM_DOMAIN", "ACCESS_AUD", "ACCESS_ALLOWED_EMAILS"]) {
      delete env[name];
    }
    const server = spawn(process.execPath, [MAIN, "serve", "--port", "0", "--keys", await keys()], {
      env: { ...env, ...settings },
    });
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
      await during({
        origin,
        printed: () => printed,
        stop: () => {
          server.kill("SIGTERM");
          return exited;
        },
      });
    } finally {
      server.kill("SIGKILL");
    }
  }

  it("lets the allowed address look with a sign-in the keys file verifies", async () => {
    const settings = {
      ACCESS_TEAM_DOMAIN: TEAM,
      ACCESS_AUD: AUDIENCE,
      ACCESS_ALLOWED_EMAILS: OWNER,
    };
    await served(settings, async ({ origin, printed, stop }) => {
      const { token } = await signInKey();
      const view = await fetch(`${origin}/v1/view`, {
        headers: { "cf-access-jwt-assertion": await token({}, Date.now()) },
      });
      expect(view.status).toBe(200);
      await view.body?.cancel();
      expect(await stop()).toBe(0);
      expect(printed()).not.toContain("Nobody can look");
      expect(printed()).not.toContain(OWNER);
    });
  }, 30_000);

  it("runs on 127.0.0.1, lets nobody look without settings, and stops when told", async () => {
    const key = (await relay("add", "Desk")).out;
    await served({}, async ({ origin, printed, stop }) => {
      expect(printed()).toContain("Nobody can look");
      const sent = await fetch(`${origin}/v1/state`, {
        method: "PUT",
        headers: { authorization: `Bearer ${key}` },
        body: JSON.stringify(state("Canary Project")),
      });
      expect(sent.status).toBe(204);
      expect((await fetch(`${origin}/v1/view`)).status).toBe(401);
      expect(await stop()).toBe(0);
      // Codes and counts: the refusal is counted, and nothing of the rig is printed.
      expect(printed()).toContain("signed_out 1");
      expect(printed()).not.toMatch(/Desk|Canary|tvw_/);
    });
  }, 30_000);
});
