// The relay driven as a host drives it: `relay.fetch(request)`, with a clock that moves only when
// told to, rigs in memory and a local sign-in key served through the `fetch` option. No network.

import { randomBytes } from "node:crypto";
import { type WatchState, type WatchView, watchViewSchema } from "@taskville/protocol";
import { vi } from "vitest";
import { jwkOf, keyPair, sign } from "../../../deploy/staging/test/access-support.ts";
import { digestOf, newRigKey } from "../src/keys.ts";
import { createRelay, type RelayOptions } from "../src/relay.ts";
import type { Rig, Rigs } from "../src/rigs.ts";

export const HOST = "127.0.0.1:4790";
export const ORIGIN = `http://${HOST}`;
export const TEAM = "team.cloudflareaccess.com";
export const AUDIENCE = "aud-tag-relay";
export const OWNER = "owner@example.invalid";
export const START = Date.parse("2026-12-27T12:00:00Z");

export function fakeClock(start = START) {
  let now = start;
  const timers = new Set<{ ms: number; next: number; run: () => void }>();
  return {
    now: () => now,
    every(ms: number, run: () => void) {
      const timer = { ms, next: now + ms, run };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
    /** Moves time on, running each timer when it is due and letting its work finish. */
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter((t) => t.next <= end).sort((a, b) => a.next - b.next)[0];
        if (due === undefined) break;
        now = due.next;
        due.next += due.ms;
        due.run();
        await settle();
      }
      now = end;
      await settle();
    },
    /** Sets the time without running anything, also backwards. */
    set(at: number) {
      now = at;
    },
  };
}

/** Lets everything that can run without time passing run. */
export const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

export function memoryRigs() {
  let rigs: Rig[] = [];
  const heard = vi.fn(async (rig: string, at: string) => {
    const found = rigs.find((one) => one.rig === rig);
    if (found !== undefined) found.lastHeard = at;
  });
  return {
    list: vi.fn(async () => rigs.map((rig) => ({ ...rig }))),
    heard,
    async add(name: string): Promise<string> {
      const key = newRigKey();
      rigs.push({ rig: randomBytes(8).toString("hex"), name, sha256: await digestOf(key) });
      return key;
    },
    cancel(name: string) {
      rigs = rigs.filter((rig) => rig.name !== name);
    },
    /** Puts a record back as it was, as somebody who restores the file would. */
    restore(rig: Rig) {
      rigs.push({ ...rig });
    },
    all: () => rigs,
  } satisfies Rigs & Record<string, unknown>;
}

const signing = keyPair();

export async function signInKey() {
  const pair = await signing;
  const jwk = await jwkOf(pair, "k1");
  const fetch = vi.fn(async (_url: string) => Response.json({ keys: [jwk] }));
  const token = (claims: Record<string, unknown> = {}, now = START) =>
    sign(pair.privateKey, {
      iss: `https://${TEAM}`,
      aud: [AUDIENCE],
      email: OWNER,
      iat: Math.floor(now / 1000) - 60,
      exp: Math.floor(now / 1000) + 3600,
      ...claims,
    });
  return { pair, fetch, token };
}

export const state = (project = "Lantern Shoal"): WatchState => ({
  sessionName: "Session",
  projects: [
    {
      id: "0123456789abcdef",
      name: project,
      agents: [{ id: "fedcba9876543210", kind: "session", activity: "testing" }],
    },
  ],
});

export async function makeRelay(overrides: Partial<RelayOptions> = {}) {
  const clock = fakeClock();
  const rigs = memoryRigs();
  const signIn = await signInKey();
  const logs: [string, number][] = [];
  const allowed: string[] = [OWNER];
  const relay = createRelay({
    rigs,
    clock,
    hosts: new Set([HOST]),
    origins: new Set([ORIGIN]),
    access: { teamDomain: TEAM, audience: AUDIENCE, fetch: signIn.fetch },
    allowed: () => allowed,
    log: (code, count) => void logs.push([code, count]),
    ...overrides,
  });

  const call = (path: string, init: RequestInit & { duplex?: "half" } = {}) => {
    const headers = new Headers(init.headers);
    if (!headers.has("host")) headers.set("host", HOST);
    return relay.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }));
  };
  const send = (key: string, body: unknown, init: RequestInit & { duplex?: "half" } = {}) =>
    call("/v1/state", {
      method: "PUT",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
      ...init,
    });
  const bye = (key: string) =>
    call("/v1/state", { method: "DELETE", headers: { authorization: `Bearer ${key}` } });
  const open = async (token?: string, init: RequestInit = {}) =>
    call("/v1/view", {
      headers: { "cf-access-jwt-assertion": token ?? (await signIn.token({}, clock.now())) },
      ...init,
    });
  /** What a viewer who opens the page now is shown. */
  const look = async (): Promise<WatchView> => {
    const reader = viewReader(await open());
    const view = await reader.view();
    await reader.cancel();
    return view;
  };

  return { relay, clock, rigs, signIn, logs, allowed, call, send, bye, open, look };
}

/** Reads a view stream one server-sent frame at a time. */
export function viewReader(response: Response) {
  if (response.status !== 200 || response.body === null) {
    throw new Error(`No view stream: ${response.status}`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let pending: ReturnType<typeof reader.read> | undefined;

  /** The next frame, `"end"`, or undefined when nothing more can come without time passing. */
  async function poll(): Promise<string | undefined> {
    for (;;) {
      const end = buffer.indexOf("\n\n");
      if (end !== -1) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        return frame;
      }
      pending ??= reader.read();
      let result: Awaited<ReturnType<typeof reader.read>> | undefined;
      void pending.then((value) => {
        result = value;
      });
      await settle();
      if (result === undefined) return undefined;
      pending = undefined;
      if (result.done) return "end";
      buffer += decoder.decode(result.value, { stream: true });
    }
  }

  return {
    poll,
    async view(): Promise<WatchView> {
      for (;;) {
        const frame = await poll();
        if (frame === undefined) throw new Error("No view");
        if (frame === "end") throw new Error("The stream ended");
        if (frame.startsWith(":")) continue;
        const match = /^event: view\ndata: (.*)$/.exec(frame);
        if (match?.[1] === undefined) throw new Error(`Not a view: ${frame}`);
        return watchViewSchema.parse(JSON.parse(match[1]));
      }
    },
    cancel: () => reader.cancel(),
  };
}
