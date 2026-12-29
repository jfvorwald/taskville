// The publisher of the watch-only live view (M12.03): it reads the engine, keeps of it what the
// safe list allows, and sends that to a relay, on this computer or over TLS. It takes no
// instruction from the relay. `taskville watch` (M12.05) starts and stops it, and shows beforehand
// what it would send (`preview`), made by the code that sends it.
//
// It reads its two secrets from the Taskville home itself (`secrets.ts`), so they are never
// handed round. The key, the ID secret, what goes into a hash and the state reach no log and no
// error: what is logged is one of the codes below.

import { createHmac } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { ProjectState } from "@taskville/domain/reducer";
import { projectWatch } from "@taskville/domain/watch";
import { encodeWatchState } from "@taskville/protocol";
import type { NoToken } from "../client.ts";
import { discoverUrl, type Io } from "../context.ts";
import { CliError, EXIT } from "../errors.ts";
import { type RelayAddress, relayAddress } from "./address.ts";
import type { Names } from "./names.ts";
import { type EngineProblem, followEngine } from "./reader.ts";
import { type RelayTrust, relayClient } from "./relay.ts";
import { idSecret, passInTheClear, RIG_KEY_FILE, readRigKey, rigLine } from "./secrets.ts";
import { type Answer, ELSEWHERE_MS, startSender } from "./sender.ts";

type RelayProblem =
  | "relay_unreachable"
  | "relay_unconfirmed"
  | "relay_refused"
  | "relay_too_fast"
  | "bad_key"
  | "front_refused";
export type PublisherProblem = EngineProblem | "projection_failed" | "not_shown" | RelayProblem;

/** How long a yes of the engine's holds. It is asked every second, so only a hanging one ends it. */
const SHOWN_MS = 2_500;
/** How long `stop` waits for a send under way, and then for the goodbye. */
const STOP_GRACE_MS = 1_000;
const GOODBYE_MS = 1_000;
/** The longest `Retry-After` for which `stop` waits to say goodbye once more. */
const GOODBYE_RETRY_MAX_S = 2;
/** How long `preview` waits to have read the engine. */
const PREVIEW_WAIT_MS = 15_000;

export interface PublisherOptions {
  /** The Taskville home: the engine's record and token, and the publisher's secrets. */
  home: string;
  /** What `address.ts` allows. */
  relay: string;
  /** For the tests of a relay over TLS; no command gives it. */
  trust?: RelayTrust | undefined;
  /**
   * The names the owner chose. No other name is read. A function is asked again before each send,
   * so that a new name takes effect by itself; where it throws, the last names stay.
   */
  names: Names | (() => Names);
  /** Asked before each send: false holds it back. The goodbye is said all the same. */
  allowed?: () => boolean;
  /**
   * Whether the engine says that its page shows this very sharing. Where it is given, nothing is
   * sent until it says so: it is asked at each `look` and for each new stream to the engine, and
   * whatever is no plain yes holds the sends.
   */
  shows?: (signal: AbortSignal) => Promise<boolean>;
  /** Asked before each goodbye: false leaves it out, where another publisher has taken over. */
  leaves?: () => boolean;
  /** Told each problem when it appears. */
  log?: (code: PublisherProblem) => void;
}

/** What `watch status` shows. */
export interface PublisherStatus {
  relay: string;
  since: string;
  /** `bad_key`: the relay refused the key, and nothing more will be sent. */
  state: "running" | "stopped" | "bad_key";
  engine: "following" | "not_following";
  /** The last state the relay took, byte for byte. */
  sent?: { at: string; body: string };
  /** The status of the relay's latest answer; absent when none came. */
  answer?: number;
  /** Since when the front of the relay has refused, with no other answer since. */
  refusedSince?: string;
  problems: PublisherProblem[];
}

/**
 * In front of a relay elsewhere stands an edge that lets a rig through with a pass only: it answers
 * with 403, or sends to its sign-in page. The relay's Worker answers 403 itself where it is asked
 * under another address than its own.
 */
