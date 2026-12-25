import { readFileSync } from "node:fs";
import { Agent, request } from "node:http";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type CityFrame,
  type EventBatchResponse,
  type IngestResult,
  MAX_BATCH_BYTES,
  type StoredEnvelope,
} from "@taskville/protocol";
import { EngineClient, isAbort, readToken } from "../client.ts";
import type { Context, Io } from "../context.ts";
import { discoverUrl, parseCommand, printJson, required } from "../context.ts";
import { CliError, EXIT } from "../errors.ts";
import { batches, parseJsonl } from "../jsonl.ts";
import { readSse } from "../sse.ts";
import { visible } from "./doctor.ts";
import { fetchSnapshot } from "./status.ts";

const INGEST = "taskville events ingest --file <path.jsonl> [--json]";
const FOLLOW = "taskville events follow --project <id> [--after N] [--json]";
const FOLLOW_ALL = "taskville events follow --all [--json]";
const FOLLOW_USAGE = `${FOLLOW}\n       ${FOLLOW_ALL}`;
/**
 * Events asked of the read routes at once when `--all` reads what it missed. A page of the largest
 * events ingest accepts (`MAX_BATCH_BYTES`) still fits in one JavaScript string.
 */
const CATCH_UP_PAGE = 100;
/** The pause before `--all` opens a new stream after one ended. */
const RECONNECT_MS = 250;
/** contracts/cli.md: batches of 1,000; also kept under the engine's 5 MB body limit. */
const BATCH_EVENTS = 1_000;
const BATCH_BYTES = MAX_BATCH_BYTES - 64 * 1024;

export async function events(io: Io, args: string[]): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === "ingest") return ingest(io, rest);
  if (sub === "follow") return follow(io, rest);
  throw new CliError(
    EXIT.failure,
    `Unknown events command\nUsage: ${INGEST}\n       ${FOLLOW_USAGE}`,
  );
}

/** Rejections the CLI makes before sending: a line that is not JSON, or one too large to post. */
type LocalRejection = {
  status: "rejected";
  error: { code: "invalid_envelope" | "event_too_large"; message: string };
};
type LineResult = { line: number } & (IngestResult | LocalRejection);

async function ingest(io: Io, args: string[]): Promise<number> {
  const { values, context } = parseCommand(io, args, { file: { type: "string" } }, INGEST);
  const path = resolve(io.cwd, required(values, "file", INGEST));
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new CliError(EXIT.failure, `Cannot read ${path}: ${(error as Error).message}`);
  }
  const lines = parseJsonl(text);
  // A line that is not JSON is rejected here as invalid_envelope, as in fixtures/events.
  const results: LineResult[] = lines.flatMap((l) =>
    l.ok
      ? []
      : [
          {
            line: l.line,
            status: "rejected" as const,
            error: { code: "invalid_envelope" as const, message: `Not valid JSON: ${l.error}` },
          },
        ],
  );
  const valid: { line: number; value: unknown }[] = [];
  for (const l of lines) {
    if (!l.ok) continue;
    // An event that would not fit even a request of its own gets 413 and would stop the whole
    // file, so it is rejected here. Larger-than-budget events that do fit go alone in a batch.
    if (Buffer.byteLength(JSON.stringify({ events: [l.value] })) > MAX_BATCH_BYTES) {
      results.push({
        line: l.line,
        status: "rejected",
        error: {
          code: "event_too_large",
          message: `A request holding only this event is over ${MAX_BATCH_BYTES} bytes, the engine's limit`,
        },
      });
    } else valid.push({ line: l.line, value: l.value });
  }
  const client = valid.length === 0 ? undefined : context.client();
  for (const batch of batches(valid, BATCH_EVENTS, BATCH_BYTES)) {
    const response = await client?.json<EventBatchResponse>("POST", "/v1/events/batch", {
      events: batch.map((b) => b.value),
    });
    response?.results.forEach((result, i) => {
      results.push({ line: batch[i]?.line ?? 0, ...result });
    });
  }
  results.sort((a, b) => a.line - b.line);
  const counts = { accepted: 0, duplicate: 0, conflict: 0, rejected: 0 };
  for (const r of results) counts[r.status] += 1;
  if (context.json) {
    printJson(io, { file: path, ...counts, results });
  } else {
    io.stdout(
      `accepted ${counts.accepted} / duplicate ${counts.duplicate} / conflict ${counts.conflict} / rejected ${counts.rejected}\n`,
    );
    for (const r of results) {
      if (r.status === "rejected") {
        const where = "path" in r.error && r.error.path !== undefined ? ` at ${r.error.path}` : "";
        io.stdout(`line ${r.line}: ${r.error.code}${where} - ${r.error.message}\n`);
      } else if (r.status === "conflict") {
        io.stdout(`line ${r.line}: conflict with event ${r.existingEventId}\n`);
      }
    }
  }
  return counts.rejected + counts.conflict > 0 ? EXIT.rejected : EXIT.ok;
}

