# Taskville architecture

Status: proposed architecture, revision 3 (October 30, 2026). It describes a system to build; nothing here exists yet. Revision 2 made live mode the center of the product, added stuck-agent interaction and the first fun features, and simplified history. Revision 3 is a technology review: versions were checked against current releases, two components were switched, and a few gaps were filled (section 5.1). Section 16 lists what changed and why.

Governing principles: [constitution](.specify/memory/constitution.md) v1.2.0. Visual reference: [UI models](docs/ui/README.md).

## 1. Product intent

Taskville is a quiet, live 3D city where block-shaped agents visibly work, hand off tasks, and ask for help. It is meant to sit on a second monitor. A glance answers three questions: who is working, who is waiting, and who needs me. When an agent needs you, it stops and raises an amber hand. A ring marks its position. Select the agent to inspect the request and the available actions.

**Live is the default and the priority.** History is a secondary mode one click away, with an obvious way back to live.

First release scope:

- Live 3D city with block buildings and block humanoid agents that walk between work areas.
- Four themes: cyberpunk, steampunk, solarpunk, Frutiger Aero.
- Requests keep the agent’s project colors. The raised hand and ring take priority over built-in quips and emotes.
- Answer Claude Code permission prompts (allow or deny) from the city, and jump to an agent's session.
- Day/night lighting from the viewer's local time zone, with a setting to turn the cycle off.
- Small celebrations for completions, handoffs, and merges.
- Optional soundscape with a needs-you chime, off by default.
- History mode: replay what the city recorded. Git and transcript imports follow right after the first release.
- A headless engine that works with no browser, plus a CLI.
- Local, single user, multiple projects, multiple viewer tabs.

Out of the first release: typed replies to agents (planned next, see 9.4), AI-written quips, weather, a growing skyline, idle wandering (Break time follows as M9, see below), mascots, hosted multi-user operation, arbitrary third-party overlay code. Taskville observes agents and relays a few explicit commands. It is not a scheduler or an orchestrator.

After the first release, **Break time** (M9, owner request 2026-11-07, [design](docs/superpowers/specs/2026-11-07-break-time-design.md)) lets waiting agents take breaks at a bar, a smoke corner and the plaza, and chat about made-up news. Sections 2.2 and 2.3 describe it where it changes the live view.

## 2. Live experience

![Current direction: minimal 3D city in four themes](docs/ui/01-minimal-3d-city.png)

