// An engine of the app's own: `taskville start --no-open` under Electron's Node, as a utility
// process. Its output is read here and nowhere else: not stored, not shown, not passed on.
import { fileURLToPath } from "node:url";
import { utilityProcess } from "electron";
import { engineOver, failureSentence } from "../rules/engine.ts";
import { linkInOutput, type PairingLink } from "../rules/link.ts";

const CLI = fileURLToPath(new URL("../../../cli/src/main.ts", import.meta.url));
/** A first start of a checkout builds the web client before the engine listens. */
const START_LIMIT_MS = 180_000;
const STOP_LIMIT_MS = 5000;
const KEPT = 16 * 1024;

export interface OwnEngine {
  /** Its pairing link; nothing while it starts. */
  link: PairingLink | undefined;
  /** That link, or why there is none. */
  started: Promise<PairingLink>;
  /** Asks it to end, however far its start has got, and kills it where that takes too long. */
  stop(): Promise<void>;
}

export function startOwnEngine(args: string[], died: () => void): OwnEngine {
  const child = utilityProcess.fork(CLI, ["start", "--no-open", ...args], {
    stdio: ["ignore", "pipe", "pipe"],
    serviceName: "Taskville engine",
  });
  const { promise: started, resolve, reject } = Promise.withResolvers<PairingLink>();
  let printed = "";
  let complaints = "";
  let stopping = false;
  // At once, for an engine that has failed or does not end. Not `child.kill()`, which asks.
  const end = () => {
    if (child.pid !== undefined) process.kill(child.pid, "SIGKILL");
  };
  const limit = setTimeout(() => {
    reject(new Error("The engine gave no link in three minutes. Try again."));
    // Asked first: a build it has going ends with it only so.
    void stop();
  }, START_LIMIT_MS);
  const exited = new Promise<void>((done) => {
    child.once("exit", (code) => {
      clearTimeout(limit);
      done();
      // The pipes may still hold the last lines when the process is gone.
      setTimeout(() => {
        if (engine.link === undefined) reject(new Error(failureSentence(complaints, code)));
        else if (!stopping) died();
      }, 100);
    });
  });
  const ask = async () => {
    stopping = true;
    clearTimeout(limit);
    // Asked on the port that only this process holds, and killed where it does not end in time.
    // Not by `child.kill()`: on Windows that ends it at once, with nothing written down. What is
    // sent before the engine listens, or before its process is there, waits for it.
    child.postMessage("stop");
    let slow: NodeJS.Timeout | undefined;
    await Promise.race([
      exited,
      new Promise<void>((done) => {
        slow = setTimeout(() => {
          end();
          done();
        }, STOP_LIMIT_MS);
      }),
    ]);
    clearTimeout(slow);
  };
  let asked: Promise<void> | undefined;
  const stop = () => {
    asked ??= ask();
    return asked;
  };
  const engine: OwnEngine = { link: undefined, started, stop };
  const endIfOver = () => {
    if (engineOver(printed, complaints)) end();
  };
  child.stdout?.on("data", (chunk) => {
    printed = (printed + chunk).slice(-KEPT);
    endIfOver();
    if (engine.link !== undefined) return;
    const link = linkInOutput(printed);
    if (link === undefined) return;
    printed = "";
    clearTimeout(limit);
    engine.link = link;
    resolve(link);
  });
  child.stderr?.on("data", (chunk) => {
    complaints = (complaints + chunk).slice(-KEPT);
    endIfOver();
  });
  return engine;
}