const relayProblem = (answer: Answer | undefined, elsewhere: boolean): RelayProblem => {
  if (answer === undefined) return "relay_unreachable";
  const { status } = answer;
  if (status === 0) return "relay_unconfirmed";
  if (status === 401) return "bad_key";
  if (status === 429) return "relay_too_fast";
  const turnedAway = status === 403 || (status >= 300 && status < 400);
  return elsewhere && turnedAway ? "front_refused" : "relay_refused";
};

/** Where to send, or an error: checked before anything is read, shown or sent. */
function target(home: string, relay: string): RelayAddress {
  const address = relayAddress(relay);
  if (address === undefined) {
    // The address is not repeated: what was typed may hold a password.
    throw new CliError(
      EXIT.failure,
      "The relay must be https://<name> with a port if need be, or on this computer http://127.0.0.1:<port> or http://[::1]:<port>, with nothing after it",
    );
  }
  // The engine would be given the rig's key. Its record counts also when that engine is gone, as
  // it may come back there. It listens on 127.0.0.1 only.
  const anyProcess: Pick<Io, "isAlive"> = { isAlive: () => true };
  const engine = discoverUrl(anyProcess as Io, home);
  if (address.host === "127.0.0.1" && engine !== undefined) {
    if (new URL(engine).port === String(address.port)) {
      throw new CliError(EXIT.failure, "The relay cannot be at the engine's own address");
    }
  }
  return address;
}

/** What of the states may leave the computer. What is previewed and what is sent come from here. */
function projector(home: string) {
  const secret = idSecret(home);
  const hash = (message: string) => createHmac("sha256", secret).update(message).digest();
  return (projects: readonly ProjectState[], names: Names) =>
    projectWatch({ projects, names, hash });
}

export interface Preview {
  /** The bytes that would be sent now. */
  body: string;
  /** What the others will call each project; `name` is absent where a bound cut it. */
  projects: { projectId: string; name?: string }[];
}

/**
 * What the publisher would send now: it reads the engine as the publisher does, projects and
 * encodes, and sends nothing. It needs no rig key.
 */
export async function preview(options: {
  home: string;
  relay: string;
  names: Names;
  signal?: AbortSignal | undefined;
  waitMs?: number;
}): Promise<Preview> {
  const { home, relay, names, signal, waitMs = PREVIEW_WAIT_MS } = options;
  target(home, relay);
  const project = projector(home);
  const reading = new AbortController();
  let cause: EngineProblem = "engine_unreachable";
  let noToken: NoToken | undefined;
  const reader = followEngine({
    home,
    signal: reading.signal,
    changed: () => {},
    problem: (code) => {
      if (code !== undefined) cause = code;
    },
    noToken: (why) => {
      noToken = why;
    },
  });
  try {
    const deadline = Date.now() + waitMs;
    let states = reader.states();
    while (states === undefined && Date.now() < deadline && signal?.aborted !== true) {
      await sleep(50);
      // Asking again brings no token file back.
      if (noToken !== undefined) throw noToken;
      states = reader.states();
    }
    if (states === undefined) {
      throw new CliError(EXIT.unreachable, problemSentence(cause, { home, relay }));
    }
    let state: ReturnType<typeof project>;
    try {
      state = project(states, names);
    } catch {
      // Never the message: it can quote a recorded time or a name.
      throw new CliError(EXIT.failure, problemSentence("projection_failed", { home, relay }));
    }
    const sent = new Map(state.projects.map((p) => [p.id, p.name]));
    return {
      body: encodeWatchState(state),
      projects: states.map((one) => {
        // Its ID as sent, by asking for it alone.
        const name = sent.get(project([one], names).projects[0]?.id ?? "");
        return { projectId: one.projectId, ...(name === undefined ? {} : { name }) };
      }),
    };
  } finally {
    reading.abort();
    await reader.ended;
  }
}

