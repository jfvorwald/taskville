// What the LivingMiniature tests replace. Each file names these in its own vi.mock calls, which
// only work from the test file.
import { useSyncExternalStore } from "react";

/** The cues the page asked to be played. */
export const audio = { cues: [] as string[] };
export const audioBackend = {
  createWebAudioBackend: () => ({
    async start() {},
    setVolume() {},
    playCue(cue: string) {
      audio.cues.push(cue);
    },
    startLoop() {},
    stopLoop() {},
    silence() {},
  }),
};
export const audioLoops = { loadAmbientLoop: async () => new ArrayBuffer(0) };

// The Everyday fixture names its Git events with the watcher's hash, and the watcher runs git.
export const watcher = { shortHash: (text: string) => `${text.length}` };

export const pairing = (() => {
  let state: { status: string; secret?: string } = { status: "paired", secret: "s3cret" };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(next: { status: string; secret?: string }) {
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
})();
export const pairingSession = (actual: object) => ({
  ...actual,
  usePairing: () => ({
    state: useSyncExternalStore(pairing.subscribe, pairing.get),
    retry: () => {},
    end: () => {},
  }),
});
export const pairingNotice = { PairingNotice: () => <p>Not paired</p> };
