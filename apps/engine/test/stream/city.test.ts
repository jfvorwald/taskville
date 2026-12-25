import type { StoredEnvelope } from "@taskville/protocol";
import { SSEStreamingApi } from "hono/streaming";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bearer, CLI_TOKEN, type makeApp } from "../http/helpers.ts";
import {
  addProject,
  BASE,
  bootInProcess,
  type Engine,
  type Frame,
  ingest,
  input,
  SseReader,
  useDbPath,
} from "./helpers.ts";

// M11.11 (#579): `GET /v1/attention/events?view=city`, every project on one connection.

const dbPath = useDbPath();
let engine: Engine | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  engine?.close();
  engine = undefined;
});

type App = ReturnType<typeof makeApp>["app"];

const cityRequest = (app: App, headers: Record<string, string>, query = "") =>
  Promise.resolve(app.request(`${BASE}/v1/attention/events?view=city${query}`, { headers }));

/** `count` events of one project, with source IDs unique to it. */
const events = (projectId: string, from: number, count = 1) =>
  Array.from({ length: count }, (_, i) => input(`${projectId}-${from + i}`, { projectId }));

/** Projects `a` (head 1) and `b` (head 6), beside the built-in Unsorted project. */
async function setup(options: Parameters<typeof bootInProcess>[1] = {}) {
  const booted = bootInProcess(dbPath(), options);
  engine = booted.engine;
  addProject(engine.storage, "a");
  addProject(engine.storage, "b");
  await ingest(booted.app, events("b", 1, 5));
  return booted;
}

/** Holds the first SSE write until `release`: a client that has not taken its first frame yet. */
function pauseFirstWrite() {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = false;
  const original = SSEStreamingApi.prototype.writeSSE;
  vi.spyOn(SSEStreamingApi.prototype, "writeSSE").mockImplementation(async function (
    this: SSEStreamingApi,
    message,
  ) {
    if (!held) {
      held = true;
      await gate;
    }
    return original.call(this, message);
  });
  return { release: () => release(), held: () => held };
}

type Sequences = Record<string, number[]>;

/** Adds every event frame's sequence under its project until the stream is quiet for `quietMs`. */
async function collect(reader: SseReader, into: Sequences, quietMs = 250): Promise<Frame[]> {
  const frames: Frame[] = [];
  for (;;) {
    let frame: Frame | null;
    try {
      frame = await reader.next(quietMs);
    } catch {
      return frames;
    }
    if (frame === null) return frames;
    frames.push(frame);
    if (frame.event !== "event") continue;
    const event = frame.data as StoredEnvelope;
    const list = into[event.projectId] ?? [];
    list.push(event.ingestSequence);
    into[event.projectId] = list;
  }
}

describe("view=city bootstrap", () => {
  it("loses and repeats nothing committed while the registry is being written", async () => {
    const { app } = await setup();
    const pause = pauseFirstWrite();
    const first = new SseReader(await cityRequest(app, bearer(CLI_TOKEN)));
    await vi.waitFor(() => expect(pause.held()).toBe(true));
    await ingest(app, [...events("a", 1), ...events("b", 6), ...events("a", 2)]);
    pause.release();
    const sequencesByProject: Sequences = {};
    const before = await collect(first, sequencesByProject);
    await first.cancel();
    const second = new SseReader(await cityRequest(app, bearer(CLI_TOKEN)));
    const after = await collect(second, sequencesByProject);
    await second.cancel();

    expect(sequencesByProject).toEqual({ a: [2, 3], b: [7] });
    const heads = (frame: Frame | undefined) => {
      expect(frame?.event).toBe("registry");
      const data = frame?.data as { projects: { id: string; head: number }[] };
      return data.projects.map((p) => [p.id, p.head]);
    };
    expect(heads(before[0])).toEqual([
      ["a", 1],
      ["b", 6],
      ["unsorted", 1],
    ]);
    expect(heads(after[0])).toEqual([
      ["a", 3],
      ["b", 7],
      ["unsorted", 1],
    ]);
  });
});
