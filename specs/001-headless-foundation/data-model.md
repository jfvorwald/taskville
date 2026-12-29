# Data Model: Headless Foundation

Derived from [spec.md](spec.md) Key Entities and ARCHITECTURE.md sections 2.2, 6,
and 7. Two layers: the **domain state** produced by the pure reducer, and the
**storage schema** that persists events and projections. Event names and payloads
are in [contracts/events.md](contracts/events.md).

## Domain state (packages/domain)

```text
ProjectState
  projectId, reducerVersion, head (last ingestSequence applied)
  agents:    Map<AgentId, Agent>
  teams:     Map<TeamId, Team>
  sessions:  Map<SessionId, Session>
  toolCalls: Map<ToolCallId, ToolCall>        (bounded, see below)
  tasks:     Map<TaskId, Task>
  activity:  Map<AgentId, AgentActivity>
  requests:  Map<RequestId, PendingRequest>
  commands:  Map<CommandId, Command>
  retired:   { agents, tasks, requests }      (counts dropped by retention)
```

| Entity | Fields | Rules |
| --- | --- | --- |
| Agent | `id`, `sourceId`, `sourceAgentId`, `displayName`, `role`, `kind`, `parentAgentId?`, `teamId?`, `connection`, `lastSeenAt`, `finishedAt?`, `toolCallCount`, `consecutiveToolFailures`, `lastTurn?`, `lastTurnAt?`, `lastTurnSessionId?` | Identity key is `(sourceId, sourceAgentId)`; never merged on `displayName`. `parentAgentId` only for `subagent`; `teamId` only for `lead` and `teammate`. `finishedAt` set by `agent.finished` (finished subagents are hidden by `status` unless `--all`) |
| Team | `id`, `leadAgentId`, `memberAgentIds[]`, `startedAt`, `endedAt?` | Members are the agents whose `teamId` equals the team ID, ordered by registration |
| Session | `id`, `agentId`, `sourceId`, `workingDirectory?`, `startedAt`, `endedAt?`, `reopenedAt?`, `lastStartAt?`, `lastTurnEventAt?`, `lastLiveWorkAt?`, `livePromptAt?`, `provenance` | An agent may have several open sessions. Owned by the first agent that names it and may own one: a `subagent`, or an agent that runs inside another agent's session (ID form `claude-code:<session>:<agent>` or `codex:<session>:<agent>`, such as in-process teammates and helpers, M2.13), never owns a session |
| ToolCall | `id`, `agentId`, `sessionId?`, `toolName`, `phase`, `filePaths[]`, `summary?`, `testRun?`, `evidenceIds[]`, `startedAt`, `finishedAt?`, `durationMs?` | Opened by `tool_call.started`, closed by `tool_call.finished`, or closed `unfinished` by a later boundary (see "Unfinished tool calls") |
| Task | `id`, `title`, `status`, `assignedAgentIds[]`, `relatedTaskIds[]`, `updatedAt`, `transitionWarning?` | `assignedAgentIds` ordered by assignment time |
| AgentActivity | `agentId`, `sessionId?`, `taskId?`, `activity`, `heuristic`, `since`, `latestEvidence?`, `openSessionCount` | Primary activity = most recently started open session's activity |
| PendingRequest | `id`, `agentId`, `sessionId?`, `kind`, `toolName?`, `inputPreview?`, `reason?`, `heuristic?`, `answerable`, `unheldBridge?`, `openedAt`, `expiresAt?`, `resolvedAt?`, `unheldEndedAt?`, `heldExpiredAt?`, `holdEndedAt?`, `restartedAt?`, `state`, `late`, `permissionCorrelation?`, `noticePromptId?`, `namedTelemetryPromptId?`, `hasMergedNotice?`, `mergedRequestIds`, `mergedBridgeRequestIds?`, `mergedBridgePromptId?` | See "Requests and commands" |
| BridgeAlias | `projectId`, `agentId`, `sessionId`, `openedAt`, `promptId?`, `closedAt?`, `retired?` | Stored by request ID in `bridgeAliases` for a folded bridge call |
| ClosedBridgeAlias | `projectId`, `agentId`, `sessionId`, `openedAt`, `closedAt`, `promptId?` | A wait from a retired request in `closedBridgeAliases`. It has no request ID or answer controls. |
| Command | `id`, `type`, `requestId`, `payload`, `status`, `idempotencyKey`, `updatedAt` | Projection of `command.*` events; none are emitted in this feature |
| Attention (derived, not stored) | `agentId`, `level`, `kind`, `reason?`, `since`, `requestId?`, `heuristic`, `waitUncertain?` | Output of the `attention(state, now)` selector; see "Attention rules" |

