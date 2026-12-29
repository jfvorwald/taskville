// When the publisher sends: when the bytes changed, at most four times a second with the newest
// state winning, and every 15 seconds (M12.03). Everything happens on a fixed quarter-second
// grid, so the time of a send does not say when exactly something happened on the rig, and a
// change that sends nothing moves no other send. To a relay elsewhere a change goes at most every
// 4 seconds, on marks that far apart (M12.08): a hosted relay's daily allowance is shared by every
// site of the account, and at this pace four rigs that never pause stay within it.

export const TICK_MS = 250;
/** Between two changes sent to a relay that is not on this computer. */
export const ELSEWHERE_MS = 4_000;
const TICKS_PER_SECOND = 1000 / TICK_MS;
/** Unchanged bytes go again after this: the relay takes 45 s of silence for offline. */
const REPEAT_TICKS = 15 * TICKS_PER_SECOND;
/** The longest pause between tries, so a relay that is back hears the rig within a repeat. */
const MAX_BACKOFF_TICKS = REPEAT_TICKS;
/** The longest wait a relay can ask for. */
const MAX_RETRY_AFTER_S = 60;
/**
 * After this many refusals of the front in a row the next try is this far off: a rig whose pass
 * was cancelled does not knock for ever, and one refused by a mistake at the front comes back by
 * itself.
 */
const REFUSALS_BEFORE_SLOW = 10;
const SLOW_TICKS = 5 * 60 * TICKS_PER_SECOND;

/** All that is read of the relay's answer. */
export interface Answer {
  /** 0: no answer came to a request that had left, so the relay may have taken it. */
  status: number;
  retryAfter?: string | undefined;
}

export interface SenderOptions {
  /** The bytes of the newest state, or undefined while there is nothing whole to send. */
  source: () => string | undefined;
  /** One request. Resolves to undefined where nothing left the computer; never rejects. */
  send: (body: string) => Promise<Answer | undefined>;
  answered: (answer: Answer | undefined, body: string) => void;
  /** A change goes only on marks this far apart, and no sooner than this after a send. */
  changeMs?: number | undefined;
  /** Whether an answer is a refusal of what stands in front of the relay. */
  turnedAway?: ((answer: Answer) => boolean) | undefined;
}

/** Ticks to wait as a 429 asks, at least one second and at most `MAX_RETRY_AFTER_S`. */
function asTold(answer: Answer): number | undefined {
  if (answer.status !== 429 || !/^[0-9]+$/.test(answer.retryAfter ?? "")) return undefined;
  const seconds = Math.min(Math.max(Number(answer.retryAfter), 1), MAX_RETRY_AFTER_S);
  return seconds * TICKS_PER_SECOND;
}

export function startSender(options: SenderOptions) {
  const { source, send, answered, changeMs = TICK_MS, turnedAway } = options;
  const apart = changeMs / TICK_MS;
  let ticks = 0;
  /** The bytes the relay has, as far as is known. */
  let taken: string | undefined;
  let sinceSend = 0;
  let pause = 0;
  let failures = 0;
  let refusals = 0;
  let sending: Promise<void> | undefined;

  const hear = (answer: Answer | undefined, body: string): void => {
    sending = undefined;
    // An answer grows the row or ends it; a send without one says nothing of the front.
    if (answer !== undefined && answer.status !== 0) {
      refusals = turnedAway?.(answer) ? refusals + 1 : 0;
    }
    if (answer?.status === 204) {
      taken = body;
      failures = 0;
    } else {
      // The relay may not have it, so the next try sends even if nothing changed.
      taken = undefined;
      // A wrong or cancelled key: no later try can be right.
      if (answer?.status === 401) clearInterval(timer);
      else {
        const backoff = Math.min(TICKS_PER_SECOND * 2 ** failures, MAX_BACKOFF_TICKS);
        const asked = answer === undefined ? undefined : asTold(answer);
        pause = refusals >= REFUSALS_BEFORE_SLOW ? SLOW_TICKS : (asked ?? backoff);
        failures++;
      }
    }
    answered(answer, body);
  };

  const timer = setInterval(() => {
    ticks++;
    sinceSend++;
    if (pause > 0) {
      pause--;
      return;
    }
    if (sending !== undefined) return;
    const body = source();
    if (body === undefined) return;
    // A repeat is timed by the send before it, so it needs no mark.
    const due =
      body === taken ? sinceSend >= REPEAT_TICKS : ticks % apart === 0 && sinceSend >= apart;
    if (!due) return;
    sinceSend = 0;
    sending = send(body).then((answer) => hear(answer, body));
  }, TICK_MS);

  return {
    /** No more sends. Resolves when the one under way, if any, has its answer. */
    stop(): Promise<void> {
      clearInterval(timer);
      return sending ?? Promise.resolve();
    },
  };
}
