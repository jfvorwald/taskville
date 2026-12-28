// The publisher of the watch-only live view (M12.03): it reads the engine, keeps of it what the
// safe list allows, and sends that to a relay on this computer. It takes no instruction from the
// relay. `taskville watch` (M12.05) starts and stops it.
//
// It reads its two secrets from the Taskville home itself (`secrets.ts`), so they are never
// handed round. The key, the ID secret, what goes into a hash and the state reach no log and no
// error: what is logged is one of the codes below.

import { createHmac } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { projectWatch, type WatchInput } from "@taskville/domain/watch";
import { encodeWatchState } from "@taskville/protocol";
import { discoverUrl, type Io } from "../context.ts";
import { CliError, EXIT } from "../errors.ts";
import { relayAddress } from "./address.ts";
import { type EngineProblem, followEngine } from "./reader.ts";
import { relayClient } from "./relay.ts";
import { idSecret, readRigKey } from "./secrets.ts";
import { type Answer, startSender } from "./sender.ts";

type RelayProblem = "relay_unreachable" | "relay_refused" | "relay_too_fast" | "bad_key";
export type PublisherProblem = EngineProblem | "projection_failed" | RelayProblem;

/** How long `stop` waits for a send under way, and then for the goodbye. */
const STOP_GRACE_MS = 1_000;
const GOODBYE_MS = 1_000;
/** The longest `Retry-After` for which `stop` waits to say goodbye once more. */
const GOODBYE_RETRY_MAX_S = 2;

export interface PublisherOptions {
  /** The Taskville home: the engine's record and token, and the publisher's secrets. */
  home: string;
  /** `http://127.0.0.1:<port>` or `http://[::1]:<port>`. */
  relay: string;
  /** The names the owner chose. No other name is read. */
  names: WatchInput["names"];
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
  problems: PublisherProblem[];
}

const relayProblem = (answer: Answer | undefined): RelayProblem =>
  answer === undefined
    ? "relay_unreachable"
    : answer.status === 401
      ? "bad_key"
      : answer.status === 429
        ? "relay_too_fast"
        : "relay_refused";

/** Starts publishing. Throws, before anything is sent, on an address or a key it cannot use. */
export function start({ home, relay, names, log }: PublisherOptions) {
  const address = relayAddress(relay);
  if (address === undefined) {
    // The address is not repeated: what was typed may hold a password.
    throw new CliError(
      EXIT.failure,
      "The relay must be http://127.0.0.1:<port> or http://[::1]:<port>",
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
  const client = relayClient(address, readRigKey(home));
  const secret = idSecret(home);
  const hash = (message: string) => createHmac("sha256", secret).update(message).digest();

  const since = new Date().toISOString();
  const problems = new Map<"engine" | "projection" | "relay", PublisherProblem>();
  const problem = (of: "engine" | "projection" | "relay", code: PublisherProblem | undefined) => {
    if (code === undefined) problems.delete(of);
    else if (problems.get(of) !== code) {
      problems.set(of, code);
      log?.(code);
    }
  };
  let phase: PublisherStatus["state"] = "running";
  let sent: PublisherStatus["sent"];
  let answered: number | undefined;

  const reading = new AbortController();
  let changed = true;
  let bytes: string | undefined;
  const reader = followEngine({
    home,
    signal: reading.signal,
    changed: () => {
      changed = true;
    },
    problem: (code) => problem("engine", code),
  });

  /** The bytes to send now, projected again only when a state changed. */
  const source = (): string | undefined => {
    // All of it inside: a state the engine sends wrong must not end the process from the timer.
    try {
      const projects = reader.states();
      if (projects === undefined) return undefined;
      if (changed) {
        changed = false;
        bytes = encodeWatchState(projectWatch({ projects, names, hash }));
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
  const sender = startSender({
    source,
    send: (body) => client.put(body, giveUp.signal),
    answered: (answer, body) => {
      // A send that `stop` cut off says nothing about the relay.
      if (answer === undefined && giveUp.signal.aborted) return;
      answered = answer?.status;
      if (answer?.status === 204) {
        sent = { at: new Date().toISOString(), body };
        problem("relay", undefined);
        return;
      }
      problem("relay", relayProblem(answer));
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
    const say = () => client.goodbye(AbortSignal.timeout(GOODBYE_MS));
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
      await goodbye();
    }
    await reader.ended;
  };
  let ending: Promise<void> | undefined;

  return {
    /** Stops reading and sending and says goodbye, without waiting long for the relay. */
    stop: (): Promise<void> => {
      ending ??= end();
      return ending;
    },
    status: (): PublisherStatus => ({
      relay,
      since,
      state: phase,
      engine: phase === "running" && reader.whole() ? "following" : "not_following",
      ...(sent === undefined ? {} : { sent }),
      ...(answered === undefined ? {} : { answer: answered }),
      problems: [...problems.values()],
    }),
  };
}
export type Publisher = ReturnType<typeof start>;
