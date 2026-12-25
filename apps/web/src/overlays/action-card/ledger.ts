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
  /** The engine said the request is no longer open. */
  closed: boolean;
  /** The engine said it no longer holds the request, or cannot answer it. */
  released: boolean;
  /** A lookup learned that the hold ended. It cannot come back, so nothing asks again. */
  holdEnded: boolean;
  /** The code of the last refusal or failure. */
  error: string | null;
  note: string;
  retry: { signature: string; key: string } | null;
  readonly subscribe: (listener: () => void) => () => void;
  readonly version: () => number;
  change(patch: Partial<Ledger>): void;
}

const fresh = () => ({
  sent: false,
  closed: false,
  released: false,
  holdEnded: false,
  error: null,
  note: "",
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