`reason` values in state are always the stored form `{ text, masked, truncated }`
(FR-017): masked by the redaction module, then cut to 280 characters.

**Bounded state (SC-006).** The projection keeps open ToolCalls plus the most
recent finished ToolCall per agent; older finished calls stay in the event log and
are served by the agent feed in M5. Counters (`toolCallCount`,
`consecutiveToolFailures`) carry what the reducer needs from the rest.

**Retention (M2.16, decision #202 D1 default).** Closed and finished records are
kept in the projection only while they are among the newest, so state stays bounded
however long a project runs. The event log keeps everything, and history (M6) reads
the log, not the projection. After every event, as the last step of `reduce`:

- **Finished agents** (`finishedAt` set) beyond the newest
  `RETAIN_FINISHED_AGENTS` (50), ordered by `finishedAt` then ID, are dropped. An
  agent is never dropped while an unfinished agent names it as `parentAgentId`,
  while it leads a team that has not ended, while it has an `open` request, or while
  it has a running tool call. Dropping an agent also drops its activity, its tool
  calls, the sessions it owns, and its place in team member lists.
- **Terminal tasks** (`completed`, `failed`, `cancelled`) beyond the newest
  `RETAIN_TERMINAL_TASKS` (50), ordered by `updatedAt` then ID, are dropped.
  Activity that names a dropped task keeps its `taskId`.
- **Closed requests** (state not `open`) beyond the newest `RETAIN_CLOSED_REQUESTS`
  (50), ordered by opening time then ID, are dropped. Use the original
  `permissionCorrelation.openedAt` for a correlated bridge and `openedAt`
  otherwise. An earlier notice can extend the displayed wait without making
  a recent bridge answer fall out of the projection. If a folded call is
  still waiting when the displayed request is dropped, keep just its
  matching evidence with `retired: true` until that wait ends. Once both
  the request has retired and the call has closed, move its wait interval
  to `closedBridgeAliases`. This releases the request ID for reuse. Keep
  up to 50 nonempty closed intervals in total across both alias collections,
  ordered by closing time with a deterministic tie break. Outstanding waits
  do not count against this limit.
- `retired` counts what was dropped (`agents`, `tasks`, `requests`), so totals stay
  countable: totals are the kept records plus `retired`.

The rule reads only state, never a clock, so replay and a resumed checkpoint give
the same state and `stateHash`. An event that names a dropped record afterwards
(for example a very late event for a subagent dropped long ago) is applied like an
event for a record never seen: it creates a new record, and `retired` is unchanged.

**Unfinished tool calls (M2.13).** A `tool_call.started` may never get its
`tool_call.finished`: a permission denied by a hook or answered No in the terminal
fires no PostToolUse (spike S-1), and internal helper agents never do (S-2). Such a
call is closed with phase `unfinished` (never `succeeded` or `failed`) and
`finishedAt` set to the closing event's time, by the first of:

- the owning agent's own `session.turn_ended`, `session.turn_failed`,
  `session.prompt_submitted`, or `session.ended` in the call's session (or any of
  them, for a call with no session), or its `agent.finished`;
- for a call of an unregistered agent (never seen in `agent.registered`, as with
  helper agents): the same boundary events from the agent that owns the call's
  session;
