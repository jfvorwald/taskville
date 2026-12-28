// Two simulated rigs: they hold no engine and send states made with the contract's own encoder,
// under keys of their own.

import { createHash } from "node:crypto";
import { request } from "node:http";
import { watchEverydayAt } from "../../../../fixtures/moments/index.ts";
import {
  encodeWatchState,
  WATCH_ACTIVITIES,
  type WatchActivity,
  type WatchState,
} from "../../../../packages/protocol/src/watch.ts";
import type { Stack } from "./proc.ts";

const idOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** The state of one rig of the fixture's watch example. */
export function exampleState(name: "Spool Heron" | "Copper Snipe", sessionName: string): string {
  const rigs = watchEverydayAt(30_000);
  // Copper Snipe is offline in the example and has no work: it takes Paper Tern's.
  const source = rigs.find(
    (rig) => rig.name === (name === "Copper Snipe" ? "Paper Tern" : name),
  ) as (typeof rigs)[number];
  // The example's clock is a fixed day: its times are moved so that its moment is now.
  const shift = Date.now() - Date.parse((rigs[0] as (typeof rigs)[number]).lastSeenAt);
  const now = (at: string) => new Date(Date.parse(at) + shift).toISOString();
  const state: WatchState = {
    sessionName,
    projects: source.projects.map((project) => ({
      id: idOf(`${name} ${project.name}`),
      name: project.name,
      agents: project.agents.map((agent) => {
        // Copper Snipe asks for nobody: it is offline in the example, and the page numbers the
        // requests it has seen, so that Paper Tern's would be the third and fourth.
        const needsSince = name === "Copper Snipe" ? undefined : agent.needsSince;
        const activity: WatchActivity =
          needsSince !== undefined
            ? "needs_you"
            : (WATCH_ACTIVITIES.find((one) => one === agent.activity) ?? "working");
        const key = (who: { name: string; since: string }) =>
          idOf(`${name} ${project.name} ${who.name} ${who.since}`);
        return {
          id: key(agent),
          kind: agent.kind,
          activity,
          ...(agent.parent === undefined ? {} : { parent: key(agent.parent) }),
          ...(agent.kind === "helper" ? {} : { start: `${now(agent.since).slice(0, 16)}Z` }),
          ...(needsSince === undefined ? {} : { needsSince: `${now(needsSince).slice(0, 19)}Z` }),
        };
      }),
    })),
  };
  return encodeWatchState(state);
}

/** One request of a simulated rig. Resolves to the status, or 0 where there was no answer. */
export function put(url: string, key: string, body: string | undefined): Promise<number> {
  return new Promise((resolve) => {
    const req = request(
      `${url}/v1/state`,
      {
        method: body === undefined ? "DELETE" : "PUT",
        agent: false,
        timeout: 5_000,
        headers: {
          Authorization: `Bearer ${key}`,
          ...(body === undefined
            ? {}
            : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }),
        },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(0));
    req.end(body);
  });
}

/** Sends a state at once and then every `everyMs`, until it falls silent or the stack closes. */
export function simulatedRig(
  stack: Stack,
  url: () => string,
  key: string,
  body: string,
  everyMs = 15_000,
) {
  let lastSent = 0;
  let timer: NodeJS.Timeout | undefined;
  const say = async () => {
    const at = performance.now();
    const status = await put(url(), key, body);
    if (status === 204) lastSent = at;
    return status;
  };
  const silence = () => {
    clearInterval(timer);
    timer = undefined;
  };
  stack.add(silence);
  return {
    key,
    body,
    say,
    /** When the relay last took one, by this process's clock. */
    lastSent: () => lastSent,
    async start(): Promise<void> {
      const status = await say();
      if (status !== 204) throw new Error(`A simulated rig was refused: ${status}`);
      timer = setInterval(() => void say(), everyMs);
    },
    silence,
  };
}