/** Each problem in plain words: what is wrong, and what to do. */
export function problemSentence(
  code: PublisherProblem,
  { home, relay, keep = false }: { home: string; relay: string; keep?: boolean },
): string {
  // Where sharing is kept, turning it on again has to keep it.
  const again = `taskville watch on ${keep ? "--keep " : ""}--relay ${relay}`;
  const sentences: Record<PublisherProblem, string> = {
    engine_unreachable: "The engine cannot be read, so nothing is sent: run `taskville start`.",
    not_shown:
      "The engine does not say that its page shows this sharing, so nothing is sent: restart it with `taskville start`, or run `taskville watch off` and then `on` again.",
    engine_version:
      "The engine is of another version than this command, so nothing is sent: restart it from the same checkout.",
    projection_failed:
      "What the engine holds could not be turned into what may be sent, so nothing is sent: update Taskville, and report it if it stays.",
    relay_unreachable:
      relayAddress(relay)?.tls === true
        ? `The relay does not answer, or its certificate is not good, so nothing is sent: check the address ${relay} and the network; sharing tries again by itself.`
        : `The relay does not answer: see that it runs at ${relay}; sharing tries again by itself.`,
    relay_unconfirmed: `The relay gave no answer, so it could not be confirmed that it took what was sent: sharing tries again by itself. ${
      relayAddress(relay)?.tls === true
        ? `Check the address ${relay}, the network and the relay's certificate.`
        : `See that the relay runs at ${relay}, and check the network.`
    }`,
    relay_refused:
      "The relay does not take what is sent: it is probably of another version, so update both.",
    relay_too_fast: "The relay asks for fewer sends: sharing waits and goes on by itself.",
    bad_key: `The relay refused this computer's key, so nothing more is sent: ${keep ? "run `taskville watch off`, " : ""}make a new one with the relay's \`add\`, remove ${join(home, RIG_KEY_FILE)} and run \`${again}\`.`,
    front_refused: `The relay's front refused this computer, so nothing new is taken, and what it took last is shown for 45 seconds at most: the pass for machines is missing, wrong or cancelled, or the relay is set up for another address than ${relay}. Sharing goes on trying, after 10 refusals once every 5 minutes. For a new line, run \`taskville watch off\`, remove ${join(home, RIG_KEY_FILE)} and run \`${again}\` with a new line.`,
  };
  return sentences[code];
}

