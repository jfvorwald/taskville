// How a command that keeps reading reads the city: `events follow --all` and the watch publisher
// (`watch/`) share it.

import type { CityFrame } from "@taskville/protocol";
import type { EngineClient } from "./client.ts";
import { CliError, EXIT } from "./errors.ts";
import { readSse } from "./sse.ts";

/**
 * The frames of one city stream, the registry first, until it ends. `reader` names who asks, for
 * the message about an engine that is too old. With `observer` the stream says that nobody reading
 * it can answer a request.
 */
export async function* cityFrames(
  client: EngineClient,
  reader: string,
  { observer = false } = {},
): AsyncGenerator<CityFrame> {
  const response = await client.send(
    "GET",
    `/v1/attention/events?view=city${observer ? "&observer=true" : ""}`,
    undefined,
    "text/event-stream",
  );
  if (response.body === null) throw new CliError(EXIT.unreachable, "The engine closed the stream");
  let registered = false;
  try {
    for await (const { event, data } of readSse(response.body)) {
      const frame = { event, data: JSON.parse(data) } as CityFrame;
      // An engine without the city view ignores `view` and sends its attention snapshot.
      if (!registered && frame.event !== "registry") {
        throw new CliError(EXIT.failure, `This engine is too old for ${reader}; update the engine`);
      }
      registered = true;
      yield frame;
    }
  } finally {
    // Left open, the connection would keep the process alive after the command ended.
    await response.body.cancel().catch(() => {});
  }
}