async function follow(io: Io, args: string[]): Promise<number> {
  const { values, context } = parseCommand(
    io,
    args,
    { project: { type: "string" }, after: { type: "string" }, all: { type: "boolean" } },
    FOLLOW_USAGE,
  );
  if (values.all === true) {
    if (values.project !== undefined || values.after !== undefined) {
      throw new CliError(
        EXIT.failure,
        `--all takes neither --project nor --after\nUsage: ${FOLLOW_USAGE}`,
      );
    }
    return followAll(io, context);
  }
  const projectId = required(values, "project", FOLLOW_USAGE);
  const client = context.client();
  const say = (text: string) => (context.json ? io.stderr(text) : io.stdout(text));
  try {
    let after: number;
    if (typeof values.after === "string") {
      if (!/^\d+$/.test(values.after))
        throw new CliError(EXIT.failure, `--after must be a whole number\nUsage: ${FOLLOW}`);
      after = Number(values.after);
      await fetchSnapshot(client, projectId); // exits 2 for an unknown project before streaming
    } else {
      after = (await fetchSnapshot(client, projectId)).cursor;
    }
    say(`Following ${projectId} after cursor ${after}\n`);
    for (;;) {
      const response = await client.send(
        "GET",
        `/v1/projects/${encodeURIComponent(projectId)}/events?after=${after}`,
        undefined,
        "text/event-stream",
      );
      if (response.body === null)
        throw new CliError(EXIT.unreachable, "The engine closed the stream");
      for await (const frame of readSse(response.body)) {
        if (frame.event === "event") {
          const envelope = JSON.parse(frame.data) as StoredEnvelope;
          after = envelope.ingestSequence;
          if (context.json) io.stdout(`${JSON.stringify(envelope)}\n`);
          else
            io.stdout(
              `${visible(`${envelope.ingestSequence} ${envelope.occurredAt} ${envelope.type}${envelope.agentId === undefined ? "" : ` ${envelope.agentId}`}`)}\n`,
            );
        } else if (frame.event === "resnapshot") {
          const reason = (JSON.parse(frame.data) as { reason?: string }).reason ?? "unknown";
          after = (await fetchSnapshot(client, projectId)).cursor;
          say(`resnapshot (${reason}): resuming from cursor ${after}\n`);
          break;
        }
      }
      // The stream ended (resnapshot or engine closing it): reconnect from the cursor.
    }
  } catch (error) {
    if (isAbort(error) || io.signal?.aborted) return EXIT.ok;
    throw error;
  }
}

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
 * engine at this address. `--all` keeps asking for as long as it runs, and the engine can end and
 * its port be taken meanwhile.
 */
class LiveEngineClient extends EngineClient {
  readonly #context: Context;

  constructor(context: Context) {
    super({
      url: engineOrigin(context.url),
      token: readToken(context.home),
      signal: context.io.signal,
    });
    this.#context = context;
  }