/** Starts publishing. Throws, before anything is sent, on an address or a key it cannot use. */
export function start(options: PublisherOptions) {
  const { home, relay, names, allowed, shows, leaves, log, trust } = options;
  const address = target(home, relay);
  // The stored line was checked as it was read.
  const rig = rigLine(readRigKey(home, address)) as NonNullable<ReturnType<typeof rigLine>>;
  if (!address.tls && rig.pass !== undefined) {
    throw passInTheClear(`remove ${join(home, RIG_KEY_FILE)} and give the rig key alone`);
  }
  const client = relayClient(address, rig, trust);
  const project = projector(home);
  const chosen = typeof names === "function" ? names : () => names;
  let used: Names = { projects: {} };
  let usedText = "";

  const since = new Date().toISOString();
  type Of = "engine" | "shown" | "projection" | "relay";
  const problems = new Map<Of, PublisherProblem>();
  const problem = (of: Of, code: PublisherProblem | undefined) => {
    if (code === undefined) problems.delete(of);
    else if (problems.get(of) !== code) {
      problems.set(of, code);
      log?.(code);
    }
  };
  let phase: PublisherStatus["state"] = "running";
  let sent: PublisherStatus["sent"];
  let answered: number | undefined;
  let refusedSince: string | undefined;

  const reading = new AbortController();
  let changed = true;
  let bytes: string | undefined;

  /** When the engine last said yes, about the stream that is read now. */
  let shownAt: number | undefined;
  const seen = () =>
    shows === undefined || (shownAt !== undefined && performance.now() - shownAt < SHOWN_MS);
  let asking: { answer: Promise<boolean>; cut: AbortController } | undefined;
  const look = (): Promise<boolean> => {
    if (shows === undefined) return Promise.resolve(true);
    if (asking !== undefined) return asking.answer;
    const cut = new AbortController();
    const answer = shows(AbortSignal.any([reading.signal, cut.signal]))
      .catch(() => false)
      .then((yes) => {
        if (reading.signal.aborted) return false;
        // Asked about a stream that is gone: what counts is said about the next.
        if (cut.signal.aborted) return look();
        asking = undefined;
        shownAt = yes ? performance.now() : undefined;
        problem("shown", yes ? undefined : "not_shown");
        return yes;
      });
    asking = { answer, cut };
    return answer;
  };

  const reader = followEngine({
    home,
    signal: reading.signal,
    changed: () => {
      changed = true;
    },
    opened: () => {
      asking?.cut.abort();
      asking = undefined;
      shownAt = undefined;
      void look();
    },
    problem: (code) => problem("engine", code),
  });

  /** The bytes to send now, projected again only when a state or a name changed. */
  const source = (): string | undefined => {
    if (!seen() || allowed?.() === false) return undefined;
    try {
      const next = chosen();
      const text = JSON.stringify(next);
      if (text !== usedText) {
        [used, usedText, changed] = [next, text, true];
      }
    } catch {
      // The names cannot be read just now: the last ones stay.
    }
    // All of it inside: a state the engine sends wrong must not end the process from the timer.
    try {
      const projects = reader.states();
      if (projects === undefined) return undefined;
      if (changed) {
        changed = false;
        bytes = encodeWatchState(project(projects, used));
        problem("projection", undefined);
      }
    } catch {
      // Never the message: it can quote a recorded time or a name. Nothing older is sent
      // instead, so the rig goes offline rather than show what is no longer so.
      bytes = undefined;
      problem("projection", "projection_failed");
    }
    return bytes;
  };

  const giveUp = new AbortController();
  /** Whether the relay has been asked to take a state: only then is there a goodbye to say. */
  let attempted = false;
  const sender = startSender({
    source,
    changeMs: address.tls ? ELSEWHERE_MS : undefined,
    turnedAway: (answer) => relayProblem(answer, address.tls) === "front_refused",
    send: (body) => {
      attempted = true;
      return client.put(body, giveUp.signal);
    },
    answered: (answer, body) => {
      // A send that `stop` cut off says nothing about the relay.
      if (!answer?.status && giveUp.signal.aborted) return;
      answered = answer?.status || undefined;
      // A send without an answer leaves it as it was.
      if (answered !== undefined) {
        refusedSince =
          relayProblem(answer, address.tls) === "front_refused"
            ? (refusedSince ?? new Date().toISOString())
            : undefined;
      }
      if (answer?.status === 204) {
        sent = { at: new Date().toISOString(), body };
        problem("relay", undefined);
        return;
      }
      problem("relay", relayProblem(answer, address.tls));
      if (answer?.status === 401) {
        phase = "bad_key";
        reading.abort();
      }
    },
  });

  /**
   * A goodbye counts against the same allowance as a state, so right after a burst the relay may
   * call it too soon. It is then said once more, if the relay asks for only a short wait.
   */
  const goodbye = async (): Promise<void> => {
    const say = async () =>
      leaves?.() === false ? undefined : client.goodbye(AbortSignal.timeout(GOODBYE_MS));
    const answer = await say();
    const wait = answer?.retryAfter ?? "";
    if (answer?.status !== 429 || !/^[0-9]+$/.test(wait)) return;
    if (Number(wait) > GOODBYE_RETRY_MAX_S) return;
    await sleep(Number(wait) * 1_000);
    await say();
  };

  const end = async (): Promise<void> => {
    const underWay = sender.stop();
    reading.abort();
    // The goodbye comes after the send under way, or that send would put the rig online again.
    const cut = setTimeout(() => giveUp.abort(), STOP_GRACE_MS);
    await underWay;
    clearTimeout(cut);
    if (phase !== "bad_key") {
      phase = "stopped";
      if (attempted) await goodbye();
    }
    await reader.ended;
  };
  let ending: Promise<void> | undefined;

  return {
    /** Asks the engine once more whether it shows this sharing. */
    look,
    /** Stops reading and sending and says goodbye, without waiting long for the relay. */
    stop: (): Promise<void> => {
      ending ??= end();
      return ending;
    },
    status: (): PublisherStatus => ({
      relay: address.url,
      since,
      state: phase,
      engine: phase === "running" && reader.whole() ? "following" : "not_following",
      ...(sent === undefined ? {} : { sent }),
      ...(answered === undefined ? {} : { answer: answered }),
      ...(refusedSince === undefined ? {} : { refusedSince }),
      // An answer that is late holds the sends before it is given up, and that is said too.
      problems: [
        ...problems.values(),
        ...(shownAt === undefined || seen() ? [] : (["not_shown"] as const)),
      ],
    }),
  };
}
export type Publisher = ReturnType<typeof start>;
