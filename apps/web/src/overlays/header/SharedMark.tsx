import { useEffect, useState } from "react";
import { useOptionalSession } from "../../pairing/session.tsx";
import { InteractiveRegion } from "../host/InteractiveRegion.tsx";
import styles from "./header.module.css";

// M12.05: what `taskville watch` shares with others is visible here while it does. The engine
// says so on `/health`, which is asked again and again, as sharing starts and ends at any time.

const SESSION_HEADER = "X-Taskville-Session";
/** How often the engine is asked. */
const ASK_MS = 5_000;

/** Since when the body of a `/health` answer says something is shared, or null. */
function sharedSince(body: unknown): string | null {
  const since = (body as { sharing?: { since?: unknown } } | null)?.sharing?.since;
  return typeof since === "string" && !Number.isNaN(Date.parse(since)) ? since : null;
}

/**
 * Since when this computer is shared, or null. An engine that gives no answer changes nothing:
 * what was shared may still be.
 */
function useSharedSince(): string | null {
  const secret = useOptionalSession();
  const [since, setSince] = useState<string | null>(null);
  useEffect(() => {
    if (secret === null) return;
    let live = true;
    let asking = false;
    const ask = async () => {
      if (asking) return;
      asking = true;
      try {
        const response = await fetch("/health", {
          headers: { [SESSION_HEADER]: secret },
          signal: AbortSignal.timeout(ASK_MS),
        });
        // 503 is the engine's answer too, where it cannot read its database.
        if (response.ok || response.status === 503) {
          const body: unknown = await response.json();
          // Only an answer of the health route's own shape says anything.
          if (typeof (body as { status?: unknown } | null)?.status !== "string") return;
          if (live) setSince(sharedSince(body));
        }
      } catch {
        // No answer: what was last said stays.
      } finally {
        asking = false;
      }
    };
    void ask();
    const timer = setInterval(() => void ask(), ASK_MS);
    return () => {
      live = false;
      clearInterval(timer);
      setSince(null);
    };
  }, [secret]);
  return since;
}

const WHEN = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** One word and a sign, under Taskville's name, while this computer is shared with others. */
export function SharedMark() {
  const since = useSharedSince();
  if (since === null) return null;
  const said = `What your agents do is shown on the watch page, since ${WHEN.format(new Date(since))}`;
  return (
    // Takes the pointer for itself only, so that its description shows.
    <InteractiveRegion className={styles.shared}>
      {/* Not a span: the header hides the name's span where it has no room. */}
      <div className={styles.sharedWord} role="img" aria-label="Shared" title={said}>
        <svg className={styles.sharedSign} viewBox="0 0 12 12" aria-hidden="true">
          <circle cx="6" cy="6" r="2" />
          <path d="M2.5 9.5a5 5 0 0 1 0-7 M9.5 2.5a5 5 0 0 1 0 7" />
        </svg>
        Shared
      </div>
    </InteractiveRegion>
  );
}
