// What the relay keeps of a rig, and where from. The store comes from outside: a file on Node.

/** Rig, name, key digest and last heard. Nothing else of a rig is ever written down. */
export interface Rig {
  rig: string;
  name: string;
  /** SHA-256 of the key, in hex. The key itself is kept nowhere here. */
  sha256: string;
  /** UTC, to the second. */
  lastHeard?: string | undefined;
}

export interface Rigs {
  /** Read afresh at every call, so that a cancel counts at once. */
  list(): Promise<readonly Rig[]>;
  /** Records when a rig was last heard. It never brings back one that was cancelled. */
  heard(rig: string, at: string): Promise<void>;
}
