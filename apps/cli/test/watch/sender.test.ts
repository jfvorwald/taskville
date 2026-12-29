// M12.03 (#685): when the publisher sends. When the bytes changed, at most four times a second with
// the newest state winning, and every 15 seconds. Sends start on a fixed grid, so the time of one
// does not say when exactly something happened.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Answer, startSender } from "../../src/watch/sender.ts";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => {
  vi.useRealTimers();
});

/** A sender whose relay answers as `answers` says, one per send, then 204 ever after. */
function sending(
  answers: (Answer | undefined)[] = [],
  changeMs?: number,
  turnedAway?: (answer: Answer) => boolean,
) {
  const sends: { at: number; body: string }[] = [];
  const state: { body: string | undefined } = { body: "one" };
  const sender = startSender({
    source: () => state.body,
    send: async (body) => {
      sends.push({ at: Date.now(), body });
      return answers.length === 0 ? { status: 204 } : answers.shift();
    },
    answered: () => {},
    ...(changeMs === undefined ? {} : { changeMs }),
    ...(turnedAway === undefined ? {} : { turnedAway }),
  });
  return { sender, sends, state, times: () => sends.map((send) => send.at) };
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const failed: Answer = { status: 500 };

describe("when the publisher sends", () => {
  it("sends nothing while there is nothing whole to send", async () => {
    const run = sending();
    run.state.body = undefined;
    await pass(60_000);
    expect(run.sends).toEqual([]);
    run.state.body = "one";
    await pass(250);
    expect(run.sends).toEqual([{ at: 60_250, body: "one" }]);
  });

  it("sends unchanged bytes every 15 seconds and no more often", async () => {
    const run = sending();
    await pass(45_250);
    expect(run.times()).toEqual([250, 15_250, 30_250, 45_250]);
  });

  it("sends a change at the next quarter second, whenever it happened", async () => {
    const run = sending();
    await pass(1_000);
    for (const [after, expected] of [
      [1, 1_250],
      [200, 1_750],
      [249, 2_250],
    ]) {
      await pass(after as number);
      run.state.body = `changed after ${after}`;
      await pass((expected as number) - Date.now());
      expect(run.sends.at(-1)).toEqual({ at: expected, body: `changed after ${after}` });
      await pass(250);
    }
  });

  it("sends at most four times a second, and the newest state wins", async () => {
    const run = sending();
    for (let i = 0; i < 300; i++) {
      run.state.body = `state ${i}`;
      await pass(10);
    }
    expect(run.sends).toHaveLength(12);
    expect(run.times()).toEqual(Array.from({ length: 12 }, (_, i) => 250 * (i + 1)));
    expect(run.sends.at(-1)?.body).toBe("state 299");
  });

  it("does not send bytes that changed back before their turn", async () => {
    const run = sending();
    await pass(1_000);
    run.state.body = "two";
    run.state.body = "one";
    await pass(1_000);
    expect(run.sends).toHaveLength(1);
  });

  it("waits for the answer before it sends again, then sends only the newest", async () => {
    let answer: (value: Answer) => void = () => {};
    const bodies: string[] = [];
    let body = "one";
    startSender({
      source: () => body,
      send: (sent) => {
        bodies.push(sent);
        return new Promise<Answer>((resolve) => {
          answer = resolve;
        });
      },
      answered: () => {},
    });
    await pass(250);
    body = "two";
    await pass(5_000);
    body = "three";
    await pass(5_000);
    expect(bodies).toEqual(["one"]);
    answer({ status: 204 });
    await pass(250);
    expect(bodies).toEqual(["one", "three"]);
  });
});

describe("when the relay does not take it", () => {
  it("stops for good at 401", async () => {
    const answered = vi.fn();
    let body = "one";
    const send = vi.fn(async (): Promise<Answer> => ({ status: 401 }));
    startSender({ source: () => body, send, answered });
    await pass(250);
    body = "two";
    await pass(3_600_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(answered).toHaveBeenCalledWith({ status: 401 }, "one");
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ["7", 7_000],
    ["1", 1_000],
    // Within bounds: a relay cannot silence a rig for long, nor make it hammer.
    ["0", 1_000],
    ["100000", 60_000],
    ["999999999999999999999", 60_000],
  ])("waits as told at 429 with Retry-After %s", async (retryAfter, wait) => {
    const run = sending([{ status: 429, retryAfter }]);
    await pass(250 + wait);
    expect(run.sends).toHaveLength(1);
    await pass(250);
    expect(run.times()).toEqual([250, 500 + wait]);
  });

  it.each([undefined, "", "soon", "-5", "1.5", "Wed, 21 Oct 2026 07:28:00 GMT"])(
    "backs off at 429 with a Retry-After of %j",
    async (retryAfter) => {
      const run = sending([{ status: 429, retryAfter }]);
      await pass(5_000);
      expect(run.times()).toEqual([250, 1_500]);
    },
  );

  it.each([
    ["500", failed],
    // Only 401 stops it for good. 503 is a relay that cannot read its list of rigs.
    ["503", { status: 503 }],
    ["403", { status: 403 }],
    ["404", { status: 404 }],
    ["405", { status: 405 }],
    ["400", { status: 400 }],
    ["200", { status: 200 }],
    ["307", { status: 307 }],
    ["no answer at all", undefined],
  ])("tries again with a growing, bounded pause after %s", async (_name, answer) => {
    const run = sending(Array.from({ length: 7 }, () => answer));
    await pass(70_000);
    const times = run.times().slice(0, 8);
    expect(times.slice(1).map((at, i) => at - (times[i] as number))).toEqual([
      1_250, 2_250, 4_250, 8_250, 15_250, 15_250, 15_250,
    ]);
  });

  it("sends the newest state on the retry, and starts over once one is taken", async () => {
    const run = sending([failed, failed]);
    await pass(250);
    run.state.body = "two";
    await pass(3_500);
    expect(run.sends.map((send) => send.body)).toEqual(["one", "two", "two"]);
    await pass(1_000);
    run.sends.length = 0;
    // The next failure waits one second again.
    const again = run.state;
    again.body = "three";
    await pass(250);
    expect(run.sends).toHaveLength(1);
  });

  it("starts the pause over after a success", async () => {
    const run = sending([failed, failed, { status: 204 }, failed]);
    await pass(4_000);
    run.state.body = "two";
    await pass(5_000);
    const after = run.times().slice(3);
    expect(after).toHaveLength(2);
    expect((after[1] as number) - (after[0] as number)).toBe(1_250);
  });
});

// M12.08 (#733): a relay elsewhere gets a change at most every 4 seconds, on marks 4 seconds
// apart, so that the time of a send says no more about when something happened.
describe("to a relay elsewhere", () => {
  const far = (answers: (Answer | undefined)[] = []) => sending(answers, 4_000);

  it("sends a change at most every 4 seconds, on the marks, and the newest state wins", async () => {
    const run = far();
    for (let i = 0; i < 2_000; i++) {
      run.state.body = `state ${i}`;
      await pass(10);
    }
    expect(run.times()).toEqual([4_000, 8_000, 12_000, 16_000, 20_000]);
    expect(run.sends.at(-1)?.body).toBe("state 1999");
  });

  it("sends a change at the next mark, whenever it happened", async () => {
    const run = far();
    await pass(8_000);
    for (const [at, expected] of [
      [8_001, 12_000],
      [13_900, 16_000],
      [19_999, 20_000],
    ]) {
      await pass((at as number) - Date.now());
      run.state.body = `changed at ${at}`;
      await pass((expected as number) - Date.now() - 1);
      expect(run.sends.at(-1)?.body).not.toBe(run.state.body);
      await pass(1);
      expect(run.sends.at(-1)).toEqual({ at: expected, body: `changed at ${at}` });
    }
  });

  it("repeats unchanged bytes after 15 seconds, as to any relay", async () => {
    const run = far();
    await pass(49_000);
    expect(run.times()).toEqual([4_000, 19_000, 34_000, 49_000]);
  });

  it("keeps 4 seconds between a repeat and a change that follows it", async () => {
    const run = far();
    await pass(19_000);
    run.state.body = "two";
    await pass(4_999);
    expect(run.times()).toEqual([4_000, 19_000]);
    await pass(1);
    expect(run.times()).toEqual([4_000, 19_000, 24_000]);
  });

  it("tries again no more often than that", async () => {
    const run = far([failed, failed, failed]);
    await pass(22_000);
    expect(run.times()).toEqual([4_000, 8_000, 12_000, 20_000]);
  });

  it("waits as told at 429, then for the next mark", async () => {
    const run = far([{ status: 429, retryAfter: "5" }]);
    await pass(14_000);
    expect(run.times()).toEqual([4_000, 12_000]);
  });
});

// M12.08 (#733): a front that refuses a rig's pass is not asked again and again for ever.
describe("when the front refuses the pass", () => {
  const no: Answer = { status: 403 };
  const times = <T>(count: number, answer: T) => Array.from({ length: count }, () => answer);
  const front = (answers: (Answer | undefined)[]) =>
    sending(answers, undefined, (answer) => answer.status === 403);
  const gaps = (at: number[]) => at.slice(1).map((time, i) => time - (at[i] as number));
  const BACKING_OFF = [1_250, 2_250, 4_250, 8_250, 15_250, 15_250, 15_250, 15_250, 15_250];
  const SLOW = 300_250;
  const MINUTES = 60_000;

  it("tries once every 5 minutes after 10 refusals in a row, until something else comes", async () => {
    const run = front(times(12, no));
    await pass(20 * MINUTES);
    const apart = gaps(run.times());
    expect(apart.slice(0, 12)).toEqual([...BACKING_OFF, SLOW, SLOW, SLOW]);
    // The 13th was taken: the repeat comes at its usual time again.
    expect(apart[12]).toBe(15_000);
  });

  it("does not hurry for a new state while it waits", async () => {
    const run = front(times(10, no));
    await pass(2 * MINUTES);
    const tries = run.sends.length;
    run.state.body = "two";
    await pass(2 * MINUTES);
    expect(run.sends).toHaveLength(tries);
  });

  it.each([
    ["another error", { status: 500 }],
    ["a redirect taken for none", { status: 307 }],
  ])("is back at the usual pace after %s, and counts anew", async (_name, other) => {
    const run = front([...times(10, no), other, ...times(10, no)]);
    await pass(30 * MINUTES);
    expect(gaps(run.times()).slice(9, 21)).toEqual([SLOW, ...times(10, 15_250), SLOW]);
  });

  it("stays slow while no answer comes at all", async () => {
    const run = front([...times(10, no), undefined, { status: 0 }, no]);
    await pass(30 * MINUTES);
    expect(gaps(run.times()).slice(9, 13)).toEqual(times(4, SLOW));
  });

  it("does not count 9 refusals, another answer and more refusals as 10", async () => {
    const run = front([...times(9, no), { status: 500 }, ...times(9, no)]);
    await pass(10 * MINUTES);
    expect(Math.max(...gaps(run.times()))).toBe(15_250);
  });

  it("slows nothing where no answer is taken for the front's", async () => {
    const run = sending(times(20, no));
    await pass(5 * MINUTES);
    expect(Math.max(...gaps(run.times()))).toBe(15_250);
  });
});

describe("stopping", () => {
  it("sends nothing more, and hands back the send that is under way", async () => {
    let answer: (value: Answer) => void = () => {};
    let body = "one";
    let sends = 0;
    const sender = startSender({
      source: () => body,
      send: () => {
        sends++;
        return new Promise<Answer>((resolve) => {
          answer = resolve;
        });
      },
      answered: () => {},
    });
    await pass(250);
    let done = false;
    void sender.stop().then(() => {
      done = true;
    });
    body = "two";
    await pass(60_000);
    expect(done).toBe(false);
    answer({ status: 204 });
    await pass(0);
    expect(done).toBe(true);
    expect(sends).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
