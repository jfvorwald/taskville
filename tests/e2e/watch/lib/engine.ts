// The engine as `taskville serve` runs it, a process of its own in a throwaway home.

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EventBatchResponse } from "../../../../packages/protocol/src/index.ts";
import { childEnv, freePort, HERE, type Proc, ROOT, type Stack, startProc, until } from "./proc.ts";
import { HOST, USER } from "./world.ts";

export const CLI = join(ROOT, "apps", "cli", "src", "main.ts");
export const fakeOs = join(HERE, "preload", "fake-os.mjs");
export const engineEnv = (dir: string) =>
  childEnv(dir, { REHEARSAL_USER: USER, REHEARSAL_HOST: HOST });

export async function startEngine(stack: Stack, dir: string) {
  const home = join(dir, "home");
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const read = (file: string) => readFileSync(join(home, file), "utf8").trim();
  let proc: Proc;
  const start = async () => {
    proc = startProc(
      stack,
      ["--import", fakeOs, CLI, "serve", "--headless", "--home", home, "--port", String(port)],
      { env: engineEnv(dir) },
    );
    await proc.said("#pair=");
    await until("the engine to answer", async () =>
      fetch(`${url}/health`, { headers: { Authorization: `Bearer ${read("token")}` } })
        .then((r) => r.ok)
        .catch(() => false),
    );
  };
  await start();

  async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${url}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${read("token")}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok)
      throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return (await response.json()) as T;
  }

  return {
    home,
    url,
    port,
    api,
    read,
    proc: () => proc,
    /** One raw hook through the engine's own source route, as the shim posts it. */
    async hook(source: "claude-code" | "codex", payload: Record<string, unknown>): Promise<void> {
      const answer = await api<{ results: { status: string }[] }>(
        "POST",
        `/v1/sources/${source}/hooks`,
        { sourceEventId: randomUUID(), payload },
      );
      const refused = answer.results.filter((one) => one.status !== "accepted");
      if (refused.length > 0) throw new Error(`Hook refused: ${JSON.stringify(refused)}`);
    },
    async batch(events: unknown[]) {
      return (await api<EventBatchResponse>("POST", "/v1/events/batch", { events })).results;
    },
    /** The PermissionRequest hook on the bridge route; resolves when the hook gets its answer. */
    permission(payload: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
      return fetch(`${url}/v1/bridge/claude-code/permission`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${read("bridge-token")}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        ...(signal === undefined ? {} : { signal }),
      });
    },
    /** Pairs as a browser window does and returns the session. */
    async pair(): Promise<string> {
      const code = /#pair=([^&\s]+)/.exec(proc.out())?.[1] ?? "";
      const response = await fetch(`${url}/v1/pairing`, {
        method: "POST",
        headers: { Origin: url, "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const { session } = (await response.json()) as { session?: string };
      if (session === undefined) throw new Error(`Pairing failed: ${response.status}`);
      return session;
    },
    async stop(): Promise<void> {
      await proc.stop();
    },
    start,
  };
}
export type Engine = Awaited<ReturnType<typeof startEngine>>;