- `session.ended` of the call's session, from any agent;
- `session.started` of the call's session when it starts again after an end, for calls that
  started before it.

A registered agent's running call is never closed by another agent's turn (a
background subagent keeps running after its parent's Stop). Closing does not change
`toolCallCount` (counted at start) or `consecutiveToolFailures`, and does not clear
`lastTurn`. A later `tool_call.finished` for an `unfinished` call is applied: the
recorded result replaces `unfinished`. Retention is unchanged: an `unfinished`
call counts as finished, so the projection keeps at most
`MAX_OPEN_TOOL_CALLS_PER_AGENT` running calls plus the latest finished call per
agent; when one boundary closes several calls, the latest started one is kept.

### Enumerations

- `Agent.kind`: `session`, `subagent`, `lead`, `teammate`
- `connection`: `connected`, `disconnected`, `unknown`
- `Task.status`: `queued`, `assigned`, `running`, `blocked`, `awaiting_input`,
  `reviewing`, `completed`, `failed`, `cancelled`, `unknown`
- `activity`: `idle`, `implementing`, `testing`, `reviewing`, `researching`,
  `documenting`, `dispatching`, `handing_off`, `waiting`, `unknown`
- `ToolCall.phase`: `running`, `succeeded`, `failed`, `unfinished` (domain only: no result was recorded before a boundary closed it; never an input value)
- `Attention.level`: `needs_you`, `trouble`, `waiting`
- `Attention.kind`: for `needs_you`, the request kind (`permission`, `elicitation`,
  `input`); for `trouble`, `stop_failure`, `tool_failures`, `silent`; for
  `waiting`, `turn_ended`, `idle_prompt`
- `PendingRequest.kind`: `permission`, `elicitation`, `input`
- `PendingRequest.state`: `open`, `answered_here`, `answered_elsewhere`, `expired`
- `Command.status`: `requested`, `delivered`, `succeeded`, `failed`, `expired`,
  `unsupported`
- `Agent.lastTurn`: `ended`, `failed`, `idle_prompt`

Any source value not in an enum is stored as `unknown` with the original preserved
in `sourceValue` (Principle IV). The attention, request, and command enums are
produced by the engine and the reducer, not taken from sources, so they have no
`unknown` member.

### Task state transitions

```text
queued -> assigned -> running <-> blocked
                       running <-> awaiting_input
                       running -> reviewing -> running | completed
any non-terminal -> failed | cancelled | unknown
terminal: completed, failed, cancelled
```

Transitions outside this graph (including leaving a terminal status) are applied,
because the source is the authority, but flagged with a `transitionWarning` on the
task so the UI can surface them later. Task statuses are task data only; they never
raise attention by themselves.

`Task.completedByAgentId` optionally records the envelope actor of the latest
`task.status_changed` to `completed`. An actorless completion or a later
non-completed status (including `task.assigned`) clears it. It never changes
`assignedAgentIds`. It is retained with the task in JSON snapshots and replay.

### Connection vs activity

`agent.disconnected` changes `connection` only. Activity, task, and attention are
retained. Nothing auto-fails on disconnect.

### Requests and commands

PendingRequest and Command are projections of `request.*` and `command.*` events;
there is no other way to change them (ARCHITECTURE.md section 6).

- A live `request.opened` creates an open request. The only source that
  can make it answerable is the engine's `taskville:bridge`. A request from
  `taskville:bridge-unheld` or from telemetry can still require the user's
  attention. Neither gives the viewer a hook response to send.
- **One prompt, one signal.** In a project, ordinary permission records
  merge by session, agent and tool name, including two absent tool names.
  Requests without a session stay separate. So do two actual holds or two
  guessed teammate prompts. A named bridge request and a guessed teammate
  request stay separate, even if they report the same tool. An answer to the
  bridge cannot answer the guess. Before merging, compare each bridge's prompt
  ID, falling back to the known ID of a folded bridge call in
  `mergedBridgePromptId` or the prompt ID recorded by a notice. These
  fallback IDs can veto a merge but cannot establish a match after an answer.
  Different known prompt IDs on Claude bridges and different known turn IDs
  on Codex bridges keep the calls separate even for the same tool. A Codex
  bridge records the original opening time for comparison with spooled
  completions. Its turn ID can rule out a conflicting call. A Codex bridge
  never absorbs a nameless Claude notice.
  The held ID and input take precedence. For a live named permission from
  the unheld bridge, `unheldBridge` preserves the engine ID and masked preview
  over ordinary same-tool telemetry. Keep the first opening time. This flag
  never makes a request answerable. Keep aliases in `mergedRequestIds`.
  Two unheld bridge calls of one agent whose previews differ are two requests,
  each with its own signal and its own answer (M11.28).
  A second bridge call folded into a record is also listed in
  `mergedBridgeRequestIds`. Its terminal outcome cannot close the other
  call. A folded bridge record cannot absorb a nameless notice. Each
  compatible call active when the notice occurred can rule out a match to
  another bridge, even if the decision is already visible when the notice
  arrives. Compare the original project, agent, session, prompt and wait of
  each call separately. A pending call can rule out a match even if its
  opening timestamp is later than the notice. The clock can step back
  between events. This also applies to folded calls. A known conflicting
  prompt rules out that call.
  A spooled completion earlier than a still-waiting unheld call cannot
  close the group. On restart, expire each outstanding bridge alias once,
  even when its displayed request was answered or retired. A closed
  interval can prevent a match only for a notice that occurred during
  the wait. It cannot establish a match or trigger another expiry.
- A live Claude Code `permission_prompt` notice has no tool name. Recognize
  the core mapper's source and pair of event and request IDs. These fields
  describe the observation. A producer with the ingest grant can supply the
  same fields through a batch or submit the raw hook. Either can affect the
  visible wait and matching hints. Neither grants a hold, supplies its exact
  input or authorizes a decision. Exclude guessed teammate prompts, unrelated
  telemetry and spooled events. In either order,
  join the notice only to a unique compatible named Claude bridge record
  for the same project, session and agent. A known prompt conflict vetoes a
  match. Preserve the bridge ID, input and actual hold status. Show the
  earliest wait in `openedAt`, including every notice in a group that
  joins the bridge. Use the original bridge time in
  `permissionCorrelation` to exclude older spooled completions. Store the
  first known notice prompt in `noticePromptId` to rule out a different
  prompt while open. Keep the bridge's own prompt ID separate. A single
  notice without a prompt ID can match one unambiguous open hold.
  `hasMergedNotice` records that a bridge has already taken a notice, even
  when the notice has no prompt ID. A second bridge call then stays separate,
  even in the same turn. Additional notices can join that open
  record only with the same known prompt ID on all the notices. Apply the
  same rule when the notices fold before the bridge arrives. Keep the other
  distinct occurrence times in `permissionCorrelation.foldedNoticeTimes`
  while a group is eligible. If any member falls within a competing wait,
  the group remains separate. Check the individual times, since a wait can
  fall entirely between two notices without overlapping either. Two nameless
  notices still fold together even if their prompt IDs conflict. That group
  cannot join a bridge for either prompt. A bridge that
  cannot accept another notice still counts when checking for ambiguity.
  If one named ordinary observation and one mapped notice arrive before
  the matching bridge, keep both observations under the bridge ID in either
  order. Preserve their IDs and earliest wait. A live named Claude observation
  keeps its known prompt in `namedTelemetryPromptId`. A group with conflicting
  named prompts stores `null`. A conflict with the notice or bridge, or within
  the group, prevents a bridge merge. Named observations alone cannot establish
  a match after an answer.
  A guessed teammate request,
  another bridge or a request for a different tool stays separate.
  When both a generic tool-less signal and a unique compatible bridge are
  open, attach an incoming mapped notice to the bridge. The generic signal
  remains independent. If the generic signal and notice already folded before
  the bridge arrived, keep their group separate. In both cases, answering
  the bridge leaves the generic signal visible and preserves all the IDs.
- An open wait that precedes a notice in the event log can explain it even
  if a clock adjustment puts the notice first by time. Keep the opening
  sequence of each bridge call and the latest sequence in a notice group.
  When one held call has the same recorded prompt and only unheld calls
  prevent a match, `deferredNoticeMatch` remembers that hold, the competing
  call IDs and the receipt time. The notice stays visible on its own.
  If exact outcomes later show that all competitors ended at or before
  the first notice, check the entire group against the original hold again.
  A group that overlaps a competing wait remains separate. An answer can
  precede this check only when every notice occurred before the answer.
  Grouping never reopens a call or grants permission.
- Only a live engine resolution supplies `resolvedAt`. A notice delivered
  after resolution needs the same recorded prompt ID on both original
  events. Its occurrence must be at or after the bridge opening and strictly
  before the resolution. Keep an inconclusive notice independently visible
  without answer controls. An inferred completion or expiry can supply
  `unheldEndedAt` for an unheld Claude call. A held Claude call can
  record `heldExpiredAt` when it expires. Each limits the period of
  ambiguity, excluding the endpoint. Neither can establish a match
  after closure, save for a request with `restartedAt`: closed by inference, it
  records when in `unheldEndedAt` (the closing event's own time), and a delayed
  notice of the same known prompt that occurred before then folds into it. For a
  request with `restartedAt` the known prompt is the one its own hook named,
  never one taken from a folded notice. The notices folded into it end with it,
  however it ends, and one that joins after it ended is recorded as ended, so
  splitting it out again never reopens a wait.
- A request closes as `answered_elsewhere` when the next event from the same
  session arrives (`tool_call.finished`, `session.turn_ended`,
  `session.turn_failed`, `session.prompt_submitted`, `session.ended`) and the
  request was not answered here. For a telemetry request (not answerable), decision
  #184 D1 (default) narrows this: `tool_call.finished` and `session.turn_failed`
  close it only when they come from the agent that owns the request;
  `session.turn_ended`, `session.prompt_submitted`, and `session.ended` close it
  from any agent in the session. Subagents and in-process teammates share their
  lead's session (S-2), so this keeps a subagent's unrelated tool call from closing
  its lead's prompt. A bridge-held request is never closed by a same-session
  event (decision #116): only the engine closes it, from a matching PostToolUse or a
  closed hook (M4), `request.resolved`, or `request.expired`. `request.resolved` (engine only) closes it as
  `answered_here` or `answered_elsewhere`; `request.expired` (engine only) ends the
  hold, and closes the request as `expired` unless it says that the request still
  waits (below).
- `request.expired` and where the request still waits (M11.58). `stillWaits: "yes"`:
  the bridge gave up a hold without an answer (the window ran out, or the
  connection was lost). `stillWaits: "possibly"`: the engine wrote it at a start,
  and nothing says whether the request was answered while it was away. Either way
  the request stays `open` with `answerable: false` and keeps `openedAt`;
  `holdEndedAt` records the end of a hold the bridge had, and `restartedAt` the
  first start over it. One with `holdEndedAt` is otherwise treated as a held
  request: it is closed and merged as before.
- A request with `restartedAt` is shown as a guess ("Possibly needs you", and
  `possibly` for a watch), though `heuristic` is not set, so strict teammate
  attribution does not set it aside. Because it is a guess, it closes as
  `answered_elsewhere` on the first sign that its agent went on, whichever rules
  applied before: `tool_call.started` or `finished`, `session.started`,
  `prompt_submitted`, `turn_ended`, `turn_failed` or `idle_prompt`,
  `agent.finished` or `activity.ended`, of the same session and agent; and
  `session.ended` of its session from any agent. A `late` event counts only if it
  occurred no earlier than the request was opened. No other request is merged
  into or with it, except a `permission_prompt` notice where both name the same
  prompt ID; any other notice is a wait of its own. Closed that way it has no
  `resolvedAt`, so no outcome is claimed for it: how it was answered is not
  known. A notice folded into the
  request and split out again later gets its `restartedAt`. On a watch page,
  where `possibly` is all that is sent, strict attribution does set it aside.
- The attention record of such a request has `waitUncertain: true`, apart from
  `heuristic`, which keeps its meaning: who asks was guessed. No speech bubble is
  made of that record, and a browser notification of it says "Possibly needs
  you": one raised earlier is replaced, silently, and a notice counting many
  waits as certain is closed.
- At start the engine writes `request.expired` for every open request and folded
  bridge alias. It omits `stillWaits`, which closes the request, for an alias, and
  where the computer was started since the request was opened: no session outlives
  that. It knows by the boot ID (Linux, WSL2: `/proc/sys/kernel/random/boot_id`;
  macOS: `kern.bootsessionuuid`), which it keeps in `boot-id` in the home,
  read only as a plain file of the engine's own account (POSIX) and written as a
  new 0600 file renamed over the old name, so a link there is neither read
  through nor written through. Where
  either start cannot name its boot (Windows, or the first start with this rule),
  the request must be older than the uptime by more than one hour. A request kept
  over an earlier start is written again only to close it in this way. The answer
  is in the event, so a replay never asks the computer.
- A held response that ends unanswered leaves its request open and visible. The
  bridge marks the request released, in memory, only when it takes the response
  away itself (its monotonic hold timer, or a fall-through back to the terminal,
  including a request it never held), with the project's ingest head at that
  moment. A connection the client closed is not a release, and neither `expiresAt`
  nor wall-clock time ever is. It then appends `request.resolved` with
  `answered_elsewhere` and no `decision` on a later turn boundary from the owning
  telemetry source (`session.turn_ended`, `session.turn_failed`,
  `session.prompt_submitted`, `session.ended`, and for a helper or teammate its own
  `agent.finished` or `activity.ended`) that was newly accepted, not
  `late`, received after the release, committed above that head, and names the
  request's project, session and agent. The end of a Codex turn counts only for a
  request of that turn. A request still held, one folded into
  another record, and a session that lost a tracked request are left open. A
  boundary never stands in for another agent's: a lead's does not close its
  helper's request. A restart forgets the mark, and the rule for a request with
  `restartedAt` applies.
- A live Claude Code tool completion from the core mapper carries
  the tool use ID but omits the input needed to distinguish bridge requests.
  For an unheld Claude bridge call, including one folded into a different
  request, wait for the bridge's own `request.resolved` event. The bridge
  compares the original input, tool, prompt, agent, session and project on
  the accepted hook. Only a unique successful match closes that call.
  A failed tool event supplies no terminal permission decision. The Claude
  observer requires every emitted event to be newly accepted. Before
  asynchronous project lookup the source reads the project heads. Only
  calls already recorded at the resolved project's head at receipt can
  participate in matching. Each opening must also precede the first
  committed event of that hook. Compare the individual call's sequence
  even when it shares a displayed request. A successful
  SendMessage without a usable tool use ID can emit just a team message.
  A conflicting completion alongside an accepted team message cannot
  resolve the call. If the outcome write rolls back, the engine retries it
  once with the same event identity and times while the bridge remains active.
  If both writes fail, a fresh accepted observation can match again. The
  original held hook falls through without an answer. Ordinary
  telemetry notices and spooled events keep their existing rules.
- A live Codex tool completion closes an unheld Codex bridge request no more than
  a Claude Code one does. The bridge records `request.resolved` when a
  `PostToolUse` matches exactly one request and one open call of the same session,
  turn, agent, tool and input without its description. When it cannot tell, the
  request stays open until the turn ends, a new prompt or the session's end.
  Spooled completions keep their existing rules (M11.27).
  A later inferred session boundary cannot shorten a closed alias interval.
  A live prompt, turn end, failed turn or session end closes the corresponding
  pending unheld wait even when the clock steps back. A later engine outcome
  still supplies its own resolution time. The earlier endpoint limits ambiguity.
  When the clock steps back, preserve the actual engine event time. A
  matched alias that closes at or before its opening has no nonempty wait
  interval to retain and cannot expire again at startup.
- A `late` `request.opened` is recorded with `late: true` and state `expired`; it
  never opens a request and never produces `needs_you`.
- A Command moves through `requested -> delivered -> succeeded | failed | expired`
  or straight to `unsupported`, one `command.*` event per transition. Acknowledgment
  (`delivered`) is not completion. A command whose request is no longer `open` ends
  `failed`; one whose decision missed the still-open hook response (hold window
  ended) ends `expired` (ARCHITECTURE.md sections 6 and 9.2).

### Attention rules (selector `attention(state, now)`)

`now` is injected (engine clock live, replay clock in history). Attention is never
stored in reducer state and is not part of `stateHash`.

| Level | Kind | Raised when | Cleared when | Heuristic |
| --- | --- | --- | --- | --- |
| `needs_you` | request kind | An `open` PendingRequest exists for the agent; `requestId` set | The request leaves `open` | no |
| `trouble` | `stop_failure` | `session.turn_failed` is the agent's latest turn event | A later `session.prompt_submitted` or successful `tool_call.finished` | no |
| `trouble` | `tool_failures` | `consecutiveToolFailures >= 3` | A succeeded tool call resets the counter | no |
| `trouble` | `silent` | The agent is connected, or its connection is unknown and it is working with live work seen (below). It is not closed, holds no `needs_you` or `waiting` record, and `now - lastSeenAt` exceeds the threshold (default 10 min) | Any event from the agent | yes |
| `waiting` | `turn_ended` | `session.turn_ended` is the agent's latest turn event, and the agent is not a `teammate` (a teammate's turn ending means idle, not waiting on you; M2.13) | Next prompt or tool call | no |
| `waiting` | `idle_prompt` | `session.idle_prompt` is the agent's latest turn event | Next prompt or tool call | no |

An agent can hold several records; `needs_you` sorts first, then `trouble`, then
`waiting`, each by `since` ascending. The `reason` of a `needs_you` record is the
request's stored `reason`; a heuristic record's reason is generated text such as
"quiet for 12 min" and is labeled heuristic.

A main session never reports a connection. For one, silence needs evidence of current work: an
open session with `lastLiveWorkAt`, the time of the latest live tool or working activity start
that Claude Code or Codex reported for the session's own agent. A turn event or a new start of
the session clears it, unless the work started later. Work from before the session's latest turn
event (`lastTurnEventAt`) never sets it, nor do late events, transcripts and helpers. Nothing
infers a connection from it. The browser reports no silence while it is disconnected itself.

A prompt that Claude Code or Codex reported live for the session's own agent is kept as
`livePromptAt`. While the session is open and no later turn event follows it, the agent's
presence is `working`, before the first call too, unless something that stands before observed
work applies (an open request, a turn result, waiting or idle). It is not evidence for silence.

A session starts again when `session.started` is newer than its recorded end (`reopenedAt`). Its
earlier run then no longer describes the agent: its turn result and running calls go, and the
failure count returns to 0 unless another session of the agent is open. An event of that session
older than `reopenedAt` is history whenever it arrives. A turn result belongs to its session
(`lastTurnSessionId`), so a wait in one session does not hide a tool running in another. An end
older than the latest start of an open session (`lastStartAt`) does not close it.

An agent is closed when it has finished (`finishedAt`), or it owns sessions and its
`openSessionCount` is 0. A helper owns no session, so its parent's session ending does not
close it. A closed agent raises only its `needs_you` records: no `trouble` and no `waiting`.
It has no body in the city and is not counted as active; an open request keeps its own row
in the agent list.

## Storage schema (apps/engine/src/storage, SQLite)

Opened with the `node:sqlite` `Database` and `Statement` classes (not the
deprecated `*Sync` aliases), WAL mode, explicit `BEGIN IMMEDIATE` / `COMMIT`.

```text
schema_migrations(version INTEGER PK, applied_at TEXT)

projects(
  id TEXT PK, name TEXT NOT NULL, created_at TEXT NOT NULL,
  roots_json TEXT NOT NULL DEFAULT '[]',
  builtin INTEGER NOT NULL DEFAULT 0,
  head INTEGER NOT NULL DEFAULT 0)

events(
  project_id TEXT NOT NULL REFERENCES projects(id),
  ingest_sequence INTEGER NOT NULL,
  event_id TEXT NOT NULL UNIQUE,
  source_id TEXT NOT NULL,
  source_event_id TEXT NOT NULL,
  source_sequence INTEGER,
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  type TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  provenance TEXT NOT NULL CHECK (provenance IN ('live','imported','demo')),
  content_hash TEXT NOT NULL,
  envelope_json TEXT NOT NULL,
  PRIMARY KEY (project_id, ingest_sequence),
  UNIQUE (project_id, source_id, source_event_id))

projections(
  project_id TEXT PK REFERENCES projects(id),
  reducer_version INTEGER NOT NULL,
  head INTEGER NOT NULL,
  state_hash TEXT NOT NULL,
  state_json TEXT NOT NULL)

pairings(
  id TEXT PK, secret_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL, last_used_at TEXT)
```

- `events` is insert-only; the engine has no UPDATE or DELETE statement for it.
- `projects.head` and `projections.head` are written in the same transaction as
  the events they cover, so `snapshot` returns `(state, head)` atomically.
- On boot, any project whose `projections.reducer_version` differs from the code's
  `REDUCER_VERSION` is rebuilt from `events` ordered by `ingest_sequence` before the
  HTTP server starts listening.
- The built-in Unsorted project (`id = 'unsorted'`, `builtin = 1`) is created at
  first boot with its `project.created` event, and cannot be removed.
- `pairings` stores only a SHA-256 of each browser session secret;
  `taskville unpair` deletes all rows.
- PendingRequest and Command projections live in `projections.state_json` in this
  feature. The `pending_requests` and `commands` tables listed in ARCHITECTURE.md
  section 7.4, and `checkpoints`, `archives`, and `settings`, are added by the
  milestones that need them (M4, M6, M8) and are written only by projection.
- Evidence bodies go to a separate `evidence.db` (M2.06), not this file.

## Validation rules (FR-001 to FR-019)

| Rule | Where |
| --- | --- |
| `schemaVersion === 1`, known `type`, payload matches type schema | protocol, at ingest |
| `projectId` names an existing project (added with `taskville project add`, or the built-in `unsorted`); otherwise `unknown_project` and nothing is created (FR-011) | engine ingest |
| `type` is not engine-only (`project.*`, `request.resolved`, `request.expired`, `command.*`); otherwise `engine_only_type` | engine ingest |
| `sourceId` does not start with `taskville:`; otherwise `reserved_source` | engine ingest |
| `sourceId`, `sourceEventId` non-empty, <= 200 chars | protocol |
| `occurredAt` ISO-8601 with offset | protocol |
| `provenance` must equal `demo` when `sourceId` starts with `demo:` and vice versa | engine ingest |
| Batch size <= 5,000 events, body <= 5 MB | engine http |
| Every payload string except IDs, enums, and timestamps (events.md "Masking") has control characters stripped and secrets masked before commit; `reason` is then cut to 280 characters and stored as `{ text, masked, truncated }` (FR-017); input `reason` longer than 4,000 characters is rejected as `invalid_payload` | protocol transform, engine ingest (redaction module, M1.20) |
| `content_hash` is computed over the client-supplied fields after masking but **before** the 280-character truncation (engine-assigned fields excluded). Two reasons that differ only after character 280 therefore hash differently and are a conflict, not a duplicate, while the unmasked text is never persisted in any form, not even as a hash input | engine ingest |
