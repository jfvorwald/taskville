import type { StoredEnvelope } from "../data/domain.ts";
import { type AttentionFeed, createRequestNews } from "../overlays/header/attention.ts";
import type { ChimingSoundscape } from "./soundscape.ts";

/**
 * What the soundscape listens to: the global attention feed (ARCHITECTURE 2.8), the selected
 * project's live events, and the theme state.
 */
export interface SoundscapeSources {
  attention: {
    getState(): { feed: AttentionFeed; ready: boolean };
    subscribe(listener: (state: { feed: AttentionFeed; ready: boolean }) => void): () => void;
  };
  /** The viewer's strict teammate attribution, which the chime follows like the count does. */
  strict: () => boolean;
  data: {
    onEvent(listener: (event: StoredEnvelope) => void): () => void;
  };
  theme: {
    getState(): { themeId: string; history: boolean };
    subscribe(
      listener: (
        state: { themeId: string; history: boolean },
        prev: { themeId: string; history: boolean },
      ) => void,
    ): () => void;
  };
}

/**
 * Feeds the global attention feed, live events and the current theme to the soundscape. The chime
 * follows the feed, so a new request in any project chimes once, and all that one reconnect
 * brings chimes once together; the tick and pop follow the selected project's events. Nothing
 * sounds until the viewer enables sound. Returns the disposer.
 */
export function connectSoundscape(
  soundscape: ChimingSoundscape,
  { attention, data, theme, strict }: SoundscapeSources,
) {
  const first = theme.getState();
  soundscape.setTheme(first.themeId);
  soundscape.setHistory(first.history);

  const news = createRequestNews();
  /** The reconnect a chime has played for. A city started anew counts again. */
  let rung: number | undefined;
  // Several requests in one update make one sound.
  const follow = (state: { feed: AttentionFeed; ready: boolean }) => {
    if (!state.ready) rung = undefined;
    const fresh = news(state, strict());
    const due = fresh.some(({ reconnect }) => reconnect === undefined || reconnect !== rung);
    // One that could not sound uses nothing up: what comes next for this reconnect may chime.
    if (due && soundscape.chime()) for (const { reconnect } of fresh) rung = reconnect ?? rung;
  };
  follow(attention.getState());

  const offAttention = attention.subscribe(follow);
  const offEvents = data.onEvent((event) => soundscape.handleEvent(event));
  const offTheme = theme.subscribe((state, prev) => {
    if (state.themeId !== prev.themeId) soundscape.setTheme(state.themeId);
    if (state.history !== prev.history) soundscape.setHistory(state.history);
  });
  return () => {
    offAttention();
    offEvents();
    offTheme();
  };
}
