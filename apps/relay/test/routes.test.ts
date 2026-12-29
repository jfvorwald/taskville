// Every route there is, and what each may do: two to take a rig's state, one to show the view.
// Nothing answers a permission request, reads code or opens anything.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeRelay, ORIGIN, state } from "./support.ts";

const METHODS = ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"];
const ROUTES: Record<string, string[]> = { "/v1/state": ["PUT", "DELETE"], "/v1/view": ["GET"] };
const OTHER_PATHS = [
  "/",
  "/index.html",
  "/assets/app.js",
  "/favicon.ico",
  "/health",
  "/pair",
  "/v1",
  "/v1/",
  "/v1/state/",
  "/v1/view/",
  "/v1/view/x",
  "/V1/VIEW",
  "//v1/view",
  "/v1/requests",
  "/v1/requests/abc/decision",
  "/v1/commands",
  "/v1/pairing",
  "/v1/projects",
  "/v1/evidence/abc",
  "/v1/agents/abc/feed",
  "/open",
  "/..%2f..%2fetc%2fpasswd",
];

const SECURITY_HEADERS = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

describe("the routes", () => {
  it("are these and no others", async () => {
    const { relay } = await makeRelay();
    expect(relay.routes).toEqual([
      { method: "PUT", path: "/v1/state" },
      { method: "DELETE", path: "/v1/state" },
      // Every other method on the two paths: 405.
      { method: "ALL", path: "/v1/state" },
      { method: "GET", path: "/v1/view" },
      { method: "ALL", path: "/v1/view" },
    ]);
  });

  for (const credentials of ["no credentials", "a rig key and a sign-in"]) {
    it(`answer 404 or 405 to everything else, with ${credentials}`, async () => {
      const { call, rigs, signIn, relay } = await makeRelay();
      const headers: Record<string, string> = { origin: ORIGIN };
      if (credentials !== "no credentials") {
        headers.authorization = `Bearer ${await rigs.add("Desk")}`;
        headers["cf-access-jwt-assertion"] = await signIn.token();
      }
      for (const path of [...Object.keys(ROUTES), ...OTHER_PATHS]) {
        const methods = ROUTES[path];
        for (const method of METHODS) {
          if (methods?.includes(method)) continue;
          const response = await call(path, { method, headers });
          const at = `${method} ${path}`;
          expect(response.status, at).toBe(methods === undefined ? 404 : 405);
          expect(response.headers.get("allow"), at).toBe(methods?.join(", ") ?? null);
          expect(await response.text(), at).toBe(
            method === "HEAD"
              ? ""
              : JSON.stringify({ error: methods ? "method_not_allowed" : "not_found" }),
          );
        }
      }
      expect(relay.viewers()).toBe(0);
    });
  }

  it("send headers that forbid framing, sniffing and keeping, on every answer", async () => {
    const { call, send, open, rigs } = await makeRelay();
    const key = await rigs.add("Desk");
    const view = await open();
    const answers = [
      view,
      await send(key, state()),
      await send("tvw_wrong", state()),
      await send(key, "{"),
      await call("/nothing"),
      await call("/v1/view", { method: "POST", headers: { origin: ORIGIN } }),
      await call("/v1/view", { headers: { host: "relay.example" } }),
      await call("/v1/view"),
    ];
    for (const response of answers) {
      const sent = Object.fromEntries(response.headers);
      expect(sent).toMatchObject(SECURITY_HEADERS);
      expect(Object.keys(sent).filter((name) => name.startsWith("access-control"))).toEqual([]);
    }
    expect(view.headers.get("content-type")).toBe("text/event-stream");
    await view.body?.cancel();
  });
});

describe("the code", () => {
  const SRC = join(import.meta.dirname, "../src");
  // The Worker is a host of its own, held by test/worker/: its tick, its one call for the sign-in's
  // keys and its imports from above its folder.
  const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".ts") && !file.startsWith("worker"));
  /** The file without its comments, which may say any word. */
  const codeOf = (file: string) =>
    readFileSync(join(SRC, file), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
  const importsOf = (file: string) =>
    [...codeOf(file).matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/g)].map(
      (match) => match[1] as string,
    );
  /** What runs only on Node: the listener, the rigs file, the clock and the command line. */
  const onNode = (file: string) => file.startsWith("node/") || file === "main.ts";

  it("outside node/ uses nothing that a Worker does not have", () => {
    const portable = files.filter((file) => !onNode(file));
    expect(portable.length).toBeGreaterThan(3);
    for (const file of portable) {
      for (const name of importsOf(file)) {
        expect(name, file).toMatch(
          /^(\.\/[\w-]+\.ts|hono|@taskville\/protocol|@taskville\/staging-worker\/access)$/,
        );
      }
      expect(codeOf(file), file).not.toMatch(
        /\bprocess\.|\bBuffer\b|\brequire\(|\bsetInterval\b|\bsetTimeout\b|\bDate\.now\b/,
      );
    }
  });

  it("opens no outgoing connection", () => {
    for (const file of files) {
      expect(codeOf(file), file).not.toMatch(
        /(?<![.\w])fetch\s*\(|globalThis|\bWebSocket\b|\bEventSource\b|\bsendBeacon\b|node:(net|tls|dns|dgram|http2|https)\b|\bundici\b|import (?!type\b)[^;]*"node:http"|\.connect\(|\.request\(/,
      );
    }
  });

  it("can start no program, run no text as code and call nobody", () => {
    for (const file of files) {
      expect(codeOf(file), file).not.toMatch(
        /child_process|node:vm|node:net|node:dgram|node:tls|import (?!type )[^;]*"node:https?"|\beval\(|new Function|\bimport\(|globalThis\.fetch|\bawait fetch\(/,
      );
    }
  });
});
