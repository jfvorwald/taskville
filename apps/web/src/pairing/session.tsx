import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { Attempts } from "./attempts.ts";
import { browserEnv, watchPairingFragment } from "./browser-env.ts";
import { endSession, establishSession, type PairingState } from "./pair.ts";

const SessionContext = createContext<string | null>(null);

export const SessionProvider = SessionContext.Provider;

/** The paired session secret, for the `X-Taskville-Session` header. Only valid under a paired app. */
export function useSession(): string {
  const secret = useContext(SessionContext);
  if (secret === null) throw new Error("useSession outside a paired app");
  return secret;
}

/** The session secret, or null outside a paired app. For UI that simply hides when unpaired. */
export function useOptionalSession(): string | null {
  return useContext(SessionContext);
}

const EndContext = createContext<((secret: string) => void) | null>(null);

export const SessionEndProvider = EndContext.Provider;

/** The same, or null outside a paired app. For a page that another source feeds. */
export function useOptionalSessionEnd(): ((secret: string) => void) | null {
  return useContext(EndContext);
}

/** Ends the page's pairing, for whoever hears that the engine no longer knows the session. */
export function useSessionEnd(): (secret: string) => void {
  const end = useContext(EndContext);
  // Silently doing nothing would leave a pairing that is over on the page.
  if (end === null) throw new Error("useSessionEnd outside a paired app");
  return end;
}

const attempts = new Attempts();

export type PairingStatus = PairingState | { status: "checking" };

/** Establishes the session once on load; `retry` starts a new attempt (stored session or fresh link). */
export function usePairing(): {
  state: PairingStatus;
  retry: () => void;
  end: (secret: string) => void;
} {
  const [state, setState] = useState<PairingStatus>({ status: "checking" });

  // One attempt per page load: StrictMode runs effects twice in development, and a second run
  // would find the fragment already cleared while the first exchange is still in flight.
  useEffect(() => {
    attempts.deliver(
      attempts.current(() => establishSession(browserEnv())),
      setState,
    );
  }, []);

  const retry = useCallback(() => {
    setState({ status: "checking" });
    attempts.deliver(
      attempts.start(() => establishSession(browserEnv())),
      setState,
    );
  }, []);

  // What a reload of a revoked page does, for a page already open: the stored session is
  // forgotten, and the paired view goes with everything it holds.
  const end = useCallback((secret: string) => {
    const ended = endSession(browserEnv().storage, secret);
    setState((now) => (now.status === "paired" && now.secret === secret ? ended : now));
  }, []);

  // A new link pasted into this tab only changes the fragment; pair with it without a reload.
  useEffect(() => watchPairingFragment(window, retry), [retry]);

  return { state, retry, end };
}
