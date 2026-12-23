// What the local page says at any millisecond, from recorded events only. The state comes from the
// repo's reducer; "just happened" comes from the events, as History reads them.
import { initialState, reduce } from "../../../../../../packages/domain/src/reducer/index.ts";
import { needsAttention } from "../../../../../../packages/domain/src/selectors/index.ts";
import { PLACES } from "./layout.js";
import { choreograph } from "./motion.js";
import { ago, code, count, fileName, plain, quote, tagger } from "./words.js";

export { plain };

const AREA = {
  dispatching: "dispatch",
  implementing: "workshop",
  testing: "test_lab",
  reviewing: "review",
  researching: "archives",
  documenting: "archives",
};
const BREAK_AFTER_MS = 90_000;
const FOLD_WITHIN_MS = 120_000;
const SPAWNS = new Set(["Agent", "Task", "spawn_agent"]);

// tool -> [now, bare, past, noun for folding]
const VERBS = {
  Read: ["reading", "read", "read", "file"],
  Edit: ["editing", "edit", "edited", "file"],
  MultiEdit: ["editing", "edit", "edited", "file"],
  Write: ["writing", "write", "wrote", "file"],
};

const helperArea = (role) =>
  /security/i.test(role) ? "security" : /review/i.test(role) ? "review" : undefined;
const cap = (say) => {
  const [first, ...rest] = say;
  const up = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  return [typeof first === "string" ? up(first) : { ...first, text: up(first.text) }, ...rest];
};

/** A call in words. `form` is 0 for now, 1 for the bare verb, 2 for the past. */
function callWords(call, form, privacy) {
  const verbs = VERBS[call.toolName];
  if (verbs !== undefined) {
    const file = call.filePaths?.[0];
    if (privacy || file === undefined) return [`${verbs[form]} a file`];
    return [`${verbs[form]} `, { file: true, text: fileName(file) }];
  }
  if (call.toolName === "Grep" || call.toolName === "Glob") {
    const verb = ["searching", "search", "searched"][form];
    return privacy || !call.summary ? [`${verb} the files`] : [`${verb} for `, quote(call.summary)];
  }
  if (SPAWNS.has(call.toolName)) {
    return [`${["sending out", "send out", "sent out"][form]} a helper`];
  }
  const verb = ["running", "run", "ran"][form];
  if (privacy || !call.summary) return [`${verb} ${call.toolName}`];
  // Codex records the command itself; Claude Code records the agent's own description of it.
  return call.codex ? [`${verb} `, code(call.summary)] : [`${verb} `, quote(call.summary)];
}

