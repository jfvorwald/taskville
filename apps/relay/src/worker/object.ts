// The one Durable Object: it holds the relay that runs on Node, so that there is one memory for all
// rigs and viewers. It checks again what it can, so that a front wired wrongly opens nothing more.
// It stores when each rig was last heard, and nothing else.

import { watchNameSchema } from "@taskville/protocol";
import { z } from "zod";
import { LIMITS } from "../limits.ts";
import { type Clock, createRelay, type Relay } from "../relay.ts";
import type { Rig, Rigs } from "../rigs.ts";
import { type AccessOptions, addresses } from "../signin.ts";
import { type Env, isOwnAddress, REACHED, refusal } from "./env.ts";

/** The one thing the hosted relay asks of anybody else: the public keys of the sign-in. */
export const publicKeys: AccessOptions["fetch"] = (url, init) => fetch(url, init);

export interface ObjectState {
  storage: {
    put(key: string, value: unknown): Promise<void>;
    delete(key: string): Promise<boolean>;
    list(options: { prefix: string }): Promise<Map<string, unknown>>;
  };
}

const secretSchema = z
  .strictObject({
    rigs: z
      .array(
        z.strictObject({
          rig: z.string().regex(/^[0-9a-f]{16}$/),
          name: watchNameSchema,
          sha256: z.string().regex(/^[0-9a-f]{64}$/),
        }),
      )
      .max(LIMITS.rigs),
  })
  // Two rigs under one ID or one key would write each other's state.
  .refine(
    ({ rigs }) =>
      new Set(rigs.map((one) => one.rig)).size === rigs.length &&
      new Set(rigs.map((one) => one.sha256)).size === rigs.length,
  );

/** The rigs of the `RIGS` secret, or undefined where it cannot be read. */
export function parseRigs(secret: string | undefined): readonly Rig[] | undefined {
  try {
    return secretSchema.parse(JSON.parse(secret ?? "")).rigs;
  } catch {
    return undefined;
  }
}

const HEARD = "heard:";

/** The rigs from the secret, which nothing here can change, and when each was heard from storage. */
function secretRigs(secret: string | undefined, storage: ObjectState["storage"]): Rigs {
  const rigs = parseRigs(secret);
  const has = (id: string) => rigs?.some((one) => one.rig === id) === true;
  let read: Promise<Map<string, string>> | undefined;

  /** Read once. What is stored of a rig cancelled since is taken away. */
  async function readHeard(): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    for (const [key, at] of await storage.list({ prefix: HEARD })) {
      const id = key.slice(HEARD.length);
      if (has(id)) found.set(id, at as string);
      else await storage.delete(key);
    }
    return found;
  }
  const heardAt = () => {
    read ??= readHeard().catch((error: unknown) => {
      read = undefined;
      throw error;
    });
    return read;
  };

  return {
    async list() {
      // Unreadable: nobody is taken and nobody is shown, as for a rigs file.
      if (rigs === undefined) throw new Error("rigs unreadable");
      const at = await heardAt();
      return rigs.map((one) => ({ ...one, lastHeard: at.get(one.rig) }));
    },
    async heard(id, at) {
      if (!has(id)) return;
      await storage.put(HEARD + id, at);
      (await heardAt()).set(id, at);
    },
  };
}

/**
 * The relay's clock. Its tick runs only while something waits on it, so that a relay nobody uses
 * can be put away by the runtime: a running timer would hold it in memory.
 */
function onDemand(needed: () => boolean) {
  let run: (() => void) | undefined;
  let period = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
  };
  const clock: Clock = {
    now: () => Date.now(),
    every(ms, tick) {
      period = ms;
      run = tick;
      return stop;
    },
  };
  return {
    clock,
    /** Starts the tick if it is needed now; it stops itself when it is not. */
    wake(): void {
      if (timer !== undefined || !needed()) return;
      timer = setInterval(() => {
        run?.();
        if (!needed()) stop();
      }, period);
    },
  };
}

/**
 * The body, given up where it is not whole in time, so that a stalled upload does not keep the
 * rig's place. On Node the listener does this.
 */
function inTime(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let timer: ReturnType<typeof setTimeout>;
  let late = false;
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        timer = setTimeout(() => {
          late = true;
          controller.error(new Error("late"));
          reader.cancel().catch(() => {});
        }, LIMITS.requestMs);
      },
      async pull(controller) {
        const { done, value } = await reader.read();
        if (late) return;
        if (!done) return controller.enqueue(value);
        clearTimeout(timer);
        controller.close();
      },
      cancel(reason) {
        clearTimeout(timer);
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}

export class WatchRelay {
  readonly #env: Env;
  readonly #relay: Relay;
  readonly #wake: () => void;

  /** The runtime gives two arguments. Only a test gives the third. */
  constructor(state: ObjectState, env: Env, keys: AccessOptions["fetch"] = publicKeys) {
    const own = env.RELAY_HOST?.toLowerCase() ?? "";
    const { clock, wake } = onDemand(() => this.#relay.needsTick());
    this.#env = env;
    this.#wake = wake;
    this.#relay = createRelay({
      rigs: secretRigs(env.RIGS, state.storage),
      clock,
      hosts: new Set([own]),
      origins: new Set([`https://${own}`]),
      access: { teamDomain: env.ACCESS_TEAM_DOMAIN, audience: env.ACCESS_AUD, fetch: keys },
      allowed: () => addresses(env.ACCESS_ALLOWED_EMAILS),
      spaceGoodbyes: true,
      // Only the front reaches this object, so the header is the front's.
      reachedFront: (request) => {
        const at = request.headers.get(REACHED);
        return at === null ? undefined : Number(at);
      },
      // Codes and counts, no names.
      log: (code, count) => console.log(code, count),
    });
  }

  async fetch(request: Request): Promise<Response> {
    if (!isOwnAddress(request, this.#env)) return refusal(403, "forbidden_host");
    const { body } = request;
    const response = await this.#relay.fetch(
      body === null ? request : new Request(request, { body: inTime(body), duplex: "half" }),
    );
    this.#wake();
    return response;
  }
}
