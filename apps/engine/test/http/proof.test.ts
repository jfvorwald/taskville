// `Taskville-Proof` on `/health` (contracts/http-api.md): the engine shows it holds the key its
// record names, to a caller with or without a credential, and tells nothing else by it.
import { createHmac, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PairingStore } from "../../src/auth/pairing.ts";
import { createApp } from "../../src/http/app.ts";
import { BRIDGE_TOKEN, CLI_TOKEN, HOST, ORIGIN, PORT } from "./helpers.ts";

const KEY = randomBytes(32).toString("base64url");
const CHALLENGE = randomBytes(32).toString("base64url");

const app = () =>
  createApp({
    port: PORT,
    cliToken: CLI_TOKEN,
    bridgeToken: BRIDGE_TOKEN,
    pairing: new PairingStore(),
    proof: KEY,
  });

/** The contract's formula, written out: the key is the bytes the record's field decodes to. */
const expected = createHmac("sha256", Buffer.from(KEY, "base64url"))
  .update(`taskville-engine\n${ORIGIN}\n${CHALLENGE}`)
  .digest("base64url");

const ask = (headers: Record<string, string> = {}, path = "/health") =>
  app().request(path, {
    headers: { Host: HOST, "Taskville-Challenge": CHALLENGE, ...headers },
  });

describe("Taskville-Proof", () => {
  it.each([
    ["no credential", {}, 401],
    ["the CLI token", { Authorization: `Bearer ${CLI_TOKEN}` }, 200],
    ["a wrong token", { Authorization: "Bearer nothing" }, 401],
    ["an unknown session", { "X-Taskville-Session": "nothing" }, 401],
  ])("is added to the answer for %s, which is otherwise the same", async (_who, headers, code) => {
    const plain = await app().request("/health", { headers: { Host: HOST, ...headers } });
    const proved = await ask(headers);
    expect([plain.status, proved.status]).toEqual([code, code]);
    expect(plain.headers.get("taskville-proof")).toBeNull();
    expect(proved.headers.get("taskville-proof")).toBe(expected);
    expect([...proved.headers.keys()].filter((name) => name !== "taskville-proof")).toEqual([
      ...plain.headers.keys(),
    ]);
  });

  it.each([
    ["too short", CHALLENGE.slice(1)],
    ["too long", `${CHALLENGE}A`],
    ["not base64url", `${CHALLENGE.slice(1)}+`],
    ["empty", ""],
  ])("is not given for a challenge that is %s", async (_what, challenge) => {
    const response = await ask({ "Taskville-Challenge": challenge });
    expect(response.headers.get("taskville-proof")).toBeNull();
  });

  it.each([
    ["another host", { Host: "evil.example" }],
    ["another origin", { Origin: "http://evil.example" }],
  ])("is not given to %s", async (_what, headers) => {
    const response = await ask(headers);
    expect(response.status).toBe(403);
    expect(response.headers.get("taskville-proof")).toBeNull();
  });

  it("is given on no other path", async () => {
    const response = await ask({ Authorization: `Bearer ${CLI_TOKEN}` }, "/v1/projects");
    expect(response.headers.get("taskville-proof")).toBeNull();
  });
});