export function createStory(data) {
  const start = Date.parse(data.startsAt);
  const ms = (iso) => Date.parse(iso) - start;
  const { events, held } = data;
  const projects = data.projects.map((p, home) => ({ id: p.id, name: p.name, home }));

  // --- The cast, read once from the whole recording: names, tags, stops and halts. ---
  const cast = new Map();
  const tag = tagger();
  const guess = new Map(); // tool call id -> recorded as a guess
  for (const { atMs, stored: e } of events) {
    if (e.agentId === undefined) continue;
    let a = cast.get(e.agentId);
    if (e.type === "agent.registered") {
      if (a === undefined) {
        const helper = e.payload.kind === "subagent";
        const name = helper ? e.payload.role : e.payload.displayName;
        a = {
          id: e.agentId,
          projectId: e.projectId,
          home: projects.findIndex((p) => p.id === e.projectId),
          helper,
          name,
          codex: e.sourceId.startsWith("codex"),
          bornAt: atMs,
          stops: [],
          halts: [],
        };
        if (!helper) a.tag = tag(name, e.occurredAt);
        const area = helper ? helperArea(e.payload.role) : undefined;
        if (area !== undefined) {
          a.fixed = area;
          a.stops.push({ atMs: atMs + 1, place: area });
        }
        cast.set(a.id, a);
      }
      if (e.payload.parentAgentId !== undefined) a.parentId = e.payload.parentAgentId;
    }
    if (a === undefined) continue;
    if (e.type === "activity.started") {
      const area = a.fixed ?? AREA[e.payload.activity];
      if (area !== undefined) a.stops.push({ atMs, place: area });
      if (e.payload.heuristic) {
        const call = events.findLast(
          (x) =>
            x.atMs <= atMs && x.stored.agentId === a.id && x.stored.type === "tool_call.started",
        );
        if (call !== undefined) guess.set(call.stored.payload.toolCallId, e.payload.activity);
      }
    }
    if (e.type === "session.turn_ended") {
      const next = events.find((x) => x.stored.agentId === a.id && x.atMs > atMs);
      const until = next?.atMs ?? Infinity;
      if (until - atMs > BREAK_AFTER_MS) {
        a.stops.push({ atMs: atMs + BREAK_AFTER_MS, place: "break", rest: true });
      }
    }
    if (e.type === "request.opened") {
      const closed = events.find(
        (x) =>
          x.atMs >= atMs &&
          x.stored.type.startsWith("request.") &&
          x.stored.type !== "request.opened" &&
          x.stored.payload.requestId === e.payload.requestId,
      );
      a.halts.push({ from: atMs, to: closed?.atMs ?? Infinity });
    }
    if (e.type === "agent.finished") a.leavesAt = atMs;
  }
  for (const a of cast.values()) a.stops.sort((x, y) => x.atMs - y.atMs);
  const motion = choreograph([...cast.values()]);

  // --- State, folded by the real reducer and kept after every event. ---
  const folds = [Object.fromEntries(projects.map((p) => [p.id, initialState(p.id)]))];
  for (const { stored } of events) {
    const before = folds.at(-1);
    folds.push({ ...before, [stored.projectId]: reduce(before[stored.projectId], stored) });
  }
  const foldedAt = (t) => {
    let n = 0;
    while (n < events.length && events[n].atMs <= t) n += 1;
    return n;
  };

  const who = (id) => {
    const a = cast.get(id);
    return a.helper
      ? { agent: id, text: a.name }
      : { agent: id, text: `The ${a.tag} ${a.name}`, tag: a.tag };
  };
  const whoInside = (id) => {
    const a = cast.get(id);
    return a.helper ? who(id) : { agent: id, text: `the ${a.tag} ${a.name}`, tag: a.tag };
  };
  const inPlace = (place) => ({ place, text: PLACES[place].at });

  // --- The logbook: one entry per thing that happened, newest first, small steps folded. ---
  function logAt(n, t, privacy, openRequests) {
    const entries = [];
    const calls = new Map();
    const add = (entry) => {
      entries.push(entry);
      return entry;
    };
    for (let i = 0; i < n; i += 1) {
      const { atMs, stored: e } = events[i];
      const p = e.payload;
      const a = cast.get(e.agentId);
      if (e.type === "session.started") {
        add({
          key: `start:${a.id}`,
          atMs,
          agentId: a.id,
          kind: "start",
          say: [
            who(a.id),
            " started in ",
            { project: a.projectId, text: nameOf(a.projectId) },
            ".",
          ],
        });
      } else if (e.type === "tool_call.started") {
        const call = { ...p, codex: a.codex, guess: guess.get(p.toolCallId) };
        const place = placeAt(a, atMs);
        const kind = SPAWNS.has(p.toolName) ? "spawn" : "call";
        calls.set(
          p.toolCallId,
          add({ key: `call:${p.toolCallId}`, atMs, agentId: a.id, kind, call, place, open: true }),
        );
      } else if (e.type === "agent.registered" && p.parentAgentId !== undefined) {
        const spawn = entries.findLast((x) => x.kind === "spawn" && x.agentId === p.parentAgentId);
        if (spawn !== undefined) spawn.helperId = a.id;
      } else if (e.type === "tool_call.finished") {
        const entry = calls.get(p.toolCallId);
        if (entry === undefined) continue;
        entry.open = false;
        entry.phase = p.phase;
        if (entry.kind === "spawn") continue;
        entry.atMs = atMs;
        const earlier = entries.findLast(
          (x) =>
            x !== entry &&
            x.agentId === a.id &&
            x.kind === "call" &&
            !x.open &&
            x.phase === entry.phase &&
            x.call.toolName === entry.call.toolName &&
            VERBS[x.call.toolName] !== undefined &&
            atMs - x.atMs < FOLD_WITHIN_MS,
        );
        const between = entries.some(
          (x) =>
            x !== entry &&
            x !== earlier &&
            x.agentId === a.id &&
            x.atMs > (earlier?.atMs ?? 0) &&
            x.atMs <= atMs,
        );
        if (earlier !== undefined && !between) {
          entry.others = (earlier.others ?? 0) + 1;
          entries.splice(entries.indexOf(earlier), 1);
        }
      } else if (e.type === "agent.finished") {
        add({
          key: `back:${a.id}`,
          atMs,
          agentId: a.id,
          alsoId: a.parentId,
          kind: "return",
          say: [
            who(a.id),
            " came back to ",
            whoInside(a.parentId),
            ...(p.summary === undefined
              ? [". It left no summary."]
              : privacy
                ? ["."]
                : [": ", quote(p.summary)]),
          ],
        });
      } else if (e.type === "git.commit") {
        add({
          key: `commit:${p.sha}`,
          atMs,
          projectId: e.projectId,
          kind: "commit",
          say: [
            { project: e.projectId, text: nameOf(e.projectId) },
            " has a new commit",
            ...(privacy ? [". "] : [", ", quote(p.subject), ". "]),
            { aside: true, text: "Git doesn't say which agent made it." },
          ],
        });
      } else if (e.type === "session.turn_failed") {
        for (const x of entries) if (x.agentId === a.id && x.open) x.cut = true;
        add({
          key: `fail:${e.eventId}`,
          atMs,
          agentId: a.id,
          kind: "failed",
          say: [
            { ...who(a.id), text: `${who(a.id).text}'s` },
            " turn failed",
            ...(privacy || p.reason === undefined ? ["."] : [": ", quote(p.reason.text)]),
          ],
        });
      } else if (e.type === "session.turn_ended") {
        add({
          key: `end:${e.eventId}`,
          atMs,
          agentId: a.id,
          kind: "ended",
          say: [who(a.id), " finished its turn and is waiting for you to write."],
        });
      }
    }
    const waitingCalls = new Set(openRequests.map((r) => `${r.agentId} ${r.toolName}`));
    return entries
      .filter((x) => !(x.open && waitingCalls.has(`${x.agentId} ${x.call?.toolName}`)))
      .map((x) => ({
        key: x.key,
        atMs: x.atMs,
        ago: ago(t - x.atMs),
        kind: x.kind,
        agentId: x.agentId,
        alsoId: x.alsoId ?? x.helperId,
        projectId: x.agentId === undefined ? x.projectId : cast.get(x.agentId).projectId,
        place: x.kind === "call" ? x.place : undefined,
        say: x.say ?? callSentence(x, t, privacy),
      }))
      .sort((x, y) => y.atMs - x.atMs);
  }

  function callSentence(x, t, privacy) {
    const a = cast.get(x.agentId);
    const subject = a.helper ? [who(a.id), ", helping ", whoInside(a.parentId), ","] : [who(a.id)];
    if (x.kind === "spawn") {
      return x.helperId === undefined
        ? [...subject, " sent out a helper."]
        : [...subject, " sent out a helper, ", who(x.helperId), "."];
    }
    // Somebody still on the way is not "in the Workshop" yet.
    const there = !(x.open && motion.at(a.id, t)?.walking);
    const where = there && x.place in PLACES ? [" ", inPlace(x.place)] : [];
    const { call } = x;
    if (call.guess === "testing") {
      if (!x.open) {
        return [
          { ...who(a.id), text: `${who(a.id).text}'s` },
          " possible test run came back. ",
          { aside: true, text: "The result was not recorded." },
        ];
      }
      const how = privacy ? [] : [", with ", call.codex ? code(call.summary) : quote(call.summary)];
      return [...subject, " is possibly running tests", ...where, ...how, "."];
    }
    if (x.cut) {
      return [...subject, " was ", ...callWords(call, 0, privacy), " when its turn failed."];
    }
    if (x.open) return [...subject, " is ", ...callWords(call, 0, privacy), ...where, "."];
    const more =
      x.others > 0 ? [` and ${x.others} other ${x.others === 1 ? "file" : "files"}`] : [];
    const ending = x.phase === "failed" ? [". The call failed."] : ["."];
    return [...subject, " ", ...callWords(call, 2, privacy), ...more, ...where, ...ending];
  }

  const nameOf = (projectId) => projects.find((p) => p.id === projectId).name;
  const placeAt = (a, t) => {
    const stop = a.stops.findLast((s) => s.atMs <= t);
    if (stop !== undefined) return stop.place;
    const parent = cast.get(a.parentId);
    return parent === undefined ? "home" : placeAt(parent, a.bornAt);
  };

  // --- One agent's line. ---
  function doing(a, state, t, privacy) {
    const request = Object.values(state.requests).find(
      (r) => r.agentId === a.id && r.state === "open",
    );
    if (request !== undefined) {
      const input = held[request.id];
      if (request.toolName === undefined) {
        return { mood: "needs", say: ["Needs permission, reason unknown"] };
      }
      return {
        mood: "needs",
        say:
          privacy || input?.command === undefined
            ? [`Wants to use ${request.toolName}`]
            : ["Wants to run ", code(input.command)],
      };
    }
    const agent = state.agents[a.id];
    const calls = Object.values(state.toolCalls).filter((c) => c.agentId === a.id);
    const running = calls.findLast((c) => c.phase === "running");
    const move = motion.at(a.id, t);
    if (agent.finishedAt !== undefined) return { mood: "back", say: ["Bringing back its summary"] };
    if (agent.lastTurn === "failed") {
      const reason = lastPayload(a.id, "session.turn_failed", t)?.reason?.text;
      const short = reason?.split(":")[0];
      return { mood: "failed", say: [privacy || !short ? "Turn failed" : `Turn failed: ${short}`] };
    }
    if (agent.lastTurn === "ended" || agent.lastTurn === "idle_prompt") {
      return placeAt(a, t) === "break"
        ? { mood: "rest", say: ["On a break, waiting for your next message"] }
        : { mood: "rest", say: ["Finished its turn, waiting for you"] };
    }
    if (running !== undefined) {
      const call = { ...running, codex: a.codex };
      const test = guess.get(running.id) === "testing";
      if (move?.walking && move.to in PLACES) {
        const to = { place: move.to, text: PLACES[move.to].say };
        return {
          mood: "walks",
          say: test
            ? ["Going to ", to, ", possibly to run tests"]
            : ["Going to ", to, " to ", ...callWords(call, 1, privacy)],
        };
      }
      return {
        mood: "works",
        say: test ? ["Possibly running tests"] : cap(callWords(call, 0, privacy)),
      };
    }
    const last = calls.findLast((c) => c.phase !== "running");
    if (last === undefined) {
      const area = a.fixed;
      return {
        mood: "still",
        say: [
          area === "review" ? "Sent as a reviewer, nothing recorded yet" : "Nothing recorded yet",
        ],
      };
    }
    if (guess.get(last.id) === "testing") {
      return { mood: "still", say: ["Possible test run came back"] };
    }
    const call = { ...last, codex: a.codex };
    if (last.toolName === "Read") {
      return { mood: "still", say: ["Finished ", ...callWords(call, 0, privacy)] };
    }
    return { mood: "still", say: cap(callWords(call, 2, privacy)) };
  }

  const lastPayload = (id, type, t) =>
    events.findLast((x) => x.atMs <= t && x.stored.agentId === id && x.stored.type === type)?.stored
      .payload;

  function at(t, { privacy = false } = {}) {
    const n = foldedAt(t);
    const states = folds[n];
    const agents = [];
    const needs = [];
    for (const a of cast.values()) {
      if (a.bornAt > t || motion.at(a.id, t) === undefined) continue;
      const state = states[a.projectId];
      const line = doing(a, state, t, privacy);
      const session = Object.values(state.sessions).find((s) => s.agentId === a.id);
      const calls = Object.values(state.toolCalls).filter((c) => c.agentId === a.id);
      agents.push({
        id: a.id,
        projectId: a.projectId,
        name: a.name,
        tag: a.tag,
        who: who(a.id).text,
        helper: a.helper,
        parentId: a.parentId,
        parentTag: cast.get(a.parentId)?.tag,
        source: a.codex ? "Codex" : "Claude Code",
        startedAt: state.agents[a.id].firstSeenAt,
        since: ago(t - a.bornAt),
        folder: privacy ? undefined : session?.workingDirectory,
        place: placeAt(a, t),
        mood: line.mood,
        doing: line.say,
        guess: guess.has(calls.findLast((c) => c.phase === "running")?.id),
        tool: calls.findLast((c) => c.phase === "running")?.toolName,
        path: privacy ? undefined : calls.findLast((c) => c.phase === "running")?.filePaths?.[0],
      });
    }
    const openRequests = [];
    for (const p of projects) {
      const state = states[p.id];
      for (const need of needsAttention(state)) {
        const request = state.requests[need.requestId];
        openRequests.push(request);
        const input = held[request.id];
        const exact = input !== undefined && !privacy;
        const a = cast.get(need.agentId);
        const move = motion.at(a.id, t);
        const known = request.toolName !== undefined;
        needs.push({
          id: request.id,
          agentId: a.id,
          projectId: p.id,
          since: ms(need.since),
          waited: ago(t - ms(need.since)),
          say: known
            ? exact && input.command !== undefined
              ? [who(a.id), " wants to run"]
              : [who(a.id), ` wants to use ${request.toolName}`, "."]
            : [
                who(a.id),
                " needs permission. ",
                { aside: true, text: "What for was not recorded." },
              ],
          tool: request.toolName,
          command: exact ? input.command : undefined,
          words: exact ? input.description : undefined,
          stoppedAt: move?.stopped && move.to in PLACES ? move.to : undefined,
          hidden: input !== undefined && privacy,
          actions: exact ? ["allow", "deny", "open"] : ["open"],
        });
      }
    }
    needs.sort((x, y) => x.since - y.since);
    const mood = (m) => agents.filter((a) => a.mood === m).length;
    return {
      t,
      agents,
      needs,
      log: logAt(n, t, privacy, openRequests),
      projects,
      counts: {
        total: agents.length,
        needs: needs.length,
        working: mood("works") + mood("walks"),
        resting: mood("rest"),
        failed: mood("failed"),
        still: mood("still") + mood("back"),
      },
    };
  }

  return {
    at,
    motion,
    projects,
    durationMs: data.durationMs,
    statesAt: (t) => folds[foldedAt(t)],
    changes: [...new Set(events.map((e) => e.atMs))].filter((x) => x >= 0),
    requests: events
      .filter((e) => e.stored.type === "request.opened")
      .map((e) => ({ atMs: e.atMs, agentId: e.stored.agentId })),
  };
}

/** "Two need you" and the rest of the headline. */
export function headline(counts) {
  const { needs, total, working, resting, failed } = counts;
  const lead =
    needs === 0 ? "Nobody needs you" : needs === 1 ? "One needs you" : `${count(needs)} need you`;
  if (total === 0) return { lead, rest: "No agents here right now" };
  const parts = [`${working} of ${total} working`];
  if (failed > 0) parts.push(`${failed} failed`);
  if (resting > 0) parts.push(`${resting} waiting`);
  return { lead, rest: parts.join(", ") };
}
