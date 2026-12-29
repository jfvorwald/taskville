// A fixed moment (fixtures/moments) sent to a throwaway engine through its real routes: mapped
// hooks and Git records through event ingest, so sessions keep their synthetic names, and the one
// PermissionRequest to the bridge, where its response is held.

import type { Moment, TimedEvent } from "../../../../fixtures/moments/index.ts";
import { BRIDGE_SOURCE_ID } from "../../../../packages/domain/src/reducer/attention/index.ts";
import type { Engine } from "./engine.ts";

export async function send(engine: Engine, path: string, token: string, body: unknown) {
  return fetch(`${engine.url}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

export async function register(engine: Engine, projects: Moment["projects"]): Promise<void> {
  for (const { id, name, root } of projects) {
    const response = await send(engine, "/v1/projects", engine.cliToken, {
      id,
      name,
      roots: [root],
    });
    if (response.status !== 201) throw new Error(`project ${id}: ${response.status}`);
  }
}

/** Posts events as they were recorded, their clock moved so that offset 0 is at `epoch`. */
export async function ingest(
  engine: Engine,
  events: readonly TimedEvent[],
  epoch: number,
): Promise<void> {
  if (events.length === 0) return;
  const response = await send(engine, "/v1/events/batch", engine.cliToken, {
    events: events.map(({ atMs, input }) => ({
      ...input,
      occurredAt: new Date(epoch + atMs).toISOString(),
    })),
  });
  const { results } = (await response.json()) as { results?: { status: string }[] };
  if (results?.length !== events.length || results.some((r) => r.status !== "accepted")) {
    throw new Error(`ingest ${response.status}: ${JSON.stringify(results)}`);
  }
}

export interface Answer {
  status: number;
  body: string;
}

export interface Held {
  /** Settles when the engine answers the held connection. */
  answer: Promise<Answer>;
  /** What it answered, once it has. */
  answered(): Answer | undefined;
  /** Closes the connection, as a session does when answered in its terminal. */
  abort(): void;
}

/** Acts as the session: posts the moment's PermissionRequest and keeps the connection open. */
export function hold(engine: Engine, moment: Moment): Held {
  const source = moment.sources.find((s) => s.kind === "bridge");
  if (source?.kind !== "bridge") throw new Error("the moment has no request for the bridge");
  const project = moment.projects.find((p) => p.id === source.projectId);
  const controller = new AbortController();
  let answered: Answer | undefined;
  const answer = fetch(`${engine.url}/v1/bridge/claude-code/permission`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${engine.bridgeToken}`,
    },
    body: JSON.stringify({ ...source.payload, cwd: project?.root }),
    signal: controller.signal,
  }).then(async (response) => {
    answered = { status: response.status, body: await response.text() };
    return answered;
  });
  answer.catch(() => {});
  return { answer, answered: () => answered, abort: () => controller.abort() };
}

/** The events of a moment that go through ingest: all but what the bridge itself records. */
export const ingested = (moment: Moment): TimedEvent[] =>
  moment.events.filter((event) => event.input.sourceId !== BRIDGE_SOURCE_ID);

export interface Beat {
  atMs: number;
  run(): Promise<void>;
}

/** Runs each beat at its offset from `epoch`, in order; `late` takes how far behind each was. */
export async function play(
  beats: readonly Beat[],
  epoch: number,
  late: (atMs: number, byMs: number) => void = () => {},
): Promise<void> {
  for (const beat of [...beats].sort((a, b) => a.atMs - b.atMs)) {
    const wait = epoch + beat.atMs - Date.now();
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    late(beat.atMs, Date.now() - (epoch + beat.atMs));
    await beat.run();
  }
}

/**
 * Reads the city's stream as a paired viewer does, drawing nothing: the bridge holds a request
 * only while somebody watches. Resolves once the engine answers; call what it gives to leave.
 */
export async function watch(engine: Engine, session: string): Promise<() => void> {
  const controller = new AbortController();
  const response = await fetch(`${engine.url}/v1/attention/events?view=city`, {
    headers: { "X-Taskville-Session": session, Accept: "text/event-stream" },
    signal: controller.signal,
  });
  if (!response.ok) throw new Error(`watching: ${response.status}`);
  // Read on, or the engine would see a viewer that takes nothing in.
  response.body?.pipeTo(new WritableStream()).catch(() => {});
  return () => controller.abort();
}
