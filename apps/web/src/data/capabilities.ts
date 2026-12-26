export interface ViewerContext {
  readonly surface: "browser" | "desktop" | "watch";
  readonly mode: "live" | "history";
  readonly paired: boolean;
  readonly connection: "connecting" | "live" | "stale" | "failed";
  readonly privacy: boolean;
}

/** What the page is shown on. `App` says it once, and everything below is handed it. */
export type Surface = ViewerContext["surface"];

export interface ViewerCapabilities {
  readonly answerRequests: boolean;
  readonly readCode: boolean;
  readonly openSessions: boolean;
}

const DENIED: ViewerCapabilities = Object.freeze({
  answerRequests: false,
  readCode: false,
  openSessions: false,
});

const HISTORY: ViewerCapabilities = Object.freeze({
  answerRequests: false,
  readCode: true,
  openSessions: false,
});

const LIVE: ViewerCapabilities = Object.freeze({
  answerRequests: true,
  readCode: true,
  openSessions: true,
});

/** Returns which actions the viewer can offer for further checks. */
export function viewerCapabilities(input: ViewerContext): ViewerCapabilities {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return DENIED;
  }

  const { surface, mode, paired, connection, privacy } = input;
  if (
    (surface !== "browser" && surface !== "desktop") ||
    paired !== true ||
    connection !== "live" ||
    privacy !== false
  ) {
    return DENIED;
  }

  switch (mode) {
    case "live":
      return LIVE;
    case "history":
      return HISTORY;
    default:
      return DENIED;
  }
}

/** Whether recorded text and paths are kept from being read: under privacy, and on a watch. */
export const withholds = (surface: Surface, privacy: boolean): boolean =>
  privacy || (surface !== "browser" && surface !== "desktop");
