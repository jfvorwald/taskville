// How a command that keeps reading reaches the engine: `events follow --all` and the watch
// publisher (`watch/`) share it.

import { Agent, request } from "node:http";
import { Readable } from "node:stream";
import type { CityFrame } from "@taskville/protocol";
import { EngineClient, readToken } from "./client.ts";
import { discoverUrl, type Io } from "./context.ts";
import { CliError, EXIT } from "./errors.ts";
import { readSse } from "./sse.ts";

/** Whether a process is alive and this user's: another user's answers EPERM. */
function ownPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A loopback engine's origin, with `localhost` as `127.0.0.1`. */
function engineOrigin(url: string): string {
  const parsed = new URL(url);
  if (parsed.hostname === "localhost") parsed.hostname = "127.0.0.1";
  return parsed.origin;
}

/**
 * A client under the live engine rule of the hook shim (apps/cli/docs/hooks-security.md): every
 * request carries the CLI token, so none is sent unless `<home>/engine.json` records a running
 * engine at this address. Such a reader keeps asking for as long as it runs, and the engine can
 * end and its port be taken meanwhile.
 */
export class LiveEngineClient extends EngineClient {
  readonly #io: Pick<Io, "isAlive">;
  readonly #home: string;

  constructor(options: {
    url: string;
    home: string;
    signal?: AbortSignal | undefined;
    isAlive?: Io["isAlive"];
  }) {
    super({
      url: engineOrigin(options.url),
      token: readToken(options.home),
      signal: options.signal,
    });
    this.#io = { isAlive: options.isAlive };
    this.#home = options.home;
  }

  override async send(...args: Parameters<EngineClient["send"]>): Promise<Response> {
    const io = { isAlive: this.#io.isAlive ?? ownPidAlive } as Io;
    const recorded = discoverUrl(io, this.#home);
    if (recorded === undefined || engineOrigin(recorded) !== this.base) {
      throw new CliError(
        EXIT.unreachable,
        `No running engine is recorded at ${this.base}; is \`taskville start\` running?`,
      );
    }
    return super.send(...args);
  }

  /** Past any proxy that the environment names, which would be given the token (`NODE_USE_ENV_PROXY`). */
  protected override fetch(url: string, init: RequestInit): Promise<Response> {
    const options = {
      method: init.method ?? "GET",
      headers: init.headers as Record<string, string>,
      agent: new Agent(), // The global one follows the environment.
      ...(init.signal == null ? {} : { signal: init.signal }),
    };
    return new Promise((resolve, reject) => {
      const sent = request(url, options, (incoming) => {
        const body = Readable.toWeb(incoming) as unknown as ReadableStream<Uint8Array>;
        const { statusCode: status = 502, statusMessage: statusText = "" } = incoming;
        resolve(new Response(body, { status, statusText }));
      });
      sent.on("error", reject);
      sent.end();
    });
  }
}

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