The [living miniature](docs/superpowers/specs/2026-12-23-living-miniature-design.md) is the M11 target (owner decision #566). The plate sets the atmosphere. Study A sets the layout. Courier and Pip replace its figures. The two request signals in section 1 and the presentation wording in 8.1 follow #571.

### 2.1 City vocabulary

| Element | Meaning | Behavior |
| --- | --- | --- |
| City | All local projects | One stable street plan, independent of the project filter and theme. Each project has a name, mark and color. |
| Building | Shared work area | Label Dispatch, Workshop, Test Lab, Review, Security and Archives even when empty. A destination describes the kind of activity. |
| Courier | Session, including a teammate | Preserves the recorded display name. Add the shortest stable distinguishing folder, start time or named title. The inspector preserves the full identity. |
| Pip | Recorded helper | Smaller, round visor and antenna. Show the recorded parent when known. |
| Street | Suggested route | A dotted path and destination explain a walk. Only recorded transfers can show a handoff. |

A person's key includes the project and agent IDs. A project filter never hides a request. Unknown remains visible. Prefix every inference with “Possibly”, including in the accessible list and history. A project task title describes the project until recorded assignment ties it to a person.

The camera starts in a fixed orthographic isometric view. Only the viewer can orbit, zoom, center or reset. Window resizing refits the projection without tracking a person. All geometry is procedural. Empty work areas retain their names and soft shadows.

### 2.2 Agent states and how they look

The strongest signal is the decision, then the current action, then the latest change. Each ordinary label has a name and one line of work. Include a recorded object whenever possible. A short third line can show parentage, a destination or necessary source context. The bottom edge carries one recent event (section 3).

| State | Evidence | Presentation |
| --- | --- | --- |
| Needs you | An unresolved, current request | Stop, lift an open amber palm and draw an amber ring. Keep the project color. A linked label gives the requester, project, actual command or file when known, wait and available actions. |
| Trouble | Failed turn, three consecutive tool failures or a qualified silence warning | Distinct warning mark and text. “Possibly gone quiet” includes the measured duration. Never suggest an answer is required without a request. |
| Working | Current tool or recorded working activity | Use the tool and file or masked, quoted first line. A returned call alone says “Command returned”. Never infer success. |
| Waiting or idle | Turn ended or idle event in an open session | Quiet posture and literal label. After a seeded 60 to 120 seconds Break time may start. Keep the underlying state and add “On break”. Work, trouble or a request interrupts it immediately. |
| Unknown | Insufficient evidence | Show “Unknown”. No imagined task or destination. |
| Finished | Session ended or helper finished | Remove from live occupancy and counts. Keep the recorded change and history. A still-open request remains reachable until resolved. |

Count distinct working people, including helpers, by their scoped IDs. Show the count of open decisions separately. Closed, waiting, idle and unknown sessions never inflate the working count. Silence is a time-based selector with the live or replay clock. Only an open, observed working session with fresh transport can qualify. Silence is never proof that a process disconnected.

**One permission, one signal.** Join a generic late-arriving notice to a unique compatible open bridge request for the same session and agent. Preserve the bridge ID, input and first wait time. Two real holds stay distinct. Neither telemetry nor ambiguous correlation grants authority. A matching resolution clears the signal without waiting for the tool to finish. Spool replay cannot reopen a live decision.

Hover and focus highlight the person, label and place together. Selection holds a marker, with occluding geometry faded when needed. A smooth ring pulse is optional and never faster than 1 Hz. No flashing. Reduced motion uses a steady ring and immediate placement.

### 2.3 Quips and emotes

Bubbles pop over the agent's head with a short built-in line, then fade after about 4 seconds. They repeat every 45 to 90 seconds while the state lasts; the jitter is seeded from the same hash as the line choice.

- Use short, theme-specific phrases such as “Little help here?” Avoid any joke that implies a decision or a result.
- Use built-in phrases only. Keep commands, paths, prompts, titles, summaries and messages outside speech bubbles. Drop optional chatter when it would obscure work or a decision.
- Line selection is deterministic: a hash of agent ID and event ID picks the line, so replay shows the same quips as live.
- At most three bubbles on screen. Priority: needs-you by longest wait, then trouble, then the selected agent, then at most one break-time conversation (M9).
- Break-time banter (M9): two agents on break together alternate a made-up headline and a reaction from the phrase files' `banter` lines. Headlines are built-in nonsense, never fetched news. Pairing and lines are seeded the same way as quips, so replay matches live.
- Emotes are small billboard icons: "!", "?", "...", sweat drop, sparkle, "zzz".
- Phrase sets are plain data files, so adding lines or a new theme's voice needs no code.

### 2.4 Action card

Open a request from the agent, its linked label or a direct shortcut. Opening is never consent. A single inspector replaces any other panel and preserves the route back. A shortcut from history explicitly returns to live before looking up the current request.

A paired live window can hold Claude Code requests in every project it shows. It can hold a Codex request only in the one project selected before the request arrives, or the sole project if there is only one. In All projects with several projects, Codex goes straight to the terminal. Every request stays visible. Opening a request cannot take it back from the terminal. Observers never hold requests.

Only a paired live local window with current engine state may offer a decision. The client must confirm the current project, request and supported operation against the held input. An expired, disconnected, stale, ambiguous or changed request cannot be answered. A question or plan that needs a richer response stays in the originating session. The watch view offers no commands, session opener, code or input lookup.

- Who, what, and how long: agent, project, session, waiting time.
- For a permission request: tool name, the exact command or input (escaped, monospace, scrollable, never truncated), and the working directory. The exact input comes from the bridge's in-memory held request, not from the event log, which stores only a redacted copy. Values that look like secrets are masked with click-to-reveal, and Allow stays disabled until every masked part has been revealed, so you never approve something you have not seen.
- Offer **Allow once** and **Deny** only for a supported live hold after review. **Open session** requires a known local target. A notice alone shows “Permission needed · Input unknown” unless it includes a recorded command or file. Show only the actions actually available.
- No "always allow" in the first release. It would write permission rules, which is too much power for a click on an ambient display.
- If the request was already answered in the terminal or expired, the card says so and the buttons disable.

Open session: copies the session ID and working directory, and runs a user-configured opener if one is set (for example a terminal or editor URL scheme). The default is copy-only, because resuming a live session from a second process may fork it. The opener is configured only in the config file or through the CLI, never from the web settings, and runs via `execFile` with an argument array, never through a shell.

### 2.5 Day and night

Lighting follows the viewer's local clock in the browser's time zone (`Intl.DateTimeFormat().resolvedOptions().timeZone`). Sun angle, sky color, and ambient intensity interpolate through dawn, day, dusk, and night. Some windows and the light at each door stay on by day, dimmer than at night. More windows and the street lamps switch on at dusk. Each theme supplies a night palette, so cyberpunk gets brighter neon at night and solarpunk gets warm lanterns.

Settings: **cycle on** (default), **always day**, **always night**. In history mode the lighting follows the replayed timestamp, so a replay of 2 a.m. looks like 2 a.m. Cost: a hemisphere light, one directional light, and one shared uniform for the emissives. No post-processing.

### 2.6 Celebrations

| Event | Celebration |
| --- | --- |
| Task completed | Small confetti pop over the agent (at most 40 pooled particles, 1.2 s) and a sparkle emote |
| Handoff | The two agents high-five as the cube changes hands |
| Merge observed (Git) | A bigger burst over Archives, a lamp flourish along the street |
| Tests green after red | Brief green shimmer on the Test Lab roof, only for recorded `test.result` events, never for a guessed test run |

Rate-limited to one burst per two seconds per city. Reduced motion shows a sparkle icon only. Replay plays celebrations at 1x and 10x and suppresses them at faster speeds.

### 2.7 Soundscape

Off by default. Browsers block audio until the user enables it, so it is turned on with a click in settings.

- A quiet ambient loop per theme: low city hum, gears and clock ticks, birds and wind, soft synth pads.
- A gentle chime once when an agent enters needs-you (not on every pulse), a soft tick on completion, a pop on handoff.
- Master volume, mute, and a "chime only" mode.
- Web Audio API. Loops are small bundled files under a permissive license or self-made, under 500 KB each, lazy-loaded per theme.

### 2.8 Other viewer behavior

- The header names the projects and keeps the global decision count, people list, History, sound and settings within reach. The count, title, chime and return-to-live alert use the same deduplicated requests. Selecting a project filters ordinary work. It cannot hide a decision or start a camera move.
- Switching themes never changes task state, identity, selection, camera, or history position.
- If the browser tab is hidden, animation pauses and the presentation is rebuilt on return. A needs-you event while the tab is hidden updates the tab title ("(1) Taskville") and can raise an optional desktop notification.
- An accessible agent list (keyboard and screen reader) mirrors the scene and is the fallback for larger teams.

### 2.9 Subagents and agent teams

Claude Code has two ways for one agent to bring in others, and the city shows them differently because they behave differently.

| | Subagent | Agent-team teammate |
| --- | --- | --- |
| What it is | A short-lived helper inside one session, spawned with the Agent tool | A full, independent Claude Code session, named, working alongside a lead for the life of the team |
| In the city | A smaller Pip with its parent's project mark | A full-size Courier with its recorded name and team cue |
| Lifetime | Appears on start. A finish can show “Helper returned” and a recorded result if present. | Uses the lifetime of the recorded session |
| Identity | Project and agent IDs, with parent ID when available | Project and agent IDs, with team membership when recorded |
| Can have | Further helpers, always respecting the legibility floor | Helpers belonging to the teammate |

**Teams.** Dispatch shows the shared queue. Only a recorded assignment changes who owns a task. A message can link its recorded sender and recipient. An unmatched recipient remains text. No envelope implies receipt or completion. A parent waiting for a helper is distinct from a parent requesting input.

**Crowding.** Reserve space for all requesting people before grouping others. The list exposes every individual and each recorded relationship. A helper's request stays with the identified requester. Use “Possibly” for inferred attribution, and never offer another person's decision on that basis.

**Talking to teammates.** Claude Code documents no external way to message a teammate. The card offers Open session (the lead's session, where teammates can be selected) and nothing more.

Agent teams are experimental in Claude Code. Taskville reads only hook inputs, never the undocumented files in `~/.claude/teams/` or `~/.claude/tasks/`, and keeps all team mapping inside the Claude Code adapter so format changes stay contained there.

### 2.10 Agent panel and live code feed

Clicking any agent opens the agent panel in the single sidebar slot. It always works the same way, whether the agent is a top-level session, a subagent, a teammate, or a lead.

**Header.** A breadcrumb shows the family (`Lead › reviewer #2`), followed by name, type, status, elapsed time, and the file it is touching right now. Clicking any crumb selects that agent.

**Live tab (default).** A follow-scrolling feed of what the agent is doing at the code level, one card per tool call, newest at the bottom:

| Card | Shows | Expands to |
| --- | --- | --- |
| Edited `src/city/path.ts` +4 −2 | The exact replaced fragment as a mini diff | Full fragment diff, syntax highlighted, with an "Open in editor" link |
| Wrote `docs/x.md` (new, 120 lines) | First lines of the content | Full content. No diff, because the previous file contents are not known |
| Ran `pnpm test` ✓ 0.8 s | Command and the last lines of output | Full captured output |
| Read 3 files / Searched "attention" | Grouped file chips and the query | The list of files |
| Spawned reviewer / Sent message to Pip | Child or recipient chip | Selects that agent |
| Needs you: Bash | The pending request | The action card |

Behavior details:

- A pending call shows as "running..." (from `PreToolUse`) and fills in when its `PostToolUse` arrives.
- Scrolling up pauses the follow; a "Jump to latest" chip resumes it.
- Keys: `F` toggles follow; `[` and `]` step between family members.
- File chips link to the editor through a URL scheme (`vscode://file/...` or a configured equivalent). These are plain links; nothing is executed by the engine.

**Files tab.** Every file the agent touched this session with per-file edit counts, newest first; clicking one shows all its edits in order.

**Crew tab.** List subagents and teammates with status, activity and elapsed time. Highlight family and tethers on focus. Selecting a row selects that person without moving the camera. Finished helpers stay available here with their recorded summary when present.

**Context.** Show the actual tool and object first. When present, a single short masked first prompt line can explain the current turn in the paired local interface. Label it as the user's words. It never substitutes for a task assignment, a command or permission input. Keep it on its originating machine. Named titles are separate from prompts.

**Honesty rules** (constitution IV):

- Edit cards show only the fragment Claude Code sent (`old_string` to `new_string`), with no invented line numbers.
- Write cards show content, not a fabricated diff.
- Output shows what the hook reported, nothing reconstructed.
- When a field is missing from a payload, the card says "not reported".

**Privacy.** Code bodies belong in the inspector only. Privacy mode hides free text, prompt excerpts, titles, commands, code, messages and sensitive paths, including hover text and accessible names. Use safe category labels and counts. Leave privacy mode deliberately to inspect an exact local input before any approval. Never put the unmasked input in history, an ambient label or a bubble.

## 3. History experience

The living miniature has one quiet line for what just changed. Derive it from committed recent events in all local projects, including when the page first opens or reconnects. A project commit belongs to the project. Fold adjacent equivalent file operations into one count. Preserve errors, requests, resolutions, helper returns and turn boundaries. There is no ticker or permanent log column.

- **Entry.** History, H or the recent line opens the relevant project's timeline. “How did we get here?” opens a known point for the selected person. Show the project, source and timestamp. Git and imported archives preserve their recorded limits.
- **Time.** Keep the existing timeline, speeds, filters and next/previous controls. Use its clock for age, lighting and pose. Ignore later events. Recorded changes alone make marks. Interpolated footsteps never do.
- **Read only.** No commands, exact held input or session launch in replay. Keep live ingestion and live alerts separate from the displayed historical snapshot. A historical request is never a live control.
- **Return.** Back to live shows the current decision count. Escape dismisses the topmost panel before leaving history. A direct live request shortcut exits replay and resolves the scoped live identity again. Returning shows the latest state immediately without a catch-up walk.

## 4. System boundaries

```mermaid
flowchart LR
  CC[Claude Code sessions] -- async command hooks --> HookCLI[taskville hook]
  CC -- PermissionRequest http hook --> Bridge[Permission bridge]
  HookCLI --> Ingest
  Producers[Other producers / demo / JSONL] --> Ingest[Ingest API]
  GitW[Git watcher] --> Ingest
  Ingest --> Log[(SQLite event log)]
  Log --> Reducer[Pure reducer]
  Reducer --> Snap[Snapshots + SSE]
  Snap --> Web[Web client: city, overlays, audio]
  Snap --> CLI[CLI]
  Web -- commands --> Cmd[Command service]
  Cmd --> Bridge
  Bridge -- decision --> CC
  Importers[Git and transcript importers] --> Archive[(Archive timelines)]
  Archive --> Snap
```

- Dependencies flow inward to `protocol` and `domain`. The engine never imports React, Three.js, DOM, or overlay code.
- Rendering cannot change authoritative state.
- The command service is the only path to side effects. Replay has no reference to it, and the engine rejects commands carrying a history context.
- One process, one port: the engine also serves the built web client, so the browser talks to the same origin and no CORS is needed.
- The desktop app is a window around the page the engine serves, not a second interface. It uses the engine that is running or starts one. With one it started it pairs by itself, with another by the link that engine's terminal prints.
- The watch-only live view is the one path that leaves a machine, and it is separate from the engine. Where the owner has turned it on, a publisher reads the engine as an observer and sends the fields of `packages/protocol/src/watch.ts`, and nothing else, to one relay. The relay shows them to signed-in viewers. It has no way back: no route on it answers a request, reads code or opens a session. The engine stays as described above: one process, one port, this machine only.

## 5. Stack and repository layout

- **Language and tooling:** TypeScript 7 (the native compiler, `tsc`) for typechecking; erasable syntax only, so Node runs the sources directly with type stripping. pnpm workspace. Biome 2 for lint and format.
- **Engine:** Node.js 26; Hono 4 on `@hono/node-server` for routing, middleware (Host, credential, and Origin checks), Zod request validation, and SSE; `node:sqlite` (`Database` and `Statement`, WAL, explicit `BEGIN`/`COMMIT`) for the event log and evidence; pino for structured logs. Zod 4 schemas in `protocol`, with `z.toJSONSchema()` for adapter authors.
- **Web:** Vite 8, React 19, React Three Fiber 9 and Drei on three.js WebGL2, Zustand for client state. Per-frame animation runs imperatively in `useFrame` against refs; React re-renders only on state changes, not on every frame.
- **Web UI:** React Aria Components for accessible panels, tabs, dialogs, listboxes, and tooltips; CSS Modules with CSS custom properties, where each theme publishes one token set shared by the DOM and the 3D materials; TanStack Virtual for the code feed; jsdiff for edit fragments; Shiki (JavaScript regex engine, languages loaded on demand) for highlighting.
- Speech bubbles and labels are a DOM layer positioned from projected world anchors each frame. Text stays crisp and accessible, and there are never more than about a dozen.
- **Tests:** Vitest 5 (unit, integration, and Browser Mode for React and R3F components in a real browser), fast-check for reducer properties, Playwright for end-to-end flows.

```text
apps/
  engine/        HTTP, SSE, storage + migrations, ingest, command service, permission bridge, git watcher, static web hosting
  web/           React app: city/, overlays/, history/, audio/, quips/ (phrase data), themes/
  cli/           taskville binary: serve, status, events, demo, hook, install, import
packages/
  protocol/      Event and API schemas, versioned
  domain/        Pure reducer, selectors, attention rules, stable hashing
  adapters/      Pure mappers from source formats (Claude Code hook JSON, transcripts, Git) to events
  demo/          Seeded six-agent scenario producer
fixtures/        Event logs, Claude Code hook payloads, small Git repos, transcripts
specs/           Spec-kit feature specs
```

Six units. `protocol`, `domain`, and `adapters` must be importable without Node built-ins (the web client and tests reuse them). Storage lives inside the engine until a second consumer needs it.

### 5.1 Technology review (revision 3)

Checked against current releases on October 30, 2026.

| Area | Decision | Why |
| --- | --- | --- |
| HTTP framework | **Switch** from a hand-written `node:http` router to **Hono 4** | Middleware gives one tested place for the Host, credential, and Origin checks that security depends on; Zod validators and the typed client remove hand-written plumbing. `streamSSE` handles client aborts. Its writes wait for the client but have no cap, so the engine keeps its own bounded queue per subscriber (section 10). Hono 5 is a release candidate, so stay on 4. |
| Evidence bodies | **Switch** from a content-addressed directory to **SQLite** (a separate `evidence.db`) | Bodies are capped at 64 KB, a size where SQLite blobs are efficient. One transactional store makes eviction, backup, and project deletion single queries, with no orphaned files. |
| Typechecking | **Upgrade** to TypeScript 7 | Stable since July 2026 and much faster; supports `erasableSyntaxOnly`. Its missing programmatic API does not matter here. |
| UI primitives and styling | **Add** React Aria Components, CSS Modules, CSS custom properties | The architecture requires an accessible agent list, panels, and tabs but named no way to build them. React Aria is actively released and accessibility-first. Theme tokens as CSS variables keep DOM and 3D colors in sync. |
| Code feed helpers | **Add** TanStack Virtual, jsdiff, Shiki | A virtualized list, fragment diffs, and lazy highlighting were required but unnamed. |
| Logging | **Add** pino | The engine needs structured logs for debugging and retros. |
| Component tests | **Use** Vitest 5 Browser Mode | Stable; R3F and React Aria behave correctly only in a real browser, unlike jsdom. |
| Claude Code cost and tokens | **Add later** an OTLP receiver (ticket M5.12) | Claude Code's OpenTelemetry export reports tokens and cost per session, and per subagent through `agent_id` and `parent_agent_id`. Hooks remain the primary source, since OpenTelemetry has no permission prompts and no pre-tool events. |
| Other runtimes | **Plan** Codex through hooks and OpenTelemetry (post-release spike M8.05) | The Codex CLI now has both, so a second adapter is realistic. |
| Kept | Node 26, `node:sqlite`, Zod 4, React Three Fiber 9 on WebGL2, Vite 8, Zustand, SSE, Biome 2, pnpm, Playwright | `node:sqlite` is a release candidate in Node 26 and passed a local WAL and transaction test; use the new `Database` and `Statement` names (the `*Sync` names are deprecated aliases) and pin a recent Node 26. |
| Rejected or deferred | Bun; WebGPU and React Three Fiber 10 (alpha); LiveStore (0.5 beta, would replace the core); Tauri (revisit after M6); Node single-executable packaging (still in active development, M7 decides); Turborepo (unnecessary at six packages); WebSockets | Each either adds risk to the core or solves a problem Taskville does not have yet. |

New dependencies are justified here per constitution VII.

## 6. Domain model

| Entity | Key fields |
| --- | --- |
| Project | ID, name, repository roots, layout ID |
| Agent | ID, source identity `(sourceId, sourceAgentId)`, display name, role, kind (`session`, `subagent`, `lead`, `teammate`), parent agent ID (subagents), team ID (leads and teammates), connection |
| Team | ID, lead agent ID, member agent IDs, started/ended |
| ToolCall | ID, agent, session, tool name, phase (`running`, `succeeded`, `failed`), file paths, short summary, evidence ID, started at, duration |
| Session | ID, agent ID, source, start/end, working directory |
| Task | ID, title, status, assigned agents, related tasks |
| AgentActivity | agent, session, task, activity, since, latest evidence, open session count |
| Attention | agent, level (`needs_you`, `trouble`, `waiting`), kind, reason, since, `requestId?`, `heuristic: boolean` |
| PendingRequest | ID, agent, session, kind (`permission`, `elicitation`, `input`), tool name, bounded input preview, opened at, expires at, state |
| Command | ID, type, target request, payload, status, idempotency key |

Task states: queued, assigned, running, blocked, awaiting_input, reviewing, completed, failed, cancelled, unknown. Activities: idle, implementing, testing, reviewing, researching, documenting, dispatching, handing_off, waiting, unknown. Anything unrecognized is kept as `unknown` with the original value preserved.

PendingRequest states: `open`, `answered_here`, `answered_elsewhere`, `expired`. Command states: requested, delivered, succeeded, failed, expired, unsupported. Acknowledgment is not completion.

PendingRequest and Command are projections of `request.*` and `command.*` events, like everything else; there are no mutable request tables. Lifecycle rules:

- A telemetry-only request closes as `answered_elsewhere` on the next event from the same session (`PostToolUse`, `PostToolUseFailure`, `Stop`, `UserPromptSubmit`) if Taskville did not answer it.
- A bridge-held permission request does not follow that rule (decision #116, spike S-1 recommendations 1 and 2). A hook connection closed before any city answer, and before the hook `timeout`, is recorded as answered in the terminal (deny); a close at the hook `timeout` means the engine missed its own hold window and is recorded as `expired`, never as a deny. Exactly one unambiguous matching `PostToolUse` (same session, prompt, tool name and input, with no duplicate request in that prompt) closes it as answered in the terminal (allow). A later `UserPromptSubmit` or `Stop` from the same session closes it as `answered_elsewhere`. Other same-session events, such as a parallel sibling's `PreToolUse` or `PostToolUse`, and Notifications never close it.
- A decision sent from the city is recorded as sent, unconfirmed, once it is written to the still-open hook response (decision #116), because writing to an open response does not prove the decision applied: after a terminal Yes the hook stays open and a later city answer is ignored (spike S-1, exp3). Telemetry that a terminal answer could equally explain, such as a matching `PostToolUse` after a city Allow, never upgrades it to succeeded. If the hold window ended first, the command fails as `expired` and the card says so.
- On engine start, every request still `open` gets a `request.expired` event, because its hook connection died with the old process.

Connection is separate from activity. A disconnected agent keeps its last task; nothing fails automatically. Identity is never merged on name similarity.

## 7. Events, ordering, and storage

### 7.1 Envelope

```ts
interface EventEnvelope<T> {
  schemaVersion: 1;
  eventId: string;          // engine-assigned
  projectId: string;
  sourceId: string;         // e.g. "claude-code", "demo:42", "git:<repo>"
  sourceEventId: string;    // idempotency key within the source
  sourceSequence?: number;
  occurredAt: string;
  receivedAt: string;       // engine-assigned
  ingestSequence: number;   // engine-assigned, gap-free per project
  agentId?: string; sessionId?: string; taskId?: string; correlationId?: string;
  type: string;
  payload: T;
  evidenceIds: string[];
  provenance: 'live' | 'imported' | 'demo';
}
```

Families: project, agent (registered, connected, disconnected), session, task (created, assigned, status_changed, handoff), activity, input and permission requests (opened, resolved), test results, Git observations (commit, ref moved, merge), command lifecycle.

### 7.2 Ingest

Validate, normalize, deduplicate on `(projectId, sourceId, sourceEventId)`. Same key and same content is a duplicate and returns the original acknowledgment. Same key with different content is a conflict. Each batch commits in one transaction: events, new head, and the updated projection together. Only then is anything acknowledged or broadcast. Per-event results report accepted, duplicate, conflict, or rejected with a reason.

### 7.3 Ordering, simplified

The live city has one order: ingest sequence. Live sources report in near real time, so ingest order is the honest record of what Taskville knew and when, and it is what history replays.

Imported history (Git history, past transcripts) does **not** merge into the live timeline. Each import becomes its own read-only **archive timeline**, ordered by occurrence time, then source sequence, then event ID. History mode can open the live recording or an archive. This removes revision 1's timeline revisions, checkpoint invalidation, and per-entity watermarks from the first releases. A merged "everything" view can come later if it proves worth it.

### 7.4 Storage

SQLite tables: projects, events (insert-only), projections (state JSON plus reducer version, head, state hash), checkpoints, archives, pending_requests, commands, settings. A projection whose reducer version is stale is rebuilt from events at startup, before the server listens.

**Checkpoints** make seeking cheap, but they are added only when measured seeks miss the 300 ms target. At six agents a full replay of a day's log will likely be fast enough. When needed: store the reducer state every 500 events, load the nearest checkpoint at or before the target, and apply the rest. Checkpoints are disposable caches tagged with reducer version and state hash.

Evidence bodies (tool inputs and outputs for the code feed, transcript excerpts) go to a separate SQLite database, `evidence.db`, keyed by content hash. Each body is capped at 64 KB (larger ones are truncated and marked so), and the per-project evidence store has a size cap (default 1 GB) beyond which the oldest bodies are evicted. ToolCall records and the event log are never pruned automatically, so the feed always shows that a call happened even when its body has been evicted ("details no longer stored").

## 8. Sources

### 8.1 Claude Code (first adapter)

Claude Code hooks provide everything needed to observe sessions and answer permission prompts. Verified against the [hooks reference](https://code.claude.com/docs/en/hooks) on October 30, 2026. Exact fields are confirmed again in the integration spike.

**Telemetry: async command hooks.** `taskville install claude-code` adds hooks for `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `Notification`, `Stop`, `StopFailure`, `SubagentStart`, `SubagentStop`, `TeammateIdle`, `TaskCreated`, `TaskCompleted`, and `Elicitation`, each with `"async": true`. The hook runs a tiny shim (a shell script using `curl`, not the full Node CLI, so a tool call does not start a Node process). The shim:

- generates a UUID as `sourceEventId` and keeps it with the payload, so retries and spool replays deduplicate;
- posts the raw hook JSON to `POST /v1/sources/claude-code/hooks` with a one-second timeout;
- on failure, appends the payload and its ID to a local spool file, which the engine ingests on its next start.

Spooled events are marked `late`. They update history and agent records but never open a needs-you state, since the prompt they describe is long gone. Being async, none of this slows the agent.

The engine, not the hook, maps raw payloads to envelopes: it resolves `projectId` from the working directory through the configured repository roots, then calls the pure mapper in `packages/adapters`. For this source `projectId` is engine-assigned.

Rejected alternative: HTTP hooks for telemetry. They run synchronously, so every tool call would wait on Taskville.

**Permission bridge: one HTTP hook.** `PermissionRequest` is configured as an `http` hook pointing at `POST /v1/bridge/claude-code/permission`, with the bridge token passed through `allowedEnvVars`. The engine creates a PendingRequest, the city marks the requesting agent, and the request is held open.

- If the user clicks Allow or Deny, the engine answers the held request with `{"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": {"behavior": "allow"}}}` (or `deny` with the user's message).
- If no viewer is connected, or nobody answers within the hold window (default 90 s, configurable, independent of whether a viewer is focused; decision #116), the engine returns an empty 2xx and Claude Code falls back to its normal prompt. The request stays visible without answer buttons until a later event resolves it.
- If Taskville is down, the hook fails without blocking and Claude Code behaves as if the hook did not exist.
- The hook's `timeout` is set to the hold window plus 5 s, so the engine always answers before Claude Code gives up on the hook.

**Spike S-1 (before building the bridge):** confirm whether the terminal prompt appears while a PermissionRequest hook is pending, how a terminal answer is reported back, and whether an empty response falls through cleanly. If the terminal prompt is suppressed while the hook waits, the default hold window drops to a few seconds unless a viewer is actively focused. Resolved in M1 ([findings](docs/spikes/S-1-permission-bridge.md)): the terminal prompt stays visible, so the hold is focus-independent (decision #116).

**Mapping.** `session_id` maps to Session. The main session is an agent, named after the OS user running the engine (owner-approved 2026-11-06, #413). `agent_id` and `agent_type` on any hook input identify the subagent that fired it; `SubagentStart` creates the child agent with a parent link and `SubagentStop` closes it. `teammate_name` and `agent_id` on `TeammateIdle`, `TaskCreated`, and `TaskCompleted` identify teammates; an Agent tool call with a `name` while agent teams are enabled marks the caller as a lead. `PreToolUse` and `PostToolUse` pairs, matched by `tool_use_id`, become ToolCall records whose inputs and outputs are stored as evidence for the code feed. The working directory maps to a project through configured repository roots; unknown directories go to an "Unsorted" project rather than being guessed. Tool names map to activities (Edit and Write to implementing, Read, Grep, and WebFetch to researching, agent spawns to dispatching). A Bash command that looks like a test run maps to testing and is flagged as heuristic.

**Spike S-2 (before M2 is closed):** with agent teams enabled, confirm that teammates run hooks from user settings, whether each teammate has its own `session_id`, how teammate permission prompts are attributed in `PermissionRequest`, whether `MessageDisplay` fires inside subagents (which would add the agent's narration to the feed), and the actual `tool_response` shapes for Edit, Write, and Bash.

**Installing.** `taskville install claude-code --scope user|project` shows the exact settings diff and asks before writing. `taskville uninstall claude-code` removes only Taskville's entries.

### 8.2 Git watcher (live)

For each configured repository root, the engine polls `git for-each-ref` and `git log` read-only every few seconds (or on a filesystem change in `.git/refs`) and emits commit, ref-moved, and merge events. Merges trigger the celebration. A merge proves graph structure, not review approval.

### 8.3 Activity to work area

| Activity | Work area |
| --- | --- |
| dispatching | Dispatch |
| implementing | Workshop |
| testing | Test Lab |
| reviewing (and reviewer-type subagents) | Review |
| security review (security-type subagents) | Security |
| researching, documenting | Archives |

The table is data, so users can change it.

### 8.4 Other sources

The generic JSONL and HTTP batch ingest stays for the demo, tests, and future adapters (Codex, other runtimes). Each adapter declares its capabilities: telemetry, permission answers, replies.

## 9. Command service

### 9.1 Flow

```mermaid
sequenceDiagram
  participant CC as Claude Code
  participant E as Engine
  participant W as Web client
  CC->>E: PermissionRequest (http hook, held)
  E-->>W: SSE: request.opened, agent needs_you
  W->>E: POST /v1/commands {permission.decide, allow}
  E->>E: check: request open, live context, token, not expired
  E-->>CC: hook response: allow
  E-->>W: SSE: request.resolved, command.delivered (sent, unconfirmed)
  CC->>E: PostToolUse (telemetry)
  E-->>W: SSE: command.succeeded only if no terminal answer could explain it
```

### 9.2 Rules

- Commands are a separate authenticated route. They can never be disguised as telemetry.
- `permission.decide` is accepted only from a paired browser session (section 13). Hook, bridge, and CLI tokens can never authorize a command. The supervised agent runs as the same OS user and can read any file the CLI can, so a file-token path would let an agent approve its own prompt. The CLI can list pending requests (`taskville requests`) but cannot answer them. This is the security-driven exception to the constitution's "CLI path for every capability" rule, approved by the owner and recorded in constitution v1.2.0 (principle I).
- Every command targets an open PendingRequest by ID. A command for an expired or already-answered request fails with a clear status.
- Idempotency key per click. A double click does not double-answer.
- Commands with history context are rejected by the engine, and the history UI has no command path.
- First release command types: `permission.decide` (allow or deny with optional message) and `session.open` (runs the user-configured local opener).

### 9.3 Audit

Every command and its outcome is an event, so history shows who allowed what and when.

### 9.4 Next: typed replies

Claude Code supports pushing messages into a running session through [channels](https://code.claude.com/docs/en/channels), MCP servers enabled per session with `--channels` and a sender allowlist. A Taskville channel plugin would let you type a reply to an agent that asked a question. This is planned for the release after the first, behind a spike. The local inbox socket documented for cross-session messaging is not used, because its use by unrelated processes is not documented.

## 10. Headless API

| Endpoint | Purpose |
| --- | --- |
| `POST /v1/events/batch` | Validated, idempotent ingest |
| `GET /v1/projects` | List projects |
| `GET /v1/projects/:id/snapshot` | State plus atomic resume cursor |
| `GET /v1/projects/:id/events?after=N` | Resumable SSE stream (backlog, then live) |
| `GET /v1/projects/:id/timelines` | Live recording plus archive timelines |
| `GET /v1/timelines/:id/state?at=...` | State at a position (checkpoint + replay) |
| `GET /v1/timelines/:id/events?from=&to=` | Paged events for the timeline strip |
| `GET /v1/attention/events` | SSE feed of needs-you and trouble changes across all projects |
| `POST /v1/sources/claude-code/hooks` | Raw Claude Code hook payloads from the shim |
| `GET /v1/agents/:id/feed?after=N` | SSE code feed for one agent (ToolCalls with evidence), backlog then live |
| `GET /v1/agents/:id/crew` | Subagents and teammates of an agent |
| `GET /v1/evidence/:id` | One evidence body, escaped as text |
| `POST /v1/bridge/claude-code/permission` | Held PermissionRequest hook endpoint |
| `POST /v1/commands`, `GET /v1/commands/:id` | Commands and their status |
| `POST /v1/imports`, `GET /v1/imports/:id` | Configured Git or transcript import |
| `POST /v1/otlp/v1/logs`, `POST /v1/otlp/v1/metrics` | OTLP/HTTP JSON receiver for Claude Code tokens and cost (M5.12, optional) |
| `GET /health` | Process and storage health |

Viewers take a snapshot at cursor N, then stream after N. An unservable cursor gets a `resnapshot` frame. Slow consumers (a full per-subscriber queue of 1,000 frames) are cut off with a recovery instruction. On disconnect the client keeps its last view and marks it stale.

## 11. Rendering and performance

- Reserve workstation slots at named doors, with separate positions for simultaneous readers and writers. Keep each slot closer to its building than a neighboring destination. A new activity updates text immediately, then replans the route. A request stops the journey. Record no motion events.
- The camera stays put through selection, new work and quiet periods. Use a single projection for meshes, hit regions, labels and lines. At 1440 by 900 target 70 CSS pixels for a session, at least 48, with helpers at least 32. Check 3 to 1 outline contrast against the actual background by day and night.
- Courier and Pip use shared procedural geometry and reusable joint transforms. Ground the contact foot, oppose the arm swing and keep the raised glove clear of the head. The project mark stays readable under both lighting conditions. A break pose differs from work. Reduced motion snaps to destinations and freezes decorative loops.
- Instanced geometry for repeated parts (windows, lamps, trees). Shared materials per theme. Device pixel ratio capped at 2. No post-processing; the glow is an inverted-hull rim mesh, not a bloom pass.
- Confetti and emotes come from pooled objects. Nothing is allocated per frame.
- The code feed streams only for the selected agent. The list is virtualized, and the syntax highlighter (Shiki) loads lazily the first time a card expands.
- Target: smooth at 60 fps with six agents on an integrated laptop GPU, and under 5% CPU when idle on the second monitor (frame rate drops to 20 fps when nothing is moving). A larger fixture is measured before any capacity claim.

## 12. Overlay host

Overlays are bundled React components in the first release, listed in a registry so they can be swapped without touching the engine or the city:

```ts
interface OverlayDefinition {
  id: string;
  slot: 'header' | 'sidebar' | 'timeline' | 'world-labels' | 'bubbles';
  modes: Array<'live' | 'history'>;
  Component: React.ComponentType<OverlayProps>;
}
```

`OverlayProps` provides read-only selectors, selection, world anchors, a mode-aware intent interface (commands still go through the command service), and namespaced local settings. A framework-neutral `mount()` contract for third-party overlays is deferred until someone needs it. The host owns stacking, one sidebar slot, label and bubble collision, and pointer routing: transparent regions pass clicks through to the city.

Keep the existing header, panel, settings, list, task queue, crew, sound and history controls. An explicit capability policy determines which surfaces may read code, open sessions or answer. The engine separately enforces authorization. A display-only client receives a restricted view and no local action handlers.

Reserve header, inspector, decision and body bounds first. Place decisions before ordinary work and optional quips. Every displaced label has a line to its person. Reflow when text, font metrics, projection, screen size or selection changes. Never cover a requesting figure. Use at least 14 CSS px and 4.5 to 1 text contrast. Main labels approach 24 px on a 2560 by 1440 monitor.

On a phone place the requests then work rows below the city. At 480 by 360 use a short header, a separate miniature and two visible decisions side by side. Overflow has an explicit count and full list. One key or click opens a request. L or Agents opens the keyboard-readable list. H opens History. Escape returns focus. Shortcuts never send answers or interfere with text entry.

Presets: **Ambient** (counts, labels, bubbles), **Operations** (adds queue and details), **History** (timeline and evidence). Switching presets keeps state, selection, camera, theme, and history position.

## 13. Security

Answering permission prompts from a browser is effectively remote code execution if anyone else can reach it, so local access is locked down:

- Bind `127.0.0.1` only. Reject any request, read or write, whose `Host` header is not the loopback host and port, which blocks DNS rebinding. Reads require authentication too.
- **Browser pairing.** `taskville serve` prints a one-time URL carrying a pairing code in the URL fragment (never sent in request logs). The page exchanges it for a session secret kept in the origin's `localStorage` (scoped by port, unlike cookies) and sent as an `X-Taskville-Session` header on every request. No cookies are used, because browsers share cookies across ports and any other local server could pick one up. The SSE streams are read with `fetch` streaming so they can carry the header. State-changing routes also require a matching `Origin`. A pairing survives reloads; `taskville unpair` revokes all of them.
- **Desktop app.** Its windows load the page of one engine on this computer and nothing else: the one recorded in the Taskville home, or the one whose pairing link the owner gave the app. An engine it knows only by such a link is found again by its address, as in a browser, so another account that takes that port gets the page's session. The page has no access to files or programs, except that a click in it may open a web page in the browser or a file in the owner's editor, or copy text. When the app starts the engine it takes the one-time link from that process and pairs by itself. Otherwise it asks for the link that the engine's terminal prints. The app reads no token and hands out no code, and nothing can be answered from its tray or its notifications. It connects a project by running `taskville init`, after it has shown the whole change.
- The CLI and the telemetry shim use a token in `$TASKVILLE_HOME/token` (mode 0600). On Windows, which has no file modes, only this account, the system and administrators may open the Taskville folder and what is in it. Taskville sets this when it creates the folder and checks it at every start, and does not start when anybody else may open it. The permission bridge uses a separate token. Neither can authorize commands (section 9.2).
- The hook shim, the OTel headers helper and every `taskville` command send that token only to a live engine recorded in `$TASKVILLE_HOME/engine.json` (matching origin, live pid), so another local account that binds the port while the engine is down gets nothing. Remaining same-user limits (a same-user process can write its own `engine.json` or reuse a recorded pid; Claude Code caches helper headers between refreshes) are listed in `apps/cli/docs/hooks-security.md`.
- Threat model limit: any process running as the same OS user can already do a lot, such as editing Claude Code settings. Taskville's job is not to add a cheap new path, especially not one where an agent approves its own prompts.
- Import paths come only from configured repository roots.
- Code-feed evidence is rendered as escaped text inside a highlighter, never as HTML or Markdown. Editor links are built from a fixed URL-scheme template with the path encoded; the engine never opens them itself.
- Transcripts, tool output, and file content are evidence, never instructions. They are escaped when rendered, stored as bounded excerpts, and credentials or sensitive environment values are stripped at ingest. Quip bubbles never show agent-supplied text.
- No "always allow". No bulk approval.
- **Watch-only live view.** Off until the owner turns it on, on each machine by itself. `taskville watch on` shows the exact bytes first and asks. While it is on the local page says "Shared", and nothing is sent unless the running engine says that it shows this; `taskville watch off` ends it at once, whether or not the relay answers. Each machine has its own key, which can write that machine's state and read nothing, and which the owner can cancel at the relay. The key is sent over TLS only, and never through a redirect. Viewers sign in and are on a list of whole addresses; an empty list is nobody. The relay keeps the latest state in memory, a digest of each key and when each machine was last heard, and nothing else. A publisher never counts as somebody who can answer, so it holds no permission prompt.
- Staging, per the parent development-directory rules: isolated database, evidence, and credentials; synthetic or read-only sources; access-controlled with signed-out denial verified; never connected to real agents' permission bridges. Production promotion promotes the exact reviewed artifact.

## 14. Delivery sequence

Each milestone ships something usable and is cut into GitHub issues on the project board when work starts.

| # | Milestone | Done when |
| --- | --- | --- |
| M1 | Headless foundation ([spec 001](specs/001-headless-foundation/spec.md)) | CLI ingests a fixture, shows status, follows SSE gap-free; seeded demo is deterministic |
| M2 | Claude Code telemetry | Real sessions, subagents, and teammates appear in `taskville status` with correct parents within a second; ToolCalls recorded; engine downtime loses nothing (spool) |
| M3 | Live city | Six demo agents walk, work, hand off, and complete in four themes; day/night follows local time; celebrations play |
| M4 | Stuck and interaction | Needs-you agents stop, pulse red, quip; spike S-1 resolved; Allow and Deny from the card reach Claude Code; Open session works; soundscape optional |
| M5 | Crews and code feed | Subagents and teammates appear as in 2.9 (spike S-2 resolved); clicking any agent opens the live code feed with under one second of lag; the crew tab highlights the family in the city |
| M6 | History | Clock button opens the live recording; timeline strip, speeds, "Back to live" with live needs-you badge; subagent runs shown as bars under their parent; seeks under 300 ms |
| M7 | Private staging | Packaged engine and client, isolated and access-controlled, release identity shown, signed-out denial verified |
| M8 | Imports (after first release) | Git history and Claude Code transcripts import as archive timelines; Git-only facts stay visibly distinct |

M1 through M7 are the first release. Imports and typed replies (9.4) are the first post-release features.

Spec 001 predates this revision and must be aligned before its tasks are cut: the attention model (`needs_you`, `trouble`, `waiting`), the request and command event names, the `dispatching` activity, parent agents, session working directory, read authentication, and the Host check.

Required checks across milestones: duplicate and conflict ingest, crash-after-commit recovery, gap-free resume, reducer determinism, checkpoint equivalence (seek equals full replay), history command rejection, Host and Origin rejection, bridge timeout fallthrough, quip determinism between live and replay, correct parent and team attribution from recorded subagent and teammate hook fixtures, and PreToolUse/PostToolUse pairing (including a missing PostToolUse) in the code feed.

Visual acceptance: in Ambient mode, from across the room, you can tell which agent needs you without opening anything, and the scene is still comfortable to leave open all day.

## 15. Design options considered

| Decision | Chosen | Alternatives and why not |
| --- | --- | --- |
| Renderer | React Three Fiber with imperative per-frame animation | Plain Three.js: less boilerplate for animation, but overlays and settings are React-shaped. PixiJS 2.5D sprites: cheaper, but loses the real 3D city the owner asked for. Babylon.js: capable, heavier, smaller React story. |
| Delivery | Browser tab served by the engine | Tauri desktop app: always-on-top window and tray badge are attractive; revisit after M5. Electron: too heavy for an ambient display. |
| Live transport | SSE plus POST commands | WebSockets: bidirectional is not needed; SSE resumes natively and works with curl. |
| HTTP framework | Hono 4 on Node | Hand-written `node:http` router (revision 2): fewer dependencies, but security checks and validation would be hand-rolled. Fastify: capable, heavier plugin model. |
| Storage | SQLite event log with JSON projections and checkpoints; evidence in a separate SQLite file | JSONL files: simple, but no atomic projection plus cursor and slow seeks. Postgres: unnecessary for single-user local. |
| Claude Code telemetry | Async command hooks plus spool | HTTP hooks: synchronous, would slow agents. Transcript tailing: no permission or notification signals, format not a stable contract. |
| Answering prompts | PermissionRequest HTTP hook held by the engine | Keystroke injection into the terminal: fragile and unsafe. Agent SDK-managed sessions: would turn Taskville into a runtime. |
| Replies | Channels plugin (next release) | Cross-session inbox socket: use by unrelated processes is not documented. |
| History model | Live recording plus separate archive timelines | Single merged timeline with revisions (revision 1): correct but costly; deferred until needed. |
| Bubbles | DOM overlay layer | Canvas text sprites: blurrier and not accessible. One Drei `Html` element per agent: more expensive with many agents. |
| Glow | Rim mesh | Bloom post-processing: costs GPU on an always-on display. |
| Quips | Built-in phrase data | AI-written: chosen against for cost and privacy; could be an opt-in later. |

## 16. Changes

Revision 3 (technology review): switched to Hono and SQLite evidence storage, upgraded to TypeScript 7, and added React Aria Components, CSS Modules with theme tokens, TanStack Virtual, jsdiff, Shiki, pino, and Vitest Browser Mode. Planned an OpenTelemetry cost receiver and a Codex spike. See section 5.1.

Revision 2:

- Live mode is the explicit priority. History is secondary, with a defined entry, a visual mode signal, and a "Back to live" pill that shows live needs-you events.
- Added stuck-agent presentation (red pulse, glow, quips, emotes), the action card, the permission bridge, and the command types for the first release.
- Claude Code is the first adapter, chosen now because its hooks provide exactly the needs-you signals. The generic adapter remains for tests and the demo.
- History simplified: live replays in ingest order; imports become separate archive timelines. Timeline revisions and watermarks are deferred.
- One process serves the web client: no CORS, stricter origin rules, Host header validation.
- Added day/night, celebrations, and soundscape.
- Package layout reduced; storage folds into the engine; adapters become pure mappers.
- Added subagents and agent teams (2.9), the agent panel with a live code feed and crew highlighting (2.10), spike S-2, and milestone M5.
- Hardened after an independent review: decisions only from a paired browser session, cookie-free pairing, Host checks on every route, exact input shown before Allow, request lifecycle as events, a global attention feed across projects, a curl shim for telemetry, and checkpoints and imports deferred until needed.

## 17. Decisions left to implementation

Exact dependency versions, geometry dimensions, animation timings within the stated limits, checkpoint cadence tuning, phrase-set wording, and sound assets. The hold window for the permission bridge was set by spike S-1 (90 s, decision #116). Remote hosting is chosen at M7 from measured requirements.
