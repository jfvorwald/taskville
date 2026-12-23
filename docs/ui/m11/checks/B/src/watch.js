// The JAQ Studios picture. It is built from the fixture's field-limited snapshots alone: no event,
// tool, file or command from the local story is reachable from here.
import { choreograph } from "./motion.js";
import { ago, tagger } from "./words.js";

const AREA = {
  dispatching: "dispatch",
  implementing: "workshop",
  testing: "test_lab",
  reviewing: "review",
  researching: "archives",
  documenting: "archives",
};
const up = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function createWatchStory(data) {
  const start = Date.parse(data.startsAt);
  const ms = (iso) => Date.parse(iso) - start;
  const { snapshots } = data;
  const projects = [];
  const cast = new Map();
  const log = [];
  const tag = tagger();
  const idOf = (rig, project, a) => `${rig.name}/${project.name}/${a.name}/${a.since}`;

  const sorted = [];
  for (const rig of snapshots[0].rigs) {
    for (const project of rig.projects) {
      projects.push({ id: project.name, name: project.name, home: projects.length, rig: rig.name });
      for (const a of project.agents) {
        if (a.kind === "session") sorted.push([idOf(rig, project, a), a]);
      }
    }
  }
  const tags = new Map(
    sorted
      .sort((x, y) => x[1].since.localeCompare(y[1].since))
      .map(([id, a]) => [id, tag(a.name, a.since)]),
  );

  for (const { atMs, rigs } of snapshots) {
    const seen = new Set();
    for (const rig of rigs) {
      for (const project of rig.projects) {
        const home = projects.findIndex((p) => p.name === project.name);
        for (const a of project.agents) {
          const id = idOf(rig, project, a);
          seen.add(id);
          let c = cast.get(id);
          const first = c === undefined;
          if (first) {
            c = {
              id,
              projectId: project.name,
              rig: rig.name,
              home,
              helper: a.kind === "helper",
              name: a.name,
              tag: tags.get(id),
              startedAt: a.since,
              bornAt: Math.min(ms(a.since), atMs),
              stops: [],
              halts: [],
              turns: [],
            };
            if (a.parent !== undefined) {
              c.parentId = idOf(rig, project, a.parent);
              c.parentTag = tags.get(c.parentId);
            }
            cast.set(id, c);
          }
          const last = c.turns.at(-1);
          if (last?.activity !== a.activity) {
            const since = first ? c.bornAt + 1 : atMs;
            c.turns.push({ atMs: since, activity: a.activity });
            if (AREA[a.activity] !== undefined)
              c.stops.push({ atMs: since, place: AREA[a.activity] });
            if (!first) log.push({ atMs, id, kind: "turn", word: a.activity });
            else log.push({ atMs: c.bornAt, id, kind: "start" });
          }
          if (a.needsSince !== undefined && c.halts.length === 0) {
            c.halts.push({ from: ms(a.needsSince), to: Infinity });
          }
        }
      }
    }
    for (const c of cast.values()) {
      if (!seen.has(c.id) && c.leavesAt === undefined) {
        c.leavesAt = atMs;
        log.push({ atMs, id: c.id, kind: "left" });
      }
    }
  }
  const motion = choreograph([...cast.values()]);
  const who = (c) =>
    c.helper
      ? { agent: c.id, text: c.name }
      : { agent: c.id, text: `The ${c.tag} ${c.name}`, tag: c.tag };

  function at(t) {
    const snap = snapshots.findLast((s) => s.atMs <= t) ?? snapshots[0];
    const agents = [];
    const needs = [];
    for (const c of cast.values()) {
      if (c.bornAt > t || motion.at(c.id, t) === undefined) continue;
      const word = c.turns.findLast((x) => x.atMs <= t)?.activity ?? "unknown";
      const need = c.halts.find((h) => h.from <= t);
      const stop = c.stops.findLast((s) => s.atMs <= t);
      agents.push({
        id: c.id,
        projectId: c.projectId,
        rig: c.rig,
        name: c.name,
        tag: c.tag,
        who: who(c).text,
        helper: c.helper,
        parentId: c.parentId,
        parentTag: c.parentTag,
        startedAt: c.startedAt,
        since: ago(t - c.bornAt),
        place: stop?.place ?? "home",
        mood: need ? "needs" : word === "unknown" ? "still" : "works",
        doing: need ? ["Needs you"] : [up(word)],
      });
      if (need !== undefined) {
        needs.push({
          id: `need:${c.id}`,
          agentId: c.id,
          projectId: c.projectId,
          rig: c.rig,
          since: need.from,
          waited: ago(t - need.from),
          say: [who(c), " needs you"],
          actions: [],
        });
      }
    }
    needs.sort((x, y) => x.since - y.since);
    return {
      t,
      agents,
      needs,
      rigs: snap.rigs.map((r) => ({
        name: r.name,
        status: r.status,
        seen: r.lastSeenAt.slice(11, 16),
      })),
      projects,
      log: log
        .filter((x) => x.atMs <= t)
        .map((x) => {
          const c = cast.get(x.id);
          const say =
            x.kind === "start"
              ? [who(c), " started in ", { project: c.projectId, text: c.projectId }, "."]
              : x.kind === "left"
                ? [who(c), ", a helper, has left."]
                : x.word === "unknown"
                  ? [
                      "What ",
                      { ...who(c), text: who(c).text.replace(/^The/, "the") },
                      " is doing now is unknown.",
                    ]
                  : [who(c), ` is now ${x.word}.`];
          return {
            key: `${x.kind}:${x.id}:${x.atMs}`,
            atMs: x.atMs,
            ago: ago(t - x.atMs),
            kind: x.kind,
            agentId: c.id,
            projectId: c.projectId,
            place: x.kind === "turn" ? AREA[x.word] : undefined,
            say,
          };
        })
        .sort((x, y) => y.atMs - x.atMs),
      counts: {
        total: agents.length,
        needs: needs.length,
        working: agents.filter((a) => a.mood === "works").length,
        resting: 0,
        failed: 0,
        still: 0,
      },
    };
  }

  return {
    at,
    motion,
    projects,
    durationMs: data.durationMs,
    changes: snapshots.map((s) => s.atMs),
    requests: [...cast.values()].flatMap((c) =>
      c.halts.map((h) => ({ atMs: h.from, agentId: c.id })),
    ),
  };
}
