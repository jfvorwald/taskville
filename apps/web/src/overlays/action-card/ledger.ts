import type { DataStore } from "../../data/store.ts";

/**
 * What this window has done for one request. It outlives the card, which is rebuilt when a
 * recording, privacy or another selection replaces it: a command on its way stays on its way, and
 * the engine's answer is kept.
 */
export interface Ledger {
  busy: boolean;
  /** The command on its way is a decision. */
  deciding: boolean;
  /** How many decisions this window has started for the request. */
  decisions: number;
  sent: boolean;
  /** When the engine took the answer, by this window's clock: the wait ends there. */
  sentAt: number | null;
  /** The working directory of the input that was answered. */
  sentCwd: string | undefined;
  /** The call the request asked about, noted with the first answer; null where it is not known. */
  askedCall: string | null | undefined;
  /** The engine said the request is no longer open. */
  closed: boolean;
  /** The engine said it no longer holds the request, or cannot answer it. */
  released: boolean;
  /** A lookup learned that the hold ended. It cannot come back, so nothing asks again. */
  holdEnded: boolean;
  /** The code of the last refusal or failure. */
  error: string | null;
  /** What has been typed for the agent. A fresh sync leaves it: it is the viewer's own. */
  note: string;
  /** The session and tool the note was typed for, should a fresh sync give the ID to another. */
  noteFor: string;
  /** The note that went with a Deny the engine took. */
  noteSent: string | null;
  /** The note that went with a Deny of which no answer came back, or none yet. */
  noteDoubt: string | null;
  retry: { signature: string; key: string } | null;
  readonly subscribe: (listener: () => void) => () => void;
  readonly version: () => number;
  change(patch: Partial<Ledger>): void;
}

const fresh = () => ({
  sent: false,
  sentAt: null,
  sentCwd: undefined,
  askedCall: undefined,
  closed: false,
  released: false,
  holdEnded: false,
  error: null,
  retry: null,
});

function createLedger(): Ledger {
  const listeners = new Set<() => void>();
  let version = 0;
  const ledger: Ledger = {
    busy: false,
    deciding: false,
    decisions: 0,
    ...fresh(),
    note: "",
    noteFor: "",
    noteSent: null,
    noteDoubt: null,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    version: () => version,
    change(patch) {
      Object.assign(ledger, patch);
      version += 1;
      for (const listener of [...listeners]) listener();
    },
  };
  return ledger;
}

const ledgers = new WeakMap<DataStore, Map<string, { generation: number; ledger: Ledger }>>();

export function ledgerFor(store: DataStore, projectId: string | null, requestId: string): Ledger {
  let byRequest = ledgers.get(store);
  if (byRequest === undefined) {
    byRequest = new Map();
    ledgers.set(store, byRequest);
  }
  const key = JSON.stringify([projectId, requestId]);
  const generation = store.getState().resetGeneration;
  let entry = byRequest.get(key);
  if (entry === undefined) {
    entry = { generation, ledger: createLedger() };
    byRequest.set(key, entry);
  } else if (entry.generation !== generation) {
    // A reset of the store (a fresh sync) starts the request over. A command still on its way
    // keeps its lock: it was not reset.
    entry.generation = generation;
    Object.assign(entry.ledger, fresh());
  }
  return entry.ledger;
}
