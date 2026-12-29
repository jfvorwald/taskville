// M12.07: a permission request to the engine while it shares. With no window open it goes back to
// the terminal at once, also while a state is on its way to the relay. With a paired window open it
// is held for that window as without sharing, so the first is not a request that is never held.

import { createHmac } from "node:crypto";
import { request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { idSecret } from "../../../apps/cli/src/watch/secrets.ts";
import type { WatchView } from "../../../packages/protocol/src/watch.ts";
import { until } from "./lib/proc.ts";
import { rigIn } from "./lib/relay.ts";
import { RIG, type Stage, stage } from "./lib/stage.ts";
import { CANARIES } from "./lib/world.ts";

/** A held request waits 90 s; "at once" is far under this. */
const AT_ONCE_MS = 2_000;
const TIMES = 20;

let s: Stage;

beforeAll(async () => {
  s = await stage();
  await s.on();
  await s.sending();
}, 60_000);

afterAll(async () => {
  await s?.close();
});

const sessionId = (n: number | string) => `${CANARIES.sessionId}-perm-${n}`;
const payload = (n: number | string) => ({
  session_id: sessionId(n),
  transcript_path: "/synthetic/transcripts/perm.jsonl",
  cwd: s.show.projects[0]?.root,
  prompt_id: `prompt-${n}`,
  permission_mode: "default",
  hook_event_name: "PermissionRequest",
  tool_name: "Bash",
  tool_input: { command: "touch synthetic-marker.txt", description: "Make a marker" },
  permission_suggestions: [],
});

/** Whether each recorded request of the first project could be answered by somebody. */
async function answerable(): Promise<Map<string, boolean>> {
  const { state } = await s.engine.api<{
    state: { requests: Record<string, { agentId: string; answerable: boolean }> };
  }>("GET", `/v1/projects/${s.show.projects[0]?.id}/snapshot`);
  return new Map(Object.values(state.requests).map((r) => [r.agentId, r.answerable]));
}

/** An ID as the publisher sends it, made from the rig's own secret. */
function watchId(...parts: string[]): string {
  const hash = createHmac("sha256", idSecret(s.engine.home)).update(JSON.stringify(parts));
  return hash.digest().subarray(0, 8).toString("hex");
}

/** A change of what the engine holds, so that a state is due: each one differs from the last. */
const change = (n: number) =>
  s.engine.hook("claude-code", {
    session_id: `${CANARIES.sessionId}-change`,
    cwd: s.show.projects[1]?.root,
    hook_event_name: "PreToolUse",
    tool_use_id: `${CANARIES.callId}-change-${n}`,
    tool_name: Math.floor(n / 2) % 2 === 0 ? "Edit" : "Read",
    tool_input: { file_path: `${s.show.projects[1]?.root}/a.ts` },
  });

describe("a permission request while the publisher runs and no window is open", () => {
  it(`goes to the terminal at once, ${TIMES} times, half of them during a send`, async () => {
    const times: { ms: number; sending: boolean }[] = [];
    let answers = 0;
    for (let n = 0; n < TIMES; n++) {
      const sending = n % 2 === 1;
      if (sending) {
        const before = s.record.states().length;
        const down = s.record.answeredBytes();
        s.record.hold();
        await change(n);
        await until("a send under way", () => s.record.states().length > before, 20_000, 5);
        // Its answer is held: nothing has come back to the publisher.
        expect(s.record.answeredBytes()).toBe(down);
      }
      const from = performance.now();
      const answer = await s.engine.permission(payload(n), AbortSignal.timeout(10_000));
      const text = await answer.text();
      times.push({ ms: performance.now() - from, sending });
      if (sending) s.record.release();
      expect(answer.status).toBe(200);
      expect(text).not.toContain("decision");
      answers++;
      await sleep(150);
    }
    expect(answers).toBe(TIMES);
    // A held answer is let go again and taken: the relay was never one that did not answer.
    expect(s.publisher().all()).not.toContain("The relay does not answer");
    const sorted = times.map((one) => one.ms).sort((a, b) => a - b);
    console.log(
      `permission to the terminal, ${TIMES} times: median ${sorted[TIMES / 2]?.toFixed(1)} ms, slowest ${sorted.at(-1)?.toFixed(1)} ms, during a send slowest ${Math.max(...times.filter((one) => one.sending).map((one) => one.ms)).toFixed(1)} ms`,
    );
    expect(sorted.at(-1)).toBeLessThan(AT_ONCE_MS);
    const recorded = await answerable();
    for (let n = 0; n < TIMES; n++) {
      expect(recorded.get(`claude-code:${sessionId(n)}`)).toBe(false);
    }
    // And the watch says that somebody is asked.
    await until("needs_you", () => s.record.states().at(-1)?.body.includes('"needs_you"'));
  });
});

describe("a permission request with a paired window open", () => {
  it("is held for that window, as before", async () => {
    const session = await s.engine.pair();
    let frames = "";
    const window = request(
      `${s.engine.url}/v1/attention/events?view=city`,
      { headers: { "x-taskville-session": session, origin: s.engine.url } },
      (res) => res.on("data", (chunk) => (frames += chunk)),
    );
    window.end();
    s.stack.add(() => window.destroy());
    await until("the window's first frame", () => frames.includes("event: registry"));

    /** How the watch names the held request's agent, and what it says of it now. */
    const agent = watchId(
      "agent",
      s.show.projects[0]?.id as string,
      `claude-code:${sessionId("held")}`,
    );
    const rig = await s.look();
    const shownAs = (view: WatchView | undefined): string | undefined => {
      const shown = view === undefined ? undefined : rigIn(view, RIG);
      if (shown?.online !== true) return undefined;
      return shown.state.projects.flatMap((p) => p.agents).find((a) => a.id === agent)?.activity;
    };
    await rig.next("the rig", (view) => rigIn(view, RIG)?.online === true);
    // Nothing of it before it asks: the word below is of this request and of no earlier one.
    expect(shownAs(rig.latest())).toBeUndefined();

    const release = new AbortController();
    let answered = false;
    const held = s.engine
      .permission(payload("held"), release.signal)
      .then(() => {
        answered = true;
      })
      .catch(() => {});
    await sleep(3_000);
    expect(answered).toBe(false);
    expect((await answerable()).get(`claude-code:${sessionId("held")}`)).toBe(true);
    // The watch shows that somebody is asked, and nothing of what: the rig has no way to answer.
    await rig.next("the held request", (view) => shownAs(view) === "needs_you");
    release.abort();
    await held;
    window.destroy();
  });
});
