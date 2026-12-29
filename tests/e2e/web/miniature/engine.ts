// A throwaway engine per moment: the e2e engine the web specs use (apps/web/e2e/engine.ts, the
// same composition as `taskville serve --headless` over the built client), as a child process with
// its own port and its own temporary home.

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WEB = fileURLToPath(new URL("../../../../apps/web", import.meta.url));
const CLOCK = new URL("./clock-engine.ts", import.meta.url).href;

export interface Engine {
  url: string;
  home: string;
  /** Every single-use pairing code the engine issued, by name. */
  codes: Record<string, string>;
  cliToken: string;
  bridgeToken: string;
  stop(): Promise<void>;
}

const freePort = (): Promise<number> =>
  new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => done(typeof address === "object" && address ? address.port : 0));
    });
  });

/**
 * `spec` is the engine's E2E_SPEC: whose pairing codes it issues last, so that they survive. With
 * `shift`, the engine's wall clock is that many ms from this machine's (clock.ts).
 */
export async function startEngine(
  spec = "miniature",
  shift?: number,
  taken?: number,
): Promise<Engine> {
  const port = taken ?? (await freePort());
  // Whole: the engine runs in another folder, where a relative one would name another place.
  const folder = mkdtempSync(join(resolve(tmpdir()), "taskville-miniature-"));
  const codesFile = join(folder, "codes.json");
  const clock = shift === undefined ? [] : ["--import", CLOCK];
  const child = spawn(process.execPath, [...clock, "e2e/engine.ts"], {
    cwd: WEB,
    env: {
      PATH: process.env.PATH ?? "",
      // The engine's home goes into this folder, so that it goes with it, started or not.
      TMPDIR: folder,
      E2E_PORT: String(port),
      E2E_SPEC: spec,
      E2E_CODES_FILE: codesFile,
      ...(shift === undefined ? {} : { SHIFT_MS: String(shift) }),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let errors = "";
  child.stderr.on("data", (chunk: Buffer) => {
    errors = (errors + chunk.toString("utf8")).slice(-4000);
  });
  const exited = new Promise<void>((done) => child.once("exit", () => done()));
  const stop = async () => {
    // One that was never spawned has no exit to wait for.
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await exited;
    }
    rmSync(folder, { recursive: true, force: true });
  };
  const listening = new Promise<void>((done, fail) => {
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
      if (out.includes("listening")) done();
    });
    child.once("exit", (code) => fail(new Error(`engine exited ${code}:\n${errors}`)));
    child.on("error", fail);
  });
  try {
    await listening;
    const { home, ...codes } = JSON.parse(readFileSync(codesFile, "utf8")) as Record<
      string,
      string
    >;
    if (home === undefined) throw new Error("the engine wrote no home");
    const token = (name: string) => readFileSync(join(home, name), "utf8").trim();
    return {
      url: `http://127.0.0.1:${port}`,
      home,
      codes,
      cliToken: token("token"),
      bridgeToken: token("bridge-token"),
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

/**
 * Runs `setUp`. What it hands to `onStop` is stopped by `stop`, newest first and each even when
 * another fails; a setup that fails has all of it stopped at once.
 */
export async function started<T>(
  setUp: (onStop: (undo: () => unknown) => void) => Promise<T>,
): Promise<T & { stop(): Promise<void> }> {
  const undos: (() => unknown)[] = [];
  const stop = async () => {
    const failed: unknown[] = [];
    for (const undo of undos.splice(0).reverse()) {
      try {
        await undo();
      } catch (error) {
        failed.push(error);
      }
    }
    if (failed.length > 0) throw new AggregateError(failed, "not everything was stopped");
  };
  try {
    return { ...(await setUp((undo) => undos.push(undo))), stop };
  } catch (error) {
    await stop().catch(() => {});
    throw error;
  }
}

/** Exchanges a one-time code, as the page does. */
export async function pair(engine: Engine, code: string): Promise<number> {
  const response = await fetch(`${engine.url}/v1/pairing`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: engine.url },
    body: JSON.stringify({ code }),
  });
  await response.body?.cancel();
  return response.status;
}

/** Pairs once and gives back the session, for every page of one engine to share. */
export async function sessionOf(engine: Engine): Promise<string> {
  const response = await fetch(`${engine.url}/v1/pairing`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: engine.url },
    body: JSON.stringify({ code: engine.codes.miniature }),
  });
  const { session } = (await response.json()) as { session?: string };
  if (!session) throw new Error(`pairing: ${response.status}`);
  return session;
}
