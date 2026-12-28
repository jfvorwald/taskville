// The searches: every canary and secret in every place where the safe list alone may be, and the
// rig's key everywhere but in its one header.

import { setTimeout as sleep } from "node:timers/promises";
import type { Recorded } from "./recorder.ts";
import type { Viewer } from "./relay.ts";
import type { Stage } from "./stage.ts";
import { CANARIES, COST, MARK } from "./world.ts";

/** Everything that was said or kept, by the place it was found in. */
export type Places = Record<string, string>;

export interface Found {
  place: string;
  needle: string;
}

export function search(places: Places, needles: readonly string[]): Found[] {
  const found: Found[] = [];
  for (const [place, text] of Object.entries(places)) {
    const lower = text.toLowerCase();
    for (const needle of needles) {
      if (lower.includes(needle.toLowerCase())) found.push({ place, needle });
    }
  }
  return found;
}

/** Every canary, the mark itself, and the secrets and paths of the engine's home. */
export function needles(s: Stage): string[] {
  return [
    MARK,
    ...Object.values(CANARIES),
    String(COST),
    s.dir,
    "/var/tmp",
    "/synthetic",
    s.engine.read("token"),
    s.engine.read("bridge-token"),
    s.engine.read("watch-id-secret"),
  ];
}

const PREVIEW = "The exact bytes, as they are now:\n";

/** What `watch on` printed: the bytes it showed, and everything after them. */
export function printed(output: string): { bytes: string; after: string } {
  const at = output.indexOf(PREVIEW);
  if (at === -1) return { bytes: "", after: output };
  const rest = output.slice(at + PREVIEW.length);
  const end = rest.indexOf("\n\n");
  return { bytes: rest.slice(0, end), after: rest.slice(end + 2) };
}

/** Waits until the publisher has been quiet for `ms`: what changed has been sent by then. */
export async function settled(s: Stage, ms = 1_500, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const last = s.record.requests.at(-1)?.at ?? 0;
    if (performance.now() - last >= ms) return;
    if (Date.now() > deadline) throw new Error("The publisher never fell quiet");
    await sleep(50);
  }
}

/** The places of the rehearsal, once the publisher and the relay have ended and said their last. */
export async function places(s: Stage, viewer: Viewer): Promise<Places> {
  for (const publisher of s.publishers) await publisher.stop();
  await s.relay.stop();
  const said = s.publishers.map((publisher) => ({
    ...printed(publisher.out()),
    err: publisher.err(),
  }));
  return {
    "bytes sent": s.record.sent(),
    "bytes answered": s.record.answered(),
    view: viewer.text(),
    "view's headers": JSON.stringify(viewer.headers()),
    "relay's files": s.relay.files(),
    "relay's log": s.relay.log(),
    "bytes the preview shows": said.map((one) => one.bytes).join("\n"),
    "publisher's output after the preview": said
      .map((one) => `${one.after}\n${one.err}`)
      .join("\n"),
  };
}

export interface KeyUse {
  /** Where the key stands: place, or method, path and header of a request. */
  where: string;
  count: number;
}

/** Every use of `key`: in the headers, paths and bodies of the requests, and in the other places. */
export function keyUses(key: string, requests: readonly Recorded[], others: Places): KeyUse[] {
  const uses = new Map<string, number>();
  const use = (where: string, text: string) => {
    const count = text.split(key).length - 1;
    if (count > 0) uses.set(where, (uses.get(where) ?? 0) + count);
  };
  for (const request of requests) {
    const asked = `${request.method} ${request.path}`;
    use(`${asked} path`, request.path);
    use(`${asked} body`, request.body);
    for (const [name, value] of request.headers) use(`${asked} header ${name}`, `${name} ${value}`);
  }
  for (const [place, text] of Object.entries(others)) use(place, text);
  return [...uses].map(([where, count]) => ({ where, count }));
}

/** The routes a publisher of the plan asks, and no others. */
export const ROUTES = ["PUT /v1/state", "DELETE /v1/state"];
export const routesAsked = (requests: readonly Recorded[]): string[] => [
  ...new Set(requests.map((request) => `${request.method} ${request.path}`)),
];