  override async send(...args: Parameters<EngineClient["send"]>): Promise<Response> {
    const { io, home } = this.#context;
    const recorded = discoverUrl({ ...io, isAlive: io.isAlive ?? ownPidAlive }, home);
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

/** A page of `GET /v1/timelines/:id/events`. */
interface EventsPage {
  events: StoredEnvelope[];
  nextCursor: string | null;
}

/**
 * Prints every project's events once, in order within each project. `#seen` holds, per project,
 * the sequence up to which events were printed or were there before following began.
 */
class CityPrinter {
  readonly #seen = new Map<string, number>();
  #started = false;
  readonly #client: EngineClient;
  readonly #io: Io;
  readonly #json: boolean;

  constructor(client: EngineClient, io: Io, json: boolean) {
    this.#client = client;
    this.#io = io;
    this.#json = json;
  }

  /** Resolves when stdout can take the next line, so a paused reader pauses the stream too. */
  async print(event: StoredEnvelope): Promise<void> {
    const { projectId, ingestSequence } = event;
    if (ingestSequence <= (this.#seen.get(projectId) ?? 0)) return;
    this.#seen.set(projectId, ingestSequence);
    const agent = event.agentId === undefined ? "" : ` ${event.agentId}`;
    this.#io.stdout(
      this.#json
        ? `${JSON.stringify(event)}\n`
        : `${visible(`${projectId} ${ingestSequence} ${event.occurredAt} ${event.type}${agent}`)}\n`,
    );
    await this.#io.drained?.();
  }

  /**
   * The first registry says where following begins. A later one follows a reconnect: whatever a
   * project gained meanwhile is read and printed, a project new since then from its start.
   */
  async registry(projects: readonly { id: string; head: number }[]): Promise<void> {
    if (!this.#started) {
      for (const { id, head } of projects) this.#seen.set(id, head);
      this.#started = true;
      this.#io.stderr(`Following ${projects.length} projects\n`);
      return;
    }
    for (const { id, head } of projects) {
      if (head < (this.#seen.get(id) ?? 0)) {
        // The engine's log is not the one that was printed (another database).
        this.#seen.set(id, head);
        this.#io.stderr(`${id}: the engine's log ends at ${head}; following from there\n`);
      } else await this.catchUp(id, head);
    }
  }

  /** Reads and prints one project's events up to `head` from the read routes, a page at a time. */
  async catchUp(projectId: string, head: number): Promise<void> {
    const from = (this.#seen.get(projectId) ?? 0) + 1;
    if (head < from) return;
    const path = `/v1/timelines/live:${encodeURIComponent(projectId)}/events?from=${from}&to=${head}&limit=${CATCH_UP_PAGE}`;
    let cursor: string | null = null;
    do {
      const page: EventsPage = await this.#client.json<EventsPage>(
        "GET",
        cursor === null ? path : `${path}&cursor=${encodeURIComponent(cursor)}`,
      );
      for (const event of page.events) await this.print(event);
      cursor = page.nextCursor;
    } while (cursor !== null);
  }
}

/** One city stream until it ends. Returns normally when a new one should be opened. */
async function readCity(client: EngineClient, io: Io, printer: CityPrinter): Promise<void> {
  const response = await client.send(
    "GET",
    "/v1/attention/events?view=city",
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
        throw new CliError(
          EXIT.failure,
          "This engine is too old for events follow --all; update the engine",
        );
      }
      registered = true;
      if (frame.event === "registry") await printer.registry(frame.data.projects);
      else if (frame.event === "event") await printer.print(frame.data);
      else if (frame.event === "project") await printer.catchUp(frame.data.id, frame.data.head);
      else if (frame.event === "resnapshot") {
        io.stderr(`resnapshot (${frame.data.reason}): reading what was missed\n`);
        if (frame.data.reason === "gap") {
          await printer.catchUp(frame.data.projectId, frame.data.head);
        }
      }
    }
  } finally {
    // Left open, the connection would keep the process alive after the command ended.
    await response.body.cancel().catch(() => {});
  }
}

async function followAll(io: Io, context: Context): Promise<number> {
  const client = new LiveEngineClient(context);
  const printer = new CityPrinter(client, io, context.json);
  try {
    for (;;) {
      try {
        await readCity(client, io, printer);
      } catch (error) {
        // An engine's answer ends the command; a dropped connection is opened again.
        if (error instanceof CliError || isAbort(error) || io.signal?.aborted) throw error;
      }
      io.stderr("The stream ended; reconnecting\n");
      await sleep(RECONNECT_MS, undefined, io.signal === undefined ? {} : { signal: io.signal });
    }
  } catch (error) {
    if (isAbort(error) || io.signal?.aborted) return EXIT.ok;
    throw error;
  }
}
