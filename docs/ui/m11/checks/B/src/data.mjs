// Build-time only: serializes the merged fixture for the page. Events are the stored envelopes the
// engine would keep; the page folds them with the repo's reducer. Nothing here is written by hand.
import { loadMoment, watchEverydayAt } from "../../../../../../fixtures/moments/index.ts";

export function collect() {
  const moments = {};
  for (const name of ["quiet", "everyday", "busy"]) {
    const moment = loadMoment(name);
    // The exact input of a held request, which the real bridge keeps in memory for the card.
    const held = {};
    for (const source of moment.sources) {
      if (source.kind !== "bridge") continue;
      const opened = moment.events.find(
        (e) => e.atMs === source.atMs && e.stored.type === "request.opened",
      );
      held[opened.stored.payload.requestId] = source.payload.tool_input;
    }
    moments[name] = {
      startsAt: moment.startsAt,
      durationMs: moment.durationMs,
      projects: moment.projects,
      events: moment.events.map(({ atMs, stored }) => ({ atMs, stored })),
      held,
    };
  }
  const everyday = loadMoment("everyday");
  const times = [...new Set([0, ...everyday.events.map((e) => e.atMs)])].filter((ms) => ms >= 0);
  const snapshots = [];
  let last = "";
  for (const atMs of times.sort((a, b) => a - b)) {
    const rigs = watchEverydayAt(atMs);
    // `lastSeenAt` of a rig that is online is just the clock, so it is not a change.
    const key = JSON.stringify(rigs.map((r) => [r.name, r.status, r.projects]));
    if (key !== last || atMs === 29_000) snapshots.push({ atMs, rigs });
    last = key;
  }
  return {
    moments,
    watch: { startsAt: everyday.startsAt, durationMs: everyday.durationMs, snapshots },
  };
}
