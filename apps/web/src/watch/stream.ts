import { WATCH_MAX_BYTES } from "../../../../packages/protocol/src/index.ts";
import { MAX_RIGS } from "./view.ts";

/** The longest event the page buffers: every rig's largest state, and room for their names. */
export const EVENT_MAX_BYTES = MAX_RIGS * WATCH_MAX_BYTES + 32 * 1024;

const LF = 10;
const CR = 13;

/**
 * `body`, telling of each piece that arrives, and failing where more than `max` bytes come with no
 * blank line to end an event.
 */
export function watched(
  body: ReadableStream<Uint8Array>,
  max: number,
  heard: () => void,
): ReadableStream<Uint8Array> {
  let held = 0;
  let atLineEnd = false;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        heard();
        for (const byte of chunk) {
          if (byte === CR) continue;
          held = byte === LF && atLineEnd ? 0 : held + 1;
          atLineEnd = byte === LF;
          if (held > max) throw new Error("An event over the bound");
        }
        controller.enqueue(chunk);
      },
    }),
  );
}
