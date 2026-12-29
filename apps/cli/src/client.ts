// The engine client: every request carries the CLI token from `<home>/token`
// (contracts/http-api.md). HTTP failures become exit codes (contracts/cli.md).
//
// Every command sends through it, so one rule holds for all of them (decision #612): the token goes
// only to the live engine recorded in `<home>/engine.json`, and only on a connection on which that
// engine proved that it holds the record's key. With none, nothing is sent.

import { readFileSync } from "node:fs";
import type { Agent } from "node:http";
import { join } from "node:path";
import type { Io } from "./context.ts";
import { CliError, EXIT } from "./errors.ts";
import {
  asResponse,
  ConnectionGone,
  direct,
  type EngineRecord,
  oneConnection,
  processRuns,
  proves,
  RUNTIME_FILE,
  readRecord,
  silent,
} from "./runtime-info.ts";

export const DEFAULT_URL = "http://127.0.0.1:4807";

/** This computer's own token file is of no use: nothing was sent, so no engine refused anything. */
export class NoToken extends CliError {
  /** What helps, as `doctor` puts it after `fix:`. */
  readonly fix: string;

  constructor(why: string, fix: string) {
    super(EXIT.auth, why);
    this.fix = fix;
  }
}

/** Reads the token without creating it: only `taskville start` creates the home. */
export function readToken(home: string): string {
  const path = join(home, "token");
  let token: string;
  try {
    token = readFileSync(path, "utf8").trim();
  } catch {
    // A running engine writes no new one: `start` would only find it.
    throw new NoToken(
      `No token at ${path}; start the engine with \`taskville start\` (or pass --home)`,
      "stop the running engine, then taskville start",
    );
  }
  if (token === "") {
    throw new NoToken(
      `The token file ${path} is empty`,
      "delete that file, stop the running engine, then taskville start",
    );
  }
  return token;
}

export interface ApiErrorBody {
  error?: { code?: string; message?: string };
}

/**
 * How long a proven connection is kept for the next request. The engine closes an idle one after a
 * few seconds, and a request must not meet that.
 */
const KEPT_MS = 2_000;

/** A connection on which the engine of `key` proved itself, free for the next request. */
interface Proven {
  connection: Agent;
  key: string;
  since: number;
  /** Closes it once it has waited too long to be used again. */
  idle?: NodeJS.Timeout;
}

/** How the person named an address, to say what to take back. */
export type AskedBy = "--url" | "TASKVILLE_URL";

/** The address the person named is not the recorded engine's. */
export class OtherAddress extends CliError {
  /** What helps, as `doctor` puts it after `fix:`. */
  readonly fix: string;

  constructor(why: string, askedBy: AskedBy) {
    const [did, fix] =
      askedBy === "--url"
        ? ["leave out `--url`", "leave out --url"]
        : ["unset `TASKVILLE_URL`", "unset TASKVILLE_URL"];
    super(EXIT.unreachable, `${why}, so nothing was sent; ${did}`);
    this.fix = fix;
  }
}

export class EngineClient {
  /** The engine's origin, with `localhost` as `127.0.0.1`. */
  readonly base: string;
  readonly #home: string;
  readonly #signal: AbortSignal | undefined;
  readonly #io: Pick<Io, "isAlive" | "checkWindows">;
  readonly #askedBy: AskedBy | undefined;
  #token: string | undefined;
  #free: Proven | undefined;

  constructor(options: {
    url: string;
    home: string;
    signal?: AbortSignal | undefined;
    io?: Pick<Io, "isAlive" | "checkWindows">;
    /** What named `url`, where the person did: said where that is not the recorded engine. */
    askedBy?: AskedBy | undefined;
  }) {
    const url = new URL(options.url);
    if (url.hostname === "localhost") url.hostname = "127.0.0.1";
    this.base = url.origin;
    this.#home = options.home;
    this.#signal = options.signal;
    this.#io = options.io ?? {};
    this.#askedBy = options.askedBy;
  }

  /** Throws why nothing would be sent, as far as the record alone tells. Nothing is asked. */
  check(): void {
    this.#recorded();
  }

