// The moment played at its real speed, once or over and over.

import { setTimeout as sleep } from "node:timers/promises";
import type { Stage } from "./stage.ts";
import { endSessions, send } from "./world.ts";

/**
 * One minute of the stage's moment at real speed. `tag` tells the sessions of this play from those
 * of the one before; the stage has already sent what came before the minute for the first one.
 */
export async function playMinute(
  s: Stage,
  tag = "",
  options: { populate?: boolean; signal?: AbortSignal; upTo?: number } = {},
): Promise<void> {
  const sources = s.show.moment.sources;
  // Closing the stage stops the playing, whoever else may.
  const signal =
    options.signal === undefined ? s.signal : AbortSignal.any([options.signal, s.signal]);
  if (options.populate) {
    for (const source of sources.filter((one) => one.atMs < 0)) {
      await send(s.engine, s.show, source, tag);
    }
  }
  const from = performance.now();
  const upTo = options.upTo ?? s.show.moment.durationMs;
  for (const source of sources.filter((one) => one.atMs >= 0 && one.atMs <= upTo)) {
    await sleep(Math.max(0, source.atMs - (performance.now() - from)), undefined, { signal });
    await send(s.engine, s.show, source, tag);
  }
  await sleep(Math.max(0, upTo - (performance.now() - from)), undefined, {
    signal,
  });
}

/** The minute again and again, each with sessions of its own after those of the last one ended. */
export async function playOn(
  s: Stage,
  minutes: number,
  options: { signal?: AbortSignal } = {},
): Promise<void> {
  for (let k = 0; k < minutes; k++) {
    if (k > 0) await endSessions(s.engine, s.show, k === 1 ? "" : `-${k - 1}`);
    await playMinute(s, k === 0 ? "" : `-${k}`, { ...options, populate: k > 0 });
  }
}
