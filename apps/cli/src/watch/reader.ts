// What the publisher reads of the engine, under the CLI token and as an observer: one whole state
// per project, made of a snapshot and the domain's reducer over the events after it. Nothing else
// is kept, and after a lost stream everything is read anew.

import { setTimeout as sleep } from "node:timers/promises";
import { type ProjectState, REDUCER_VERSION, reduce } from "@taskville/domain/reducer";
import type { SnapshotResponse, StoredEnvelope } from "@taskville/protocol";
import { cityFrames } from "../city-stream.ts";
import { EngineClient, NoToken } from "../client.ts";
import { discoverUrl, type Io } from "../context.ts";

export type EngineProblem = "engine_unreachable" | "engine_version";

/** The pause before the first try again; it doubles up to the longest one. */
const RETRY_MS = 250;
const MAX_RETRY_MS = 5_000;
/**
 * How long the engine may give nothing that is taken in, no frame and no snapshot, before its
 * stream is given up. A hung engine closes nothing. A working one sends a heartbeat every 15 s,
 * also on a busy stream, and leaves it out when it cannot read its storage.
 */
const STALL_MS = 45_000;

export interface ReaderOptions {
  home: string;
  signal: AbortSignal;
  /** A project state changed, or whether the states are whole did. */
  changed: () => void;
  /** A new stream to the engine is open: what follows may come from another engine. */
  opened?: () => void;
  /** Why the engine cannot be read, or undefined once it can again. */
  problem: (code: EngineProblem | undefined) => void;
  /** The engine is there and this home's token file is not: told in the file's own words. */
  noToken?: (why: NoToken) => void;
  /** `STALL_MS`, shorter in tests. */
  stallMs?: number;
}

/** The engine folds events by other rules than this code, so it cannot go on from a snapshot. */
class OtherVersion extends Error {}

export function followEngine(options: ReaderOptions) {
  const { home, signal, changed, opened, problem, noToken, stallMs = STALL_MS } = options;
  const states = new Map<string, ProjectState>();
  const builtins = new Set<string>();
  let whole = false;

  /** `heard` is called for each frame taken in and each snapshot that came. */
  async function readUntilCut(
    cut: AbortSignal,
    heard: () => void,
    listed: () => void,
  ): Promise<void> {
    // Looked up anew each time: an engine that came back may listen elsewhere.
    const url = discoverUrl({} as Io, home);
    if (url === undefined) throw new Error("No engine is running");
    const client = new EngineClient({ url, home, signal: cut });

    const snapshot = async (id: string): Promise<void> => {
      const path = `/v1/projects/${encodeURIComponent(id)}/snapshot`;
      const { state, reducerVersion } = await client.json<SnapshotResponse>("GET", path);
      if (reducerVersion !== REDUCER_VERSION) throw new OtherVersion();
      states.set(id, state as unknown as ProjectState);
      heard();
      changed();
    };

    // A snapshot that replaces part of what was read. Until it is there nothing is whole, or a
    // request resolved in what was missed would be sent once more as open.
    const again = async (id: string): Promise<void> => {
      whole = false;
      changed();
      await snapshot(id);
      whole = true;
      changed();
    };

    const apply = async (event: StoredEnvelope): Promise<void> => {
      const state = states.get(event.projectId);
      if (state !== undefined && event.ingestSequence <= state.head) return;
      if (state !== undefined && event.ingestSequence === state.head + 1) {
        try {
          states.set(event.projectId, reduce(state, event));
          changed();
          return;
        } catch {
          // Read the engine's own state instead.
        }
      }
      await again(event.projectId);
    };

    let fresh = true;
    // One frame at a time: while a snapshot hangs, none after it is taken in.
    for await (const frame of cityFrames(client, "watch", { observer: true })) {
      heard();
      // Before anything of this stream is whole.
      if (fresh) opened?.();
      fresh = false;
      if (frame.event === "registry") {
        states.clear();
        builtins.clear();
        for (const { id, builtin } of frame.data.projects) {
          if (builtin) builtins.add(id);
          await snapshot(id);
        }
        whole = true;
        listed();
        changed();
      } else if (frame.event === "event") await apply(frame.data);
      else if (frame.event === "project") {
        if (frame.data.builtin) builtins.add(frame.data.id);
        await again(frame.data.id);
      } else if (frame.event === "resnapshot" && frame.data.reason === "gap") {
        await again(frame.data.projectId);
      }
    }
  }

  async function follow(): Promise<void> {
    let wait = RETRY_MS;
    while (!signal.aborted) {
      const stalled = new AbortController();
      const watchdog = setTimeout(() => stalled.abort(), stallMs);
      try {
        await readUntilCut(
          AbortSignal.any([signal, stalled.signal]),
          () => watchdog.refresh(),
          () => {
            wait = RETRY_MS;
            problem(undefined);
          },
        );
      } catch (error) {
        if (signal.aborted) break;
        if (error instanceof NoToken) noToken?.(error);
        // Any other is dropped: it can quote a path or a part of an answer.
        problem(error instanceof OtherVersion ? "engine_version" : "engine_unreachable");
      } finally {
        clearTimeout(watchdog);
      }
      // What was read is not the engine's state any more, so nothing is sent from it.
      whole = false;
      changed();
      await sleep(wait, undefined, { signal }).catch(() => {});
      wait = Math.min(wait * 2, MAX_RETRY_MS);
    }
  }

  const ended = follow();
  return {
    /** Whether every project's state is there. */
    whole: (): boolean => whole,
    /** Every project's state, or undefined while they are not all there. */
    states: (): ProjectState[] | undefined =>
      whole
        ? // The built-in project is left out until something happens in it, as the picker does.
          [...states.values()].filter((s) => !(builtins.has(s.projectId) && s.head <= 1))
        : undefined,
    ended,
  };
}
