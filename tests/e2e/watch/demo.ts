// `pnpm rehearse:watch` (M12.07): the whole live view on this computer, to look at. A real engine
// plays the Everyday minute over and over, the real publisher sends it to the real relay, two
// simulated rigs send their own, one of which falls silent, and a small front serves the page with
// the local sign-in. Ctrl-C ends everything it started and removes its folders.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { startFront } from "./front.ts";
import { playOn } from "./lib/play.ts";
import { RIG, SIM_A, SIM_B, stage } from "./lib/stage.ts";

/** How long the second simulated rig talks before it falls silent. */
const SILENT_AFTER_MS = 20_000;

export async function startDemo(page: string, say: (line: string) => void, minutes = 60) {
  if (!existsSync(join(page, "index.html"))) {
    throw new Error(`No index.html in ${page}: build the watch page first, or name another folder`);
  }
  let front: Awaited<ReturnType<typeof startFront>> | undefined;
  const s = await stage({
    through: async (relay, signing) => {
      front = await startFront({
        relayPort: () => relay.port,
        signIn: () => signing.token(),
        page,
      });
      return front.url;
    },
  });
  s.stack.add(() => front?.close());
  const stop = new AbortController();
  let playing: Promise<unknown> = Promise.resolve();
  try {
    const url = front?.url as string;
    // Every rig comes in through the front, as they would through the real one.
    const others = await s.others(() => url);
    await s.on();
    const silence = setTimeout(() => others.b.silence(), SILENT_AFTER_MS);
    s.stack.add(() => clearTimeout(silence));
    playing = playOn(s, minutes, { signal: stop.signal }).catch((error: unknown) => {
      if (!stop.signal.aborted) say(`The moment stopped playing: ${(error as Error).message}`);
    });
    say("");
    say("Everything here is invented: no project, session or computer of yours is read or shown.");
    say(`Rigs: ${RIG} (a real engine and publisher), ${SIM_A} and ${SIM_B} (simulated).`);
    say(`${SIM_B} falls silent after ${SILENT_AFTER_MS / 1000} s and is offline 45 s later.`);
    say("");
    say(`  ${url}/`);
    say("");
    say("Ctrl-C ends it all.");
    return {
      url,
      stage: s,
      async close(): Promise<void> {
        stop.abort();
        await playing;
        await s.close();
      },
    };
  } catch (error) {
    stop.abort();
    await s.close();
    throw error;
  }
}

export async function demonstrate(page: string): Promise<void> {
  const stopped = new Promise<void>((resolve) => {
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, resolve);
  });
  const demo = await startDemo(page, (line) => console.log(line));
  await stopped;
  console.log("\nEnding.");
  await demo.close();
}
