// What the engine's page says of itself (apps/web sets `data-session` on the document), and what
// the person is told when a link did not pair.

export type PageState =
  | "paired"
  | "unpaired"
  /** The engine turned the link's code down. */
  | "refused"
  /** The exchange could not be finished. */
  | "failed"
  /** The page keeps a pairing and could not check it. */
  | "unchecked"
  /** No page: an HTTP error, or nothing loads there. */
  | "absent"
  /** A page that never said whether it is paired. */
  | "silent"
  /** The process that drew it died before it said so. */
  | "lost";

const MARKS: ReadonlyMap<string, PageState> = new Map([
  ["paired", "paired"],
  ["unpaired", "unpaired"],
  ["invalid_code", "refused"],
  ["pairing_network", "failed"],
  ["network", "unchecked"],
  ["storage", "failed"],
]);

/** The state for the page's mark. Without one of the known marks it has not answered yet. */
export function pageState(mark: string): PageState | "loading" {
  return MARKS.get(mark) ?? "loading";
}

const SENTENCES = {
  refused: "That link is invalid, already used, or expired. Get a new one and try again.",
  failed: "Pairing did not finish. Get a new link and try again.",
  unchecked:
    "The page there could not check the pairing it keeps, so nothing was changed. Taskville may be busy or starting: try again in a moment.",
  absent:
    "That engine has no page to show. Its web client may not be built: run pnpm taskville start where it runs, then try again.",
  silent:
    "The page there did not say whether it is paired. If Taskville runs from a checkout, build its web client again (pnpm --filter @taskville/web build), then try again.",
  lost: "The page stopped working while it loaded, several times in a row. Try again. If it stays so, restart the computer.",
} as const;

/** Said where the app's own engine did not bring its city back. */
export const LEFT_RUNNING =
  "The city did not come back. Its engine was left running, since agents may wait at it: try again in a moment. If it stays so, quit Taskville and start it again.";

export function whyNotPaired(state: Exclude<PageState, "paired">): string {
  // A page that still says "not paired" after a link did not get the code through.
  return SENTENCES[state === "unpaired" ? "failed" : state];
}