  /** Sends a request; returns the response for 2xx and throws a CliError otherwise. */
  async send(
    method: string,
    path: string,
    body?: unknown,
    accept = "application/json",
  ): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetch(`${this.base}${path}`, {
        method,
        headers: {
          Accept: accept,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(this.#signal === undefined ? {} : { signal: this.#signal }),
      });
    } catch (error) {
      if (error instanceof CliError || (error as Error).name === "AbortError") throw error;
      throw new CliError(
        EXIT.unreachable,
        `Engine unreachable at ${this.base}; is \`taskville start\` running?`,
      );
    }
    if (response.ok) return response;
    const payload = (await response.json().catch(() => ({}))) as ApiErrorBody;
    const code = payload.error?.code ?? `http_${response.status}`;
    const message = payload.error?.message ?? response.statusText;
    if (response.status === 401 || response.status === 403) {
      throw new CliError(EXIT.auth, `Not authorized (${code}): ${message}`);
    }
    if (code === "unknown_project" || code === "project_exists") {
      throw new CliError(EXIT.notFound, message);
    }
    throw new CliError(EXIT.failure, `Engine error ${response.status} (${code}): ${message}`);
  }

  /** Sends one request with the token, to the recorded engine once it has proven itself. */
  protected async fetch(url: string, init: RequestInit): Promise<Response> {
    // Looked at before each request: an engine can end, and its port be taken, while a command runs.
    const record = this.#recorded();
    const free = this.#free;
    this.#free = undefined;
    clearTimeout(free?.idle);
    if (free?.key === record.proof && performance.now() - free.since < KEPT_MS) {
      try {
        return await this.#sendOn(free, url, init);
      } catch (error) {
        // Closed since: nothing left, so the engine is asked again on a new one.
        if (!(error instanceof ConnectionGone)) throw error;
      }
    }
    free?.connection.destroy();
    return this.#sendOn(await this.#prove(record), url, init);
  }

  /** The live engine of the record at this address, or why nothing is sent. */
  #recorded(): EngineRecord & { proof: string } {
    const record = readRecord(this.#home, undefined, this.#io.checkWindows);
    if (record !== undefined && "refused" in record) {
      throw new CliError(EXIT.failure, record.refused);
    }
    const nothing = (why: string) =>
      new CliError(
        EXIT.unreachable,
        `${why}, so nothing was sent; start it with \`taskville start\``,
      );
    const file = join(this.#home, RUNTIME_FILE);
    if (record === undefined || !(this.#io.isAlive ?? processRuns)(record.pid)) {
      throw nothing(`No running engine is recorded in ${this.#home}`);
    }
    if (record.origin !== this.base) {
      const why = `The engine recorded in ${file} is at ${record.origin}, not at ${this.base}`;
      if (this.#askedBy === undefined) throw nothing(why);
      // `start` would only say that it runs.
      throw new OtherAddress(why, this.#askedBy);
    }
    const { proof } = record;
    if (proof === undefined) {
      // `start` alone would find it running, and leave it. Only the number was looked at.
      throw new CliError(
        EXIT.unreachable,
        `The record in ${file} holds no usable proof, so nothing was sent; the engine may be from an older Taskville: if process ${record.pid} is Taskville's engine, end it; then run \`taskville start\``,
      );
    }
    return { ...record, proof };
  }

  /** A new connection to the record's engine, on which it has proven itself. */
  async #prove(record: EngineRecord & { proof: string }): Promise<Proven> {
    let connection!: Agent;
    const answer = await proves(record, () => (connection = oneConnection()), this.#signal);
    if (this.#signal?.aborted) connection?.destroy();
    this.#signal?.throwIfAborted();
    if (answer === "proved") return { connection, key: record.proof, since: performance.now() };
    throw new CliError(
      EXIT.unreachable,
      answer === "no answer"
        ? silent(this.#home, record.pid)
        : `Engine unreachable at ${this.base}: nothing there proved to be the engine recorded in ${join(this.#home, RUNTIME_FILE)}, so nothing was sent; start it with \`taskville start\``,
    );
  }

  async #sendOn(on: Proven, url: string, init: RequestInit): Promise<Response> {
    try {
      this.#token ??= readToken(this.#home);
    } catch (error) {
      on.connection.destroy();
      throw error;
    }
    const headers = init.headers as Record<string, string>;
    const incoming = await direct(
      url,
      {
        method: init.method ?? "GET",
        headers: { ...headers, Authorization: `Bearer ${this.#token}` },
        ...(typeof init.body === "string" ? { body: init.body } : {}),
        ...(init.signal == null ? {} : { signal: init.signal }),
      },
      on.connection,
    );
    // Read to its end, the connection is free again. A stream holds it for as long as it lasts.
    incoming.on("end", () => {
      const idle = setTimeout(() => on.connection.destroy(), KEPT_MS).unref();
      this.#free = { ...on, since: performance.now(), idle };
    });
    return asResponse(incoming);
  }

  async json<T>(method: string, path: string, body?: unknown): Promise<T> {
    return (await (await this.send(method, path, body)).json()) as T;
  }
}

/** Raised by `events follow` and similar when the user interrupts. */
export const isAbort = (error: unknown): boolean =>
  (error as { name?: string } | null)?.name === "AbortError";
