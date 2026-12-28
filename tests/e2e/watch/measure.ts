// The figures for the paper at G10 (M12.07): `pnpm rehearse:watch --measure` counts one real minute
// of Quiet, Everyday and Busy, the time from an event to the view, and the sizes of states.
// `pnpm rehearse:watch --memory` runs Busy for ten minutes and watches the relay's memory.

import { readFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import type { MomentName } from "../../../fixtures/moments/index.ts";
import {
  encodeWatchState,
  WATCH_MAX_AGENTS,
  WATCH_MAX_BYTES,
  WATCH_MAX_PROJECTS,
  type WatchState,
  type WatchView,
} from "../../../packages/protocol/src/watch.ts";
import { settled } from "./lib/audit.ts";
import { playMinute, playOn } from "./lib/play.ts";
import { until } from "./lib/proc.ts";
import { rigIn } from "./lib/relay.ts";
import { put } from "./lib/rigs.ts";
import { RIG, stage } from "./lib/stage.ts";
import { CANARIES, hexId } from "./lib/world.ts";

const MINUTES_A_DAY = 1_440;
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};
const round = (n: number) => Math.round(n);
const kib = (bytes: number) => `${(bytes / 1024).toFixed(1)} KiB`;
const mib = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`;

async function sharing(moment: MomentName) {
  const s = await stage({ moment });
  try {
    await s.on();
    const viewer = await s.look();
    await s.others();
    await s.sending();
    await settled(s);
    return { s, viewer };
  } catch (error) {
    await s.close();
    throw error;
  }
}

/** One minute at real speed: what the rig sent and got back, and what one viewer was sent. */
async function minute(name: MomentName) {
  const { s, viewer } = await sharing(name);
  try {
    const from = performance.now();
    await playMinute(s);
    const to = performance.now();
    const sent = s.record.requests.filter((r) => r.at >= from && r.at < to);
    const sizes = sent.filter((r) => r.method === "PUT").map((r) => Buffer.byteLength(r.body));
    const seen = viewer.views.filter((view) => view.at >= from && view.at < to);
    return {
      name,
      requests: sent.length,
      up: sent.reduce((sum, r) => sum + r.bytes, 0),
      down: s.record.answeredBytes(from, to),
      sizes,
      views: seen.length,
      viewBytes: seen.reduce((sum, view) => sum + view.bytes, 0),
    };
  } finally {
    await s.close();
  }
}

/** The largest state the contract allows: every bound at once and the widest names. */
function largestState(): string {
  // 24 characters of four code points and 16 bytes each: a letter and three marks.
  const name = "\u{10000}\u{1d17b}\u{1d17b}\u{1d17b}".repeat(24);
  const state: WatchState = {
    sessionName: name,
    more: true,
    projects: Array.from({ length: WATCH_MAX_PROJECTS }, (_, p) => ({
      id: hexId(p),
      name,
      more: true as const,
      agents: Array.from(
        { length: Math.floor(WATCH_MAX_AGENTS / WATCH_MAX_PROJECTS) + (p < 8 ? 1 : 0) },
        (_, a) => ({
          id: hexId(1000 * p + a),
          kind: "unknown" as const,
          activity: "needs_you" as const,
          start: "2026-12-28T00:00Z",
          needsSince: "2026-12-28T00:00:00Z",
          possibly: true as const,
        }),
      ),
    })),
  };
  return encodeWatchState(state);
}

/** At least 40 changes, one at a time, each timed from the request to the engine to the view. */
async function latency(times = 40) {
  const { s, viewer } = await sharing("everyday");
  try {
    const root = s.show.projects[0]?.root as string;
    const toggle = (n: number) =>
      s.engine.hook("claude-code", {
        session_id: `${CANARIES.sessionId}-latency`,
        cwd: root,
        hook_event_name: "PreToolUse",
        tool_use_id: `${CANARIES.callId}-latency-${n}`,
        tool_name: n % 2 === 0 ? "Edit" : "Read",
        tool_input: { file_path: `${root}/a.ts` },
      });
    /** The rig's state in a view, as text, so that a change of it can be told. */
    const stateIn = (view: WatchView | undefined): string => {
      const rig = view === undefined ? undefined : rigIn(view, RIG);
      return JSON.stringify(rig?.online ? rig.state : undefined);
    };
    await toggle(-1);
    await sleep(1_000);
    const took: number[] = [];
    for (let n = 0; n < times; n++) {
      // Spread over the publisher's quarter-second grid.
      await sleep(400 + Math.random() * 500);
      const before = stateIn(viewer.latest());
      const from = performance.now();
      const index = viewer.views.length;
      await toggle(n);
      const seen = await viewer.next(
        "the change in the view",
        (view) => stateIn(view) !== before,
        index,
      );
      took.push(seen.at - from);
    }
    return { n: took.length, median: median(took), slowest: Math.max(...took) };
  } finally {
    await s.close();
  }
}

async function minutes(): Promise<void> {
  const load = loadavg()[0]?.toFixed(1);
  const all = await Promise.all((["quiet", "everyday", "busy"] as const).map(minute));
  const timing = await latency();
  const largest = largestState();
  const s = await stage({ populate: false });
  let answer = 0;
  try {
    const key = await s.relay.add("Largest");
    answer = await put(s.relay.url, key, largest);
  } finally {
    await s.close();
  }

  console.log(
    `\nOne minute counted on the wire for each moment, times ${MINUTES_A_DAY} for a day.`,
  );
  console.log(`Bytes are HTTP on the wire, headers included; TCP and TLS come on top.`);
  console.log(`Load at the start ${load} on ${cpus().length} CPUs.\n`);
  console.log(
    "| Minute | requests/min | requests/day | sent/min | answered/min | sent + answered/day | views/min to one viewer | view bytes/min | state median / largest |",
  );
  console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const m of all) {
    console.log(
      `| ${m.name} | ${m.requests} | ${m.requests * MINUTES_A_DAY} | ${kib(m.up)} | ${kib(m.down)} | ${mib((m.up + m.down) * MINUTES_A_DAY)} | ${m.views} | ${kib(m.viewBytes)} | ${median(m.sizes)} / ${Math.max(...m.sizes, 0)} B |`,
    );
  }
  console.log(
    "\nThe floor, one state every 15 s when nothing changes: 4 requests a minute, 5,760 a day.",
  );
  console.log(
    `Event to view, ${timing.n} times: median ${round(timing.median)} ms, slowest ${round(timing.slowest)} ms (from the request to the engine to the viewer on this computer).`,
  );
  console.log(
    `Largest state the contract allows: ${Buffer.byteLength(largest)} B of ${WATCH_MAX_BYTES} B; the relay answered ${answer}.`,
  );
}

const rss = (pid: number): number =>
  Number(/VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0) * 1024;

async function memory(length = 10): Promise<void> {
  const { s, viewer } = await sharing("busy");
  try {
    const pid = s.relay.proc().child.pid as number;
    const samples: { at: number; bytes: number }[] = [];
    const from = performance.now();
    const sample = () => samples.push({ at: performance.now() - from, bytes: rss(pid) });
    sample();
    const timer = setInterval(sample, 5_000);
    let current = viewer;
    // A view ends after ten minutes at the latest: the next one comes back, as the page does.
    const again = setInterval(() => {
      if (current.ended())
        void s.look().then((next) => {
          current = next;
        });
    }, 1_000);
    try {
      await playOn(s, length);
      sample();
    } finally {
      clearInterval(timer);
      clearInterval(again);
    }
    await until("a last view", () => current.views.length > 0);
    const first = samples[0]?.bytes ?? 0;
    const last = samples.at(-1)?.bytes ?? 0;
    const after1 = samples.find((one) => one.at >= 60_000)?.bytes ?? 0;
    console.log(
      `\nRelay resident memory with ${length} minutes of Busy at real speed, three rigs and one viewer (VmRSS every 5 s, ${samples.length} samples):`,
    );
    console.log(
      `start ${mib(first)}, after 1 min ${mib(after1)}, after ${length} min ${mib(last)}, largest ${mib(Math.max(...samples.map((one) => one.bytes)))}.`,
    );
    console.log(
      `The rig sent ${s.record.requests.length} requests in ${((performance.now() - from) / 60_000).toFixed(1)} min.`,
    );
  } finally {
    await s.close();
  }
}

export async function measure(what: "minutes" | "memory"): Promise<void> {
  await (what === "memory" ? memory() : minutes());
}
