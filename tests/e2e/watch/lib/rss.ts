// A process's resident memory while something runs, read from /proc: Linux only.

import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

export interface Sample {
  at: number;
  bytes: number;
}

/** VmRSS in bytes, or nothing where the process is gone. */
function resident(pid: number): number | undefined {
  try {
    const kb = /VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1];
    return kb === undefined ? undefined : Number(kb) * 1024;
  } catch {
    return undefined;
  }
}

/**
 * Runs `work` and meanwhile reads the memory of `pid` every `everyMs`, once more at the end. Fails,
 * and tells the work to stop, as soon as the process is gone.
 */
export async function sampled<T>(
  pid: number,
  everyMs: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<{ value: T; samples: Sample[] }> {
  const stop = new AbortController();
  const from = performance.now();
  const samples: Sample[] = [];
  const reading = async () => {
    for (;;) {
      const bytes = resident(pid);
      if (bytes === undefined) {
        stop.abort();
        throw new Error("The relay ended during the run");
      }
      samples.push({ at: performance.now() - from, bytes });
      if (stop.signal.aborted) return;
      await sleep(everyMs, undefined, { signal: stop.signal }).catch(() => {});
    }
  };
  const [value] = await Promise.all([work(stop.signal).finally(() => stop.abort()), reading()]);
  return { value, samples };
}
