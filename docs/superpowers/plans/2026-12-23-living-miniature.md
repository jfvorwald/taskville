# Living Miniature Implementation Plan

> **For agentic workers** REQUIRED SUB-SKILL from the plan template is superpowers:subagent-driven-development or superpowers:executing-plans. The owner has already chosen high-effort Sonnet 5.6 or GPT-6.2 Sol for implementation, independent review and the repository's ticket workflow. Use that method. No worker creates its own team.

**Goal** · One fixed, readable city across local projects, with the selected Courier and Pip models, trustworthy actions and one recent change.

**Architecture** · Keep the local event log authoritative. Consume a bounded cross-project stream, separate snapshot cursors and the existing timeline tails. A single presenter and capability policy feed the existing React overlays and Three.js city.

**Tech stack** · Node ≥26.8.2 and <27, pnpm 12.4.2, TypeScript, Hono, SQLite, React, Three.js, Vitest and Playwright from the existing workspace.

**Spec** · [The living miniature](../specs/2026-12-23-living-miniature-design.md).

## Global Constraints

- Baseline `ed3cb208`. Each ticket starts at an accepted main commit containing every predecessor. A change to its owned file set requires the lead to reconcile overlapping work first.
- Preserve one web client. CLI before UI for new engine reads. Only a paired live local window can decide. Never transmit prompt lines, titles, paths or input to a watch surface. Keep local actions out of watch and history.
- Three sizes plus the monitor, all four themes in day and night. Reserve 44 px hit targets, 14 px text at 4.5 to 1, 3 to 1 outlines and 70 px main bodies with 48 and 32 px minimums at 1440 × 900. No automatic camera movement. Up to 1 Hz smooth pulse and reduced motion.
- Keep all demo output, sources and committed moments unchanged. A reducer-version change requires a test-only update to the pinned versioned state hash in breaks.test.ts. Prove the generated event count and byte digest are identical first. Do not weaken either assertion. Use recorded fields and the answer key at 30,000 ms. No imported models, post-processing, new dependencies or services. Do not change user-level settings or handle real permission decisions in tests.
- Each visible change requires a same-moment capture against A at each affected size. Record checks, unresolved comparisons, lessons and environment in `docs/tasks/M11.NN.md`. The report belongs to that ticket only.
- For each task run its focused check below, relevant package tests, typecheck, lint and `pnpm check` once. Run the full push tier once per wave. Use a reviewed PR per issue. Run `roborev review --branch --panel pre_merge --wait` before merge. Benchmark only on an authorized machine. No Mac benchmarks.

## Review Focus

1. Identical IDs across projects must not leak a decision or old input (12, 17, 19).
2. An unnamed notice races two bridge holds. There is no implicit authority and no collapsed pair of real holds (05).
3. A failed post spools expanded multiline text before normal redaction. Preserve no raw prompt prefix, secret or following line (09, 10).
4. A font loads or the inspector opens mid-walk. Anchor lines still identify the right body without overlapping a requester (16, 18, 20).
5. Losing one project while in history must leave the others legible and live (12, 19). Once it has caught up, one chime tells what opened meanwhile and is still open; nothing already known sounds again (#622).

## File boundaries and interfaces

The first contract ticket owns the policy only. Adapter and domain tasks own source truth. The transport task owns the protocol addition, engine subscriber and CLI. The data task consumes committed envelopes. City and UI tasks consume the typed projections. Each ticket below lists its own paths. Search the repository for the listed symbol before adding a second definition.

- `ViewerContext` has readonly `surface`, `mode`, `paired`, `connection` and `privacy`. `ViewerCapabilities` has readonly booleans `answerRequests`, `readCode` and `openSessions`. These gate potential actions, never a stale or particular request.
- Extend the existing data sync options into `CitySyncOptions` with an abortable fetch, paired session secret, injected clock, retry scheduler and a city store. `CitySnapshot` exposes a map by project ID with cursor, connection, state, attention and a 200-event tail. `ScopedAgent` carries project, agent, optional session, current activity, tools and requests. `ScopedRequest` carries project ID and PendingRequest. Encode tuple keys as JSON arrays. Resolve an action by original IDs.
- The aggregate stream starts with `registry` containing project IDs, names and heads. Each `event` carries a StoredEnvelope. A `resnapshot` invalidates a supplied project or the whole subscription. Bootstrap buffers up to the existing stream queue bound, never silently skips. A new registry reconciles added and removed projects. Resume only from proved project cursors or take fresh snapshots. Never parse a global sequence from project-local cursors.
- `Change` holds event kind, project ID, optional agent ID, event ID, receivedAt, sequence, elapsed-time origin and structured summary fields. `DescriptionOptions` includes privacy, live or replay time, and a stable identity map. `Description` returns name, discriminator, primary line, optional context, source qualification and plain accessible text. Use the same descriptions in the list and scene.
- Pass the new fields in the filtered hook payload as `promptLine` or `title`. Never repurpose a raw `prompt` as an already filtered excerpt. Legacy inputs without these fields must keep their old event shape and deduplication behavior. All local prompt and title text passes the shared 96-code-point rule. Mask before truncation. When validation fails omit the optional field. Join a turn only by its recorded session. Privacy hides the local line and title. Before any new field can ship, test filtering at the HTTP and stream writers, even if the CLI renderer already omits it. Fan out canonical events, then select the response for the resolved credential. Never mutate a shared object.
- Use a bounded parser on the trusted shim path for the two context-bearing hooks. Keep ordinary tool calls on the existing shell and curl path. Never load code from a supervised working directory. Ship a self-contained redactor from existing release tooling. Keep the verified loopback POST and spool protections. Document the missing-runtime behavior before installing.

## Stream contract and compatibility

- Extend `GET /v1/attention/events` with `?view=city`. With no query preserve the exact existing global attention feed. The initial `registry` frame negotiates city support. On an ordinary attention `snapshot` instead, keep the previous single-project reader and current capability limits. Never treat an auth failure or invalid frame as a successful negotiation. Keep the existing read-only staging implementation and its strict route coverage test unchanged. Do not add a hosted endpoint.
- Use the existing read middleware, no-store policy, stream cap, heartbeat interval, 1,000-frame queue and session revocation. Subscribe before capturing heads. After a successful local project creation notify the hub after commit. Reconcile the registry on heartbeats as a backstop. Send the updated registry before events for an unknown project. On revocation abort delivery and discard queued data.
- The CLI's `taskville events follow --all --json` requests the same representation in observer mode. It cannot join an answering audience. A paired live client can identify its displayed project filter when subscribing. Keep the same per-runtime deadlines. Apply [#589 D1](https://github.com/jfvorwald/taskville/issues/589) when the request arrives. Only a prior selection or a sole project qualifies a paired live window to hold Codex. In All with multiple projects, that window can hold Claude Code across the projects shown. Never use total subscriber count as evidence of a responder. Agent feeds, ordinary attention, replay, unpaired and CLI readers contribute no new holds. Use the existing project-specific event subscription to represent a paired live viewer for legacy clients. Keep a separate M12 first failing test for the publisher.
- Use named server-sent events. `registry` carries e.g. `{"projects":[{"id":"a","name":"Kite Fen","head":14}]}`. Each `event` is the complete authorized stored envelope, including `projectId` and `ingestSequence`. Reuse a committed fixture envelope as the protocol test vector. A `heartbeat` carries `{"heads":[["a",14]]}`. For loss or overflow send `resnapshot` with `{"projectId":"a","reason":"slow_consumer"}`. Omit project ID for a global cut-off. Then close. Do not use a single EventSource ID across projects.
- On reconnect send an optional URL-encoded JSON array of distinct `[projectId, after]` pairs in `cursors`. Bound its encoded length to 2 KiB. If it would exceed that size omit it and fetch fresh snapshots. Reject negative, duplicate, unsafe and malformed cursors. Compare accepted cursors with registry heads, replay the missing sequences from storage before live delivery and resnapshot an ahead cursor. Only a contiguous sequence may advance a client's cursor. Subscribe once and limit concurrent initial HTTP reads to three. Deduplicate IDs, cancel stale generations and retain partial status while a project retries.
- Fetch the 200 newest positions ending at each snapshot cursor using the [exact range](../specs/2026-12-23-living-miniature-design.md#recent-activity). Use response pages only from that generation and verify cursor continuity. Run `pnpm exec vitest run deploy/staging/test/contract.test.ts` when the client adopts the representation.

## Local context contract

- Add `--prompt-line` to the two install previews. Without opt-in, omit the human line even for a newly installed shim. Use separate installer-generated modes for context, ordinary tools and legacy invocations. Recognize and remove old and new owned commands without touching edited handlers. Only project-scoped, temporary homes may be written during tests.
- Use the absolute trusted `process.execPath` recorded by the installer and the installed filter path. Never look in a supervised checkout or on its PATH. Clear inherited loader options at invocation. Bound input in memory to the existing hook limit. Parse one JSON object and project known routing fields, optional masked title for SessionStart and the allowed first line for UserPromptSubmit. Exclude helper return notifications before making a prompt event. Drop the raw fields. Apply the same validation again before normalizing, hashing or persisting an event. Legacy replays never acquire new text.
- Reuse the release's Rolldown step for the filter entry and its shared redactor. Include it in the installed file set, preview, removal and PATH_REWRITES checks. Exercise the built artifact with `pnpm test:release` as well as source tests. If the runtime or filter is missing, input is malformed, time expires or a safe projection cannot be made, never spool raw bytes. Skip that record with a content-free indication and let the calling tool continue. Preserve the existing oversize marker for its actual size case. Never add a dependency to the ordinary tool path or lengthen a synchronous Codex hook.
- For both snapshot and SSE and for timeline state and events, filter per reader as specified in [What each reader receives](../specs/2026-12-23-living-miniature-design.md#what-each-reader-receives). Test a paired session and a direct CLI-token reader concurrently in both orders. The local projections and replays for each must agree. Preserve canonical events, storage and hashes. Never persist context to browser storage, logging or exports.

## Integration order

Read the **After** line in each task as its prerequisites. Once M11.04 lands start independent permission, domain, installation and scene work. M11.14 runs the placement trial before M11.15. M11.22 is the first shared-store comparison and does not require prompt capture. Mount it only in the existing test-hook build. M11.19 removes this switch when the real composition is ready. Any hook or overlay input added before its last consumer migrates must remain optional with a safe fallback. The final client has one live subscription. Exercise a short-call trace, the full Busy minute, the paired Everyday bridge and real local sessions throughout.

## Complexity tracking

| Addition | Reason | Bound |
| --- | --- | --- |
| One authenticated local event stream | One open connection per project can starve the decision card. | Existing queue, heartbeat and revocation limits. No new listener or credential. |
| A prompt filter in the installed hooks | The ordinary source redactor runs after a failed post has already written to disk. | Existing runtime and masking code. No extra service. |

**Constitution check before and after design** · The headless engine stays independent and CLI-observable. Events remain immutable, projections rebuildable and deterministic. Observations and presentation are distinguished. Commands keep existing authorization. Regressions start red. Shared geometry, one client and bounded data replace per-project views. Recheck against accepted tickets in the milestone retrospective.

---

### M11.04 · Declare viewer capabilities before wiring the city

**After** M11.03. **Lane** web-ui. [Issue 572](https://github.com/jfvorwald/taskville/issues/572).

**Owns** Create `apps/web/test/data/capabilities.test.ts` and `docs/tasks/M11.04.md`. Modify or add only within `apps/web/src/data/capabilities.ts`.

**Interface** `viewerCapabilities(input: ViewerContext): ViewerCapabilities`.

- [ ] First write the failing regression. Test that watch never inherits local capabilities. Use Vitest table rows with the five context fields. Start with a paired, fresh, non-private watch input and assert all three flags false. Swap surface and mode independently. Exercise every combination, missing fields and invalid values. Verify identical browser and desktop policy. No engine or runtime grants.

```ts
expect(viewerCapabilities(watch)).toEqual({ answerRequests: false, readCode: false, openSessions: false })
```

- [ ] Run `pnpm exec vitest run apps/web/test/data/capabilities.test.ts`. Record the failed assertion or missing contract before source edits.
- [ ] Freeze a pure deny-by-default policy. Exercise surface (browser, desktop, watch), mode (live, history), paired, connection (connecting, live, stale, failed) and privacy. An unpaired, offline, private, watch or invalid context denies all three capabilities. Current paired local live outside privacy permits all three. Current paired local history outside privacy permits recorded code only. No credentials, action wiring or visible change.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.04`. Request independent review and record the reviewed commit.

### M11.05 · Resolve one permission once after a delayed Claude notice

**After** M11.04. **Lane** domain. [Issue 573](https://github.com/jfvorwald/taskville/issues/573).

**Owns** Create `packages/domain/test/attention/delayed-notice.test.ts` and `docs/tasks/M11.05.md`. Modify or add only within `packages/domain/src/reducer/attention/requests.ts`, `packages/domain/src/reducer/retention.ts`, `packages/domain/src/reducer/index.ts`, `packages/domain/test/attention/**`, `packages/domain/test/reducer/snapshots/**`, `packages/domain/src/reducer/attention/types.ts`, `specs/001-headless-foundation/data-model.md`, `packages/demo/test/breaks.test.ts`. Only for the existing reducer version assertions, include `packages/domain/test/reducer/entities.test.ts`, `packages/demo/test/offline.test.ts`, `apps/cli/test/demo.test.ts` and `apps/cli/test/integration.test.ts`. Keep the exact version and digest checks. Include `apps/engine/src/stream/expire.ts` and `apps/engine/test/stream/boot.test.ts` for the existing section 6 startup rule. A folded call that is still waiting must expire on restart even when its displayed request was answered. Keep the existing event, permission and storage interfaces. Include `apps/engine/test/feed/subset-fold.test.ts` only to classify request correlation state in the existing retention guard. Verify the feed’s full replay fallback and keep the structural checks intact. Include `apps/engine/src/bridge/bridge.ts` only for recording a uniquely matched terminal outcome for an outstanding folded call, and `apps/engine/test/bridge/terminal-answers.test.ts` for the registered hook route regression. Keep the canonical hold, exact input and answer rights unchanged. This is the terminal fallback check below. The session-only tool handling in #576 stays separate and takes this commit before integration. Include `apps/engine/src/sources/claude-code/route.ts` and `apps/engine/src/bridge/wire.ts` only to pass the already resolved project and accepted sequence to the internal Claude terminal observer in `apps/engine/src/bridge/bridge.ts`. For the delayed notice timestamp, include `apps/engine/src/sources/claude-code/source.ts` only to preserve the receipt time across asynchronous project lookup. Cover that boundary in `apps/engine/test/sources/claude-code/observe-hook.test.ts`. Keep supplied spool timestamps and the existing hook and storage contracts. M11.09 owns the separate retry comparison in that source. Exercise a second project and a symlinked working directory in `apps/engine/test/bridge/terminal-answers.test.ts`. A completion can only retire a matching request in its own project. Keep the HTTP contract, permission checks, retention and decision authority unchanged.

**Interface** `reduceRequests(state: RequestsState, event: StoredEnvelope): RequestsState`.

- [ ] First write the failing regression. Test that a notice at 6.1 seconds clears at Allow before the shell finishes. Use eventStream in domain/test/attention/envelopes.ts. Emit Bash hold, nameless notification at +6100 ms and engine resolution at +6400 ms. The initial replay still has a second open ID. Test both orders, concurrent tools, forged telemetry, two holds, spool, terminal fallback and deterministic replay. Resolution must come from an authorized source. Adapt the pinned no-tool rule in requests.test.ts with explicit source cases. Include unheld, late delivery after resolution, a conflicting prompt and separate teammate identities.

```ts
expect(openIds(afterAllow)).toEqual([])
```

- [ ] Run `pnpm exec vitest run packages/domain/test/attention/delayed-notice.test.ts`. Record the failed assertion or missing contract before source edits.
- [ ] Merge a nameless Claude permission notice with a unique compatible open bridge hold for the same project, agent and session, either order. Preserve canonical bridge ID, input, first open time and aliases. Never conflate two holds, contradictory tools or guessed teammates. Bump REDUCER_VERSION and exercise checkpoint rebuild. Leave the existing telemetry-to-telemetry rule intact. Keep unrelated tool-less notices separate from named requests. Narrow the exception to the mapped Claude permission notice and a unique compatible named bridge record, including a non-held record. Differing known prompt IDs veto a match. Preserve a recorded resolution time and require evidence of the same prompt and time interval to absorb an out-of-order notice after Allow. Leave ambiguous notices session-only.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.05`. Request independent review and record the reviewed commit.

### M11.06 · Retire closed sessions and count only observed work

**After** M11.05. **Lane** domain. [Issue 574](https://github.com/jfvorwald/taskville/issues/574).

**Owns** Create `packages/domain/test/attention/presence.test.ts` and `docs/tasks/M11.06.md`. Modify or add only within `packages/domain/src/selectors/{presence,index,attention}.ts`, `packages/domain/test/attention/**`, `apps/web/src/data/domain.ts`, `apps/cli/src/status.ts`, `apps/cli/test/{real-sessions,retired,units}.test.ts`, `apps/web/src/city/movement/models.ts`, `apps/web/test/city/movement/**`, `apps/web/src/overlays/header/**`, `apps/web/test/overlays/header/**`.

To feed the selector to the bodies and header, include `apps/web/src/city/movement/{CityAgents.tsx,selectors.ts,CityAgents.closed.browser.test.tsx}`, the work loop in `apps/web/src/city/agents/{types,workLoop,AgentBlock}.ts*` and `apps/web/src/city/crew/teams/TeamDecorations.tsx` with `apps/web/test/city/agents/scale-and-loops.test.ts`, and the attention refresh in `apps/web/src/data/store.ts` with its tests. Include `apps/cli/test/tree.test.ts` only for the `active` count. Update the matching sentences in `specs/001-headless-foundation/contracts/cli.md` and the attention rules in `specs/001-headless-foundation/data-model.md`.

**Interface** `presence(state: ProjectState, agentId: string): Presence`.

- [ ] First write the failing regression. Test that a separately working helper survives a closed main session. Use the attention envelope builder. Start a session and a reading helper, end the parent session and query the remaining bodies and count. Exercise an end without Stop, two sessions for one agent, waiting, unknown, failed turn, reopened work and pending requests. Assert the displayed CLI status and header agree, with a parent closed and helper still active.

```ts
expect([presence(s, main), presence(s, helper)]).toEqual(["closed", "working"])
```

- [ ] Run `pnpm exec vitest run packages/domain/test/attention/presence.test.ts`. Record the failed assertion or missing contract before source edits.
- [ ] Use current session, endedAt, openSessionCount, finishedAt, current requests and lastTurn. Return working, needs_you, waiting, idle, failed, unknown or closed. An ended agent leaves occupancy. Preserve still-open decisions separately. Only an observed working activity or running tool counts. Export the selector for both client and CLI consumers. Use that selector in the CLI, moving bodies and real header. A closed person leaves occupancy and counts even if a pending decision still needs its own row. Keep the heuristic flag through movement.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.06`. Request independent review and record the reviewed commit.

### M11.07 · Warn about silent main sessions without inventing connections

**After** M11.06. **Lane** domain. [Issue 575](https://github.com/jfvorwald/taskville/issues/575).

**Owns** Create `packages/domain/test/attention/main-silence.test.ts` and `docs/tasks/M11.07.md`. Modify or add only within `packages/domain/src/selectors/{attention,presence}.ts`, `packages/domain/src/reducer/{entities/index,entities/agents,entities/sessions,entities/tool-calls,entities/types,index}.ts`, `packages/domain/test/reducer/{late-events.test.ts,entities.test.ts,snapshots/**}`, `packages/domain/test/attention/**`, `packages/demo/test/{breaks,offline}.test.ts`, `apps/cli/test/{demo,integration}.test.ts`, `apps/engine/src/feed/tool-calls.ts`, `apps/engine/test/feed/feed-closure.test.ts`, `apps/web/src/data/store.ts`, `apps/web/test/data/store.test.ts`, `specs/001-headless-foundation/data-model.md`.

**Interface** `attention(state: ProjectState, now: number, options?): Attention[]`.

- [ ] First write the failing regression. Test that working main sessions cross the ten-minute threshold without an explicit connected event. Feed the selector live recorded tool starts at time zero and move the injected clock either side of the ten-minute boundary. An unknown connection currently never qualifies. Exercise both runtimes, a helper, idle, explicit disconnect, refreshed work and replay clock reversal.

```ts
expect([silentAt(600000), silentAt(600001)]).toEqual([false, true])
```

- [ ] Run `pnpm exec vitest run packages/domain/test/attention/main-silence.test.ts`. Record the failed assertion or missing contract before source edits.
- [ ] Qualify observed open working Claude and Codex sessions with unknown connection in addition to connected helpers. Exclude explicit disconnects, closed, idle, waiting, attention and late-only sessions. Project optional Session.lastLiveWorkAt for non-late live tool or activity starts owned by that session. Clear on reopen, use the later of matching live times, and bump REDUCER_VERSION. Require evidence for the current work. Keep injected time, the existing threshold and a heuristic duration. Suppress warnings on stale transport in the presenter. Never fabricate connections.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.07`. Request independent review and record the reviewed commit.

### M11.08 · Verify questions and plans before offering permission answers

**After** M11.04. **Lane** engine. [Issue 576](https://github.com/jfvorwald/taskville/issues/576).

**Owns** Create `apps/engine/test/bridge/interactive-tools.test.ts` and `docs/tasks/M11.08.md`. Modify or add only within `docs/spikes/S-6-question-plan.md`, `apps/engine/src/bridge/{bridge,wire}.ts`, `apps/engine/test/bridge/**`, `apps/engine/src/commands/service.ts`, `apps/engine/test/commands/**`. For the existing session-only card, `apps/web/src/overlays/action-card/{ActionCard.tsx,ActionCard.browser.test.tsx,action-card.module.css}` and `apps/web/src/overlays/action-card/sessionPreview.ts` belong to this ticket before #585. For findings in the preview line from #577, `packages/adapters/src/redact/context.ts`, `packages/adapters/test/context.test.ts` and the built `apps/cli/hooks/context-filter.mjs`. Keep at most one masked, labeled line of the recorded question or plan. Mark incomplete input, hide it in privacy mode and leave the full review to the session. Never add a decision or an input lookup.

**Interface** `PermissionBridge.handle and the existing command service, no new public API`.

- [ ] First write the failing regression. Test that plain Allow never answers a question or approves a plan. Use bootBridge, permissionHook and postPermission from engine/test/bridge/helpers.ts. Vary only tool_name with a live subscriber, then inspect bridge.stats() and the committed notice. Check a Bash control and a similar unrelated name. Distinguish real observations from fixtures. Record any blocked observation explicitly and require it in M11.20.

```ts
expect([heldFor("AskUserQuestion"), heldFor("ExitPlanMode")]).toEqual([false, false])
```

- [ ] Run `pnpm exec vitest run apps/engine/test/bridge/interactive-tools.test.ts`. Record the failed assertion or missing contract before source edits.
- [ ] Classify exactly AskUserQuestion and ExitPlanMode before a hold. Display only the session action when known. Refuse generic Allow in the service. Capture both in disposable Claude Code sessions with project-local config only. Retain version, hook and field names and synthetic shapes. Keep unsupported handling in force even if live evidence is delayed. Track outstanding observation in M11.20 without holding back the safe client.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.08`. Request independent review and record the reviewed commit.

### M11.09 · Protect prompt and title text before either shim can spool it

**After** M11.04. **Lane** cli. [Issue 577](https://github.com/jfvorwald/taskville/issues/577).

**Owns** Create `apps/cli/test/shim/context.test.ts` and `docs/tasks/M11.09.md`. Modify or add only within `apps/cli/hooks/{claude-code-shim,codex-shim}.sh`, `apps/cli/{hooks,src/hooks}/context-filter.mjs` (the first is built from the second and committed, so Biome skips it in `biome.json`), `apps/cli/src/commands/install*.ts`, `apps/cli/test/{shim,install}/**`, `apps/cli/docs/hooks-security.md`, `packages/adapters/src/redact/{context,index}.ts`, `packages/adapters/test/context.test.ts`, `scripts/release/{src,test}/**`, `apps/cli/test/claude-code-hooks.test.ts`. For the engine and shim lock race in `apps/engine/test/sources/claude-code/spool.test.ts`, use an ordinary tool event with its installed mode. Keep the live lock, PID, two replayed records and cleanup assertions unchanged. In `tests/e2e/claude-code-telemetry/harness.ts`, exercise the installed hook modes with a temporary home and the selected absolute runtime. Preserve the live evidence, spool, timing and replay checks on hosts without a system Node. Keep `packages/adapters/src/redact/text.ts`, the engine and the database schema as they are on main. In `packages/adapters/src/redact/context.ts`, omit the optional prompt or title line when it may pass a credential. Always keep the routing metadata. Remove the V7 migration and the retry comparison from this branch.

**Interface** `localLine(value: unknown): string | undefined`.

- [ ] First write the failing regression. Test that a secret and second line never reach the wire, temporary file, spool or stderr. Use cli/test/shim/harness.ts with a disposable home and a local stub. Submit a known test credential and a distinct second line, capture outgoing bytes and temporary writes on success and failure. Both shims up and down, lost response, escaped and duplicate keys, Unicode, malformed, over-limit and absent filter. Test install and removal in disposable homes only. Use the existing nested and parallel task-notification fixtures. Pin the missing-runtime fallback and run pnpm test:release for shipped filters and both session runtimes.

```ts
expect(allCapturedBytes).not.toContain(secret)
expect(allCapturedBytes).not.toContain(secondLine)
```

- [ ] Run `pnpm exec vitest run apps/cli/test/shim/context.test.ts`. Record the failed assertion or missing contract before source edits.
- [ ] Use bounded in-memory JSON parsing before any temporary or durable write. Pin the context mode in the installer for UserPromptSubmit and SessionStart. Use the existing runtime, trusted installed paths and shared redactor for these hooks only. Keep the shell and curl path for tool calls with no Node startup. An unclassified invocation must protect context too. Recognize both old and new commands on uninstall. Reduce prompt hooks to routing metadata and masked first line. Apply the same bound to session_title. No raw argv or regex JSON parser. Fail to metadata or a skipped marker and let the caller continue. Preserve ordinary tool events and replay IDs. Package the filter and preview its installation. Use the Node executable selected during installation and a release-built filter. Never rely on PATH or the working directory. Suppress helper task notifications only in the new filtered path before emitting any submission. Leave existing raw replays unchanged. Preserve compatibility and explicit prompt-line opt-in.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.09`. Request independent review and record the reviewed commit.

### M11.11 · Carry all live projects on one bounded connection

**After** M11.08. **Lane** engine. [Issue 579](https://github.com/jfvorwald/taskville/issues/579).

**Owns** Create `apps/engine/test/stream/city.test.ts` and `docs/tasks/M11.11.md`. Modify or add only within `apps/engine/src/stream/{city,hub,routes,attention,boot,subscriber}.ts`, `apps/engine/src/projects/index.ts`, `apps/engine/src/bridge/bridge.ts`, `apps/engine/src/feed/**`, `apps/engine/test/{stream,feed,projects}/**`, `apps/engine/test/bridge/viewer-presence.test.ts`, `packages/protocol/src/{sse,index}.ts`, `packages/protocol/test/city-stream.test.ts`, `apps/cli/src/{main,commands/events,commands/serve}.ts`, `apps/cli/test/city-follow.test.ts`, `specs/001-headless-foundation/contracts/{cli,http-api}.md`.

**Interface** `GET /v1/attention/events?view=city and taskville events follow --all --json`.

- [ ] First write the failing regression. Test that a commit during bootstrap is neither lost nor repeated. Use bootInProcess, ingest and SseReader in engine/test/stream/helpers.ts. Capture two different heads, pause the first snapshot, commit new events, release, reconnect and compare the delivered sequences. Test new and legacy frames, revocation, project addition, disconnect, overflow and snapshot races. Verify CLI readers, agent feeds and all-project observers never cause holds. Cover both runtimes and multiple windows, including filter changes. Keep existing single-project cursor semantics and staging contract tests. Test #589 D1 at hook arrival. A paired live window can hold Codex in its selected project or the sole project. With several projects in All and no other eligible window, record the request and return immediately to the terminal. Check a second window already on the requesting project, a later filter change, and a Claude Code hold across all displayed projects.

```ts
expect(sequencesByProject).toEqual({ a: [2, 3], b: [7] })
```

- [ ] Run `pnpm exec vitest run apps/engine/test/stream/city.test.ts`. Record the failed assertion or missing contract before source edits.
- [ ] Deliver CLI observation before web consumption. Opt into a new representation on the existing attention stream. Retain its ordinary snapshot mode for older and read-only peers. Send registry with independent heads then scoped committed events. Publish discovery after project creation commits. Recover gaps and slow consumers with bounded resnapshot. Separate generic readers from eligible local viewers. Apply only the approved presence rule in #589. No change to authentication or command grants.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.11`. Request independent review and record the reviewed commit.

### M11.12 · Compose project snapshots and recent events by scoped identity

**After** M11.07, M11.11. **Lane** web-ui. [Issue 580](https://github.com/jfvorwald/taskville/issues/580).

**Owns** Create `apps/web/test/data/citySync.test.ts` and `docs/tasks/M11.12.md`. Modify or add only within `apps/web/src/data/{city,citySync,cityTypes,recent,domain}.ts`, `apps/web/test/data/{city,citySync,recent}.test.ts`.

**Interface** `startCitySync(options: CitySyncOptions): Sync, CitySnapshot, ScopedAgent, ScopedRequest, recentChanges(events: readonly StoredEnvelope[]): readonly Change[]`.

- [ ] First write the failing regression. Test that the 00:29 Git change survives reconnect without an agent. Use web/test/data/fake-engine.ts with two instance IDs and a shared agent ID. Return a 29 s Git commit only in the tail. Reconnect at 30 s without another event. Same IDs across projects, 20 projects, stale snapshots, new project, reconnect, clipped history, four edits interrupted by a failure. No local event ring for watch.

```ts
expect(latest.kind).toBe("git.commit")
expect(latest.agentId).toBeUndefined()
```

- [ ] Run `pnpm exec vitest run apps/web/test/data/citySync.test.ts`. Record the failed assertion or missing contract before source edits.
- [ ] Keep independent project state and cursors. Subscribe before reading snapshots. Bound concurrent reads to three. Fetch the last 200 timeline positions ending at each snapshot cursor, then apply contiguous buffered events. Drop duplicates. Bound queues, resnapshot gaps, preserve stale states, and discard superseded generations. Do not derive the recent line from the retained last call. Read the exact inclusive tail by sequence, including page cursors. On receiving an ordinary attention snapshot from an older host, switch to the existing read path and keep its capability restrictions. The later prompt fields remain optional.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.12`. Request independent review and record the reviewed commit.

### M11.21 · Clear expired holds after an observed turn boundary

**After** M11.07, M11.11. **Lane** engine. [Issue 590](https://github.com/jfvorwald/taskville/issues/590).

**Owns** Create `apps/engine/test/bridge/released-hold.test.ts` and `docs/tasks/M11.21.md`. Modify or add only within `apps/engine/src/bridge/{bridge,wire}.ts`, `apps/engine/src/sources/{claude-code,codex}/source.ts`, `apps/engine/test/bridge/{permission,terminal-answers,codex-permission}.test.ts`, `apps/engine/test/sources/released-boundaries.test.ts`, `apps/cli/src/commands/serve.ts`, `apps/cli/test/serve/released-requests.test.ts`, `specs/001-headless-foundation/data-model.md`.

**Interface** `PermissionBridge observes a committed boundary after release, using the existing request.resolved event`.

- [ ] First write the failing regression. Test that a timed-out hold stays visible until a subsequent Stop and then disappears. Use bootBridge and ManualScheduler with an open Claude hook. Advance beyond the configured deadline, simulate an unseen terminal refusal, then ingest a later Stop. The original projection stays open. Cover the 90 s and 5 s defaults, configuration overrides, no observed terminal answer, a new prompt and session end, unrelated agent or session, late data, a still-held pair, ambiguous matching and reconnect. Jump wall time past the deadline while the monotonic hold is active, including across a Stop. Verify no closure until a genuine release followed by a fresh boundary. Replay the engine resolution twice.

```ts
expect([afterTimeout.open, afterStop.open, afterStop.decision]).toEqual([true, false, undefined])
```

- [ ] Run `pnpm exec vitest run apps/engine/test/bridge/released-hold.test.ts`. Record the failed assertion or missing contract before source edits.
- [ ] Record expiresAt only as an advisory display deadline. Mark the actual release in the bridge when its monotonic timeout removes the hold, or its documented fall-through path runs. Require an open canonical record, positive release marker and no outstanding hook. On a fresh, committed, later same-project and same-session boundary from the owning source, append engine request.resolved with answered_elsewhere and no invented decision. Wire afterIngest for both sources while preserving Codex call tracking. Ignore duplicates, old or spooled events, aliases and lossy attribution. Keep the reducer rule that telemetry alone never closes a held request. Preserve restart expiry and #116. No reducer version change.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.21`. Request independent review and record the reviewed commit.

### M11.10 · Retain local masked prompt context and an optional named title

**After** M11.09, M11.21. **Lane** adapter. [Issue 578](https://github.com/jfvorwald/taskville/issues/578).

**Owns** Create `packages/domain/test/reducer/local-context.test.ts` and `docs/tasks/M11.10.md`. Modify or add only within `packages/protocol/src/payloads.ts`, `packages/protocol/test/local-context.test.ts`, `packages/adapters/src/{claude-code/core/map,codex/map}.ts`, `packages/adapters/test/{claude-code/core,codex}/**`, `packages/domain/src/reducer/{entities/types,entities/sessions,entities/index,index}.ts`, `packages/domain/test/reducer/**`, `apps/engine/src/sources/{claude-code,codex}/**`, `apps/engine/src/ingest/normalize.ts`, `apps/engine/test/sources/**`, `apps/engine/src/http/local-context.ts`, `apps/engine/src/stream/{city,routes,subscriber,attention}.ts`, `apps/engine/src/timelines/routes.ts`, `apps/engine/test/{stream,timelines}/local-context.test.ts`, `apps/cli/src/commands/events.ts`, `apps/cli/test/local-context.test.ts`, `specs/001-headless-foundation/contracts/{events,cli,http-api}.md`, `docs/guide/privacy.md`, `apps/engine/test/ingest/normalize.test.ts`, `apps/cli/test/real-sessions.test.ts`, `packages/demo/test/breaks.test.ts`.

**Interface** `Session.title?: string and Session.promptLine?: string`.

- [ ] First write the failing regression. Test that a blank first line clears earlier context even with a second line. Use domain/test/reducer/events.ts to send two successive prompts to one session, the second with an empty first line. Pair this with bootInProcess and SseReader for the raw reader checks. Trace both adapters through restart, snapshots, old spools and CLI. Verify the redacted and paired replays each match their corresponding snapshot and hash, including pagination, reconnect, replay from checkpoint, revocation and both reader orders. Assert no raw prompt or secret persisted. Keep new text out of diagnostics, export and watch. Distinguish title from username. Exercise nested and parallel helper fixtures, untrusted batch input, opt-out, status JSON and unfiltered CLI token HTTP requests. Repost old raw helper notifications across an upgrade and assert duplicate rather than conflict.

```ts
expect(currentSession(next).promptLine).toBeUndefined()
```

- [ ] Run `pnpm exec vitest run packages/domain/test/reducer/local-context.test.ts`. Record the failed assertion or missing contract before source edits.
- [ ] Allow optional title on session.started and promptLine on session.prompt_submitted. Remask with localLine before persistence, including legacy ingress and direct batches, before stripping controls, hashing or storing. Keep a line break from joining two lines. Filter at engine serialization for every non-session reader. Omit the two new fields from project snapshots, project and city SSE (backlog and live), timeline state and event pages. Return a hash of the state actually sent and preserve the original stored state, hashes and IDs. Test direct CLI-token HTTP reads and both events follow modes against a simultaneous paired session. A new submission replaces or clears context. Old empty payloads still replay. Bump the reducer version. No new logs or route. Audit diagnostic and export paths. Only the new context filter suppresses helper notifications. A legacy raw notification still emits its original empty session.prompt_submitted event. Never extract human text from legacy payloads. Preserve raw legacy hook semantics, including the empty crew goldens. Preserve all pre-upgrade event identities. Do not let older late context overwrite a new turn.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.10`. Request independent review and record the reviewed commit.

### M11.14 · Shape A’s six named landmarks and door slots in all themes

**After** M11.04. **Lane** web-city. [Issue 581](https://github.com/jfvorwald/taskville/issues/581).

**Owns** Create `apps/web/test/city/layout/miniature.test.ts` and `docs/tasks/M11.14.md`. Modify or add only within `apps/web/src/city/{layout,buildings,lighting}/**`, `apps/web/src/themes/**`, `apps/web/test/city/{layout,buildings,lighting}/**`, `apps/web/test/themes/**`, `apps/web/e2e/lighting.spec.ts`, `apps/web/src/city/layout/Placement.browser.test.tsx`. For the placement trial, `apps/web/src/city/crew/subagents/spots.ts` and `apps/web/src/city/crew/subagents/CityCrew.history.browser.test.tsx` cover the helper offsets and their exact radius expectations before #582. Use the shared crew positions and return timing when reserving space. Keep character meshes and animation in #582. For the shorter Workshop approach, `apps/web/test/city/runtime/rebuild.test.ts` owns the mid-walk setup timing only. Preserve the distance assertion and all tab-resume behavior, including the 2,000 ms absence boundary. The placement check also covers `apps/web/src/city/interaction/CameraDriver.tsx` so the controls preserve the active layout’s framing on zoom, reset and resize. Keep the existing controls and default bounds. Include `apps/web/test/city/crew/subagents/spots.test.ts` for the placement proof. Test the reserved spaces and spacing independently from which helper arrives first. Keep return timing, row spacing, reach and marker clearance checks. The placement trial also owns the call to `workSpot` in `apps/web/src/city/crew/subagents/SubagentCrew.tsx` before #582. Give the renderer and placement test the same parent position so helpers can stay on the ground at outside stops without crowding the plaza. Leave meshes, animation timing and attention styling to #582. Include `apps/web/src/city/movement/navigator.ts` only for the final approach to a queue position in the occupied placement trial. A straight segment from its anchor crosses earlier positions even when the entire row moves. Keep the existing navigator API, FIFO promotion and slot assignment. Include `queueSpot` in `apps/web/src/city/movement/navigator.ts` only to read where a waiting line stands from the layout. The shared rule puts half of Workshop's line at Dispatch's door. Keep the navigator API, FIFO promotion and slot assignment. M11.16 keeps route reservations, interruptions and camera behavior.

**Interface** `buildCityLayout(): CityLayout and the existing theme palette types`.

- [ ] First write the failing regression. Test that Workshop slots stay nearer Workshop than Review. Project the six door zones from buildCityLayout with the default camera. Check all Workshop slots against the chosen roof and route each through the graph. Use fixed-size silhouette placeholders in the browser trial. Test all six cells and rest sites, a fifth Workshop arrival and reachability of every slot. Compare the empty scene with A. Run the browser placement trial through Busy at 1440 by 900 with both light states. Reserve the Test Lab dome and Review sign.

```ts
expect(workshopSlots.every(slot => nearestDoor(slot) === "Workshop")).toBe(true)
```

- [ ] Run `pnpm exec vitest run apps/web/test/city/layout/miniature.test.ts`. Record the failed assertion or missing contract before source edits.
- [ ] Move the six areas and both break sites to the grid in the design. Rebuild slot access, collision bounds and the connected street graph. Keep the outer bounds. Reserve the projected bodies and name signs in a Busy trial before detailing the figures. Keep batching, local lighting and all four themes. Use code-built forms only.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.14`. Request independent review and record the reviewed commit.

### M11.15 · Animate Courier and Pip with clear project and request signals

**After** M11.14. **Lane** web-city. [Issue 582](https://github.com/jfvorwald/taskville/issues/582).

**Owns** Create `apps/web/test/city/agents/robots.test.ts` and `docs/tasks/M11.15.md`. Modify or add only within `apps/web/src/city/agents/**`, `apps/web/src/city/attention/**`, `apps/web/test/city/{agents,attention}/**`, `apps/web/src/city/crew/subagents/**`, `apps/web/test/city/crew/subagents/**`. Extended while building, because these place things at the height of the old head or recognized the old body's parts: `apps/web/src/city/crew/teams/{TeamDecorations,ReducedMotion.browser.test}.tsx`, `apps/web/src/city/crew/attention/TeamAttribution.tsx`, `apps/web/src/city/movement/CityAgents.tsx` (two props), `apps/web/src/city/movement/CityAgents.{clock,strict,crew.cycles}.browser.test.tsx`, `apps/web/src/city/breaks/{harness.fixture,BreakTime.browser.test}.tsx`, `apps/web/src/city/layout/Placement.browser.test.tsx` and `apps/web/test/city/layout/miniature.test.ts`.

**Interface** `AgentBlock and the current crew renderer, no new external API`.

- [ ] First write the failing regression. Test that the raised palm clears the visor at default city yaw. Use an orthographic camera matching the city and transform projected body and hand extents in the request pose. Test both the main renderer and the parent-linked crew renderer. Verify resting, walking, reading, interruption, breaks and both lights at native sizes. Assess height, 3:1 silhouette and cost against a real crowd. No per-frame allocations.

```ts
expect(projectedGloveLeft - projectedHeadRight).toBeGreaterThan(0)
```

- [ ] Run `pnpm exec vitest run apps/web/test/city/agents/robots.test.ts`. Record the failed assertion or missing contract before source edits.
- [ ] Use the chosen procedural robot silhouettes. Instance and share fixed parts. Reuse transforms for opposing stride, planted foot, looking at a book and raised palm. A helper stays visibly distinct without progressive shrinking. Keep amber and a static reduced-motion signal. Reserve both body and glove extents for labels. Do not overwrite concurrent label work. Share Pip with the separate renderer for helpers whose parent is known, including nested helpers. Keep one body per agent.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.15`. Request independent review and record the reviewed commit.

### M11.22 · Mount the all-project city early for paired comparisons

**After** M11.12. **Lane** web-ui. [Issue 591](https://github.com/jfvorwald/taskville/issues/591).

**Owns** Create `apps/web/src/wiring/CityPreview.browser.test.tsx` and `docs/tasks/M11.22.md`. Modify or add only within `apps/web/src/{App.tsx,SceneRoot.tsx}`, `apps/web/src/wiring/{cityPreview,index}.ts`, `apps/web/src/overlays/{index.tsx,host/OverlayHost.tsx}`, `apps/web/src/data/{react,store}.ts`, `apps/web/src/overlays/header/attentionSync.ts`.

**Interface** `Existing App and SceneRoot composition using CitySnapshot and the test-hook build`.

- [ ] First write the failing regression. Test that the paired city receives two projects before the final overlay change. Use the existing App.browser.test.tsx harness. Publish both Everyday registry entries and count active city subscriptions during a React remount. The old client can show only one project. Check one listener after remount, selection with repeated IDs, no duplicate hold or chime, no action in History, return to legacy paths for older capabilities and cleanup on unpair.

```ts
expect([projectCount, visibleAgents, activeSubscriptions]).toEqual([2, 6, 1])
```

- [ ] Run `pnpm --filter @taskville/web run test:browser src/wiring/CityPreview.browser.test.tsx`. Record the failed assertion or missing contract before source edits.
- [ ] Connect the shared data store and the existing city and overlay host behind the existing test-only build flag. Replace the ordinary subscription while mounted. Never run two viewer paths. Use current bodies, accessible rows and shared policy, without a second decision handler. Capture Everyday with the same fixture and one live request. M11.19 promotes the completed composition and removes the temporary switch.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.22`. Request independent review and record the reviewed commit.

### M11.16 · Reserve slots and explain motion without following the agent

**After** M11.15, M11.22. **Lane** web-city. [Issue 583](https://github.com/jfvorwald/taskville/issues/583).

**Owns** Create `apps/web/test/city/movement/route-reason.test.ts` and `docs/tasks/M11.16.md`. Modify or add only within `apps/web/src/city/{movement,interaction,crew,breaks}/**`, `apps/web/test/city/{movement,interaction,crew,breaks}/**`, `apps/web/e2e/{movement,breaks,interaction}.spec.ts`, `tests/e2e/crews/{crews,envelopes}.spec.ts`.

**Interface** `Existing navigator intent and cameraRig APIs, no new external API`.

- [ ] First write the failing regression. Test that a new request stops the trip without panning the camera. Drive the navigator with the three frozen walk frames and the intermediate request event. Capture the camera transform before selection. Compute the safe point from the active edge. Check 2, 19, 21, 24 and 29.5 seconds, moved targets, interruption from break, selecting a distant helper, hidden tab, reduced motion and replay.

```ts
expect(at24.destination).not.toBe("test_lab")
expect([at29500.walking, at29500.position, viewAfter]).toEqual([false, safePoint, viewBefore])
```

- [ ] Run `pnpm exec vitest run apps/web/test/city/movement/route-reason.test.ts`. Record the failed assertion or missing contract before source edits.
- [ ] Route between connected slots. Keep a visible cause and dotted destination. Wait for a target to survive 350 ms before a new trip. Cancel the destination immediately on a request and stop at a safe point. Keep identity while replanning. Stop autonomous centering. Preserve breaks, chatter and reduced motion.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.16`. Request independent review and record the reviewed commit.

### M11.13 · Preserve possibly and unknown in labels and the list

**After** M11.16, M11.21. **Lane** web-ui. [Issue 584](https://github.com/jfvorwald/taskville/issues/584).

**Owns** Create `apps/web/test/data/describe.test.ts` and `docs/tasks/M11.13.md`. Modify or add only within `apps/web/src/data/{describe,identity,privacy}.ts`, `apps/web/test/data/{describe,identity,privacy}.test.ts`, `apps/web/src/city/{movement/labels,agents/label}.ts`, `apps/web/src/overlays/agent-list/rows.ts`, `apps/web/test/{city/movement,city/agents,overlays/agent-list}/**`.

**Interface** `describeAgent(agent: ScopedAgent, options: DescriptionOptions): Description and describeChange(change: Change, options: DescriptionOptions): string`.

- [ ] First write the failing regression. Test that testing remains qualified while walking and in the list. Use the Everyday 30 s Codex tool and its activity. Compare the projected label, accessible list and moving description under privacy off and on. Same name and folder, same second, missing title, long paths, returned vs succeeded, Git, controls, privacy, Unknown and inferred work. Include 5 ms calls, a missing start in a clipped tail, an interruption and a new turn without evidence.

```ts
expect([label, list, inTransit].every(s => s.includes("Possibly running tests"))).toBe(true)
```

- [ ] Run `pnpm exec vitest run apps/web/test/data/describe.test.ts`. Record the failed assertion or missing contract before source edits.
- [ ] Use the recorded words table for label, inspector, list and screen reader. Stabilize suffixes across filter and membership changes. Preserve guesses on every surface. Keep quoted descriptions separate from real input. No prompt-derived title or guessed ownership. Apply privacy before returning display strings. Keep past-tense work through short gaps with the 650 ms limit. Use optional fields only when present. Keep private names and paths out of accessible descriptions.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.13`. Request independent review and record the reviewed commit.

### M11.17 · Make live requests truthful and review the exact input before action

**After** M11.08, M11.13. **Lane** interaction. [Issue 585](https://github.com/jfvorwald/taskville/issues/585).

**Owns** Create `apps/web/src/overlays/action-card/ScopedDecision.browser.test.tsx` and `docs/tasks/M11.17.md`. Modify or add only within `apps/web/src/overlays/action-card/**`, `apps/web/test/overlays/action-card/**`, `apps/web/src/overlays/host/{props,types}.ts`, `apps/web/test/overlays/host/**`, `tests/e2e/permission/permission.spec.ts`.

**Interface** `live request target { projectId, requestId, agentId, sessionId } and capability-aware intent binding`.

- [ ] First write the failing regression. Test that switching to a same-named request in another project drops the previous fetch result. Reuse the deferred request lookup and SessionProvider setup in ActionCard.browser.test.tsx. Open two projects with the same request ID and resolve the first lookup last. Search visible text and the accessibility tree. Test empty, malformed and clipped inputs, missing tool, no session target, expired hold, privacy, paired and watch, history, two windows racing and a duplicate click. Exercise server refusal as well.

```ts
expect(screen.queryByText(oldSecret)).toBeNull()
expect(sentCommands).toHaveLength(0)
```

- [ ] Run `pnpm --filter @taskville/web run test:browser src/overlays/action-card/ScopedDecision.browser.test.tsx`. Record the failed assertion or missing contract before source edits.
- [ ] Apply the ceiling to input lookup, review, open and decisions. Key each operation to the live target and generation. Treat unknown, unsupported, stale, mismatched or absent evidence as unavailable. No command on ambient click or history. Clear held input and revealed values synchronously on target or privacy change. Enable Allow only after full exact review. Keep additions to host props optional until all consumers migrate in M11.19. Hide controls on hold expiry even when a terminal action is still needed. Verify mismatches across project, session, request and tool.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.17`. Request independent review and record the reviewed commit.

### M11.18 · Place readable labels, decisions and the latest change at each size

**After** M11.13, M11.16, M11.17. **Lane** web-ui. [Issue 586](https://github.com/jfvorwald/taskville/issues/586).

**Owns** Create `apps/web/src/overlays/miniature/Layout.browser.test.tsx` and `docs/tasks/M11.18.md`. Modify or add only within `apps/web/src/overlays/{header,agent-list,bubbles,project-picker,miniature}/**`, `apps/web/src/overlays/host/{collision,anchors,projection}.ts`, `apps/web/src/overlays/host/Anchor*.tsx`, `apps/web/src/city/movement/{AgentLabels.tsx,labels.module.css}`, `apps/web/src/styles/tokens.css`, `apps/web/test/overlays/{header,agent-list,bubbles,host}/**`, `apps/web/e2e/accessibility.spec.ts`.

**Interface** `Miniature overlay bound to CitySnapshot, Description and the shared AnchorSource`.

- [ ] First write the failing regression. Test that Busy has three reachable requests and no overlapping labels. Render the Busy state with the real AnchorSource and measured browser text. Compute rectangle intersections and follow each leader to its own figure at every transition. Sample every quarter second and transition for 60 seconds. Check both compact decisions, phone order, focus, zoom, fallback with no GPU, long input and controls. Avoid name-only keys.

```ts
expect([conflicts, coveredRequests, clippedControls]).toEqual([[], [], []])
```

- [ ] Run `pnpm --filter @taskville/web run test:browser src/overlays/miniature/Layout.browser.test.tsx`. Record the failed assertion or missing contract before source edits.
- [ ] Reserve bodies, place signs and decisions first. Measure text and join displaced labels to their person. Implement desktop, monitor, phone and compact layouts. Keep one recent change visible with its age. Keep the agent list complete. Wire visible numbers 1 through 9 plus N, L and H. Preserve focus in a text field. Suppress chatter before losing work.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.18`. Request independent review and record the reviewed commit.

### M11.19 · Connect the paired client, inspector and read-only history to the city

**After** M11.10, M11.18. **Lane** web-ui. [Issue 587](https://github.com/jfvorwald/taskville/issues/587).

**Owns** Create `apps/web/src/wiring/LivingMiniature.browser.test.tsx` and `docs/tasks/M11.19.md`. Modify or add only within `apps/web/src/{App.tsx,SceneRoot.tsx,SceneRoot.module.css}`, `apps/web/src/wiring/**`, `apps/web/src/overlays/{index.tsx,host/OverlayHost.tsx,agent-panel/**,settings/**,overlays.module.css}`, `apps/web/src/history/**`, `apps/web/src/city/index.tsx`, `apps/web/src/data/{project,store,react,sync}.ts`, `apps/web/src/overlays/OverlayRoot*.tsx`, `apps/web/test/{data,wiring,history,overlays/agent-panel,overlays/settings}/**`, `apps/web/src/audio/{connect,index,soundscape}.ts`, `apps/web/test/audio/**`, `apps/web/src/city/effects/**`, `apps/web/test/city/effects/**`, `apps/web/e2e/{archives,celebrations,history,smoke}.spec.ts`, `apps/web/src/overlays/header/{attention,attentionSync,attentionEffects}.ts`, `apps/web/src/overlays/header/attentionEffects.browser.test.tsx`.

**Interface** `App, SceneRoot and one scoped live model with project-specific history`.

- [ ] First write the failing regression. Test that a live alert from another project exits history and resolves the live target before any action. Use the App.browser.test.tsx setup. Select a recorded request, switch back via a live shortcut and assert the project of the fresh target. Count POSTs separately from input reads. Verify all six agents and two requests in live, archived history, privacy, unpair, partial offline, hidden/resume, late data, no code or action path for watch and no unsupported session launch. For #589 D1, show an unheld Codex request in All projects with “Answer in terminal”. Opening it or selecting its project later must never enable a decision. Also check a supported Codex hold in a preselected or sole project and a simultaneous Claude Code hold in another displayed project.

```ts
expect([mode, target.projectId, submitted]).toEqual(["live", "lantern", 0])
```

- [ ] Run `pnpm --filter @taskville/web run test:browser src/wiring/LivingMiniature.browser.test.tsx`. Record the failed assertion or missing contract before source edits.
- [ ] Use the shared capability policy at every consumer and never instantiate local adapters on a watch surface. Bind scoped identities across selection, list, evidence and priority. Keep the existing one-project feed lazy, clean up old streams, protect stale state and replay. Preserve settings, privacy, sound and history controls. No new delivery surface. Replace the early comparison mount and make the chosen city the only live view. Share scoped request IDs across audio, title, indicators and the city. Avoid retry chimes on reconnect. Keep existing effects below request priority and apply reduced motion.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.19`. Request independent review and record the reviewed commit.

### M11.20 · Prove the running client against the selected study

**After** M11.19. **Lane** review. [Issue 588](https://github.com/jfvorwald/taskville/issues/588).

**Owns** Create `tests/e2e/web/miniature.spec.ts` and `docs/tasks/M11.20.md`. Modify or add only within `tests/e2e/web/miniature/**`, `tests/e2e/web/playwright.config.ts`, `apps/web/e2e/{codes,engine}.ts`.

**Interface** `paired disposable capture harness and the fixed moments API`.

- [ ] First write the failing regression. Test that requests and labels update within a second during motion. Use the shared web Playwright harness with a dedicated code. Timestamp response consumption, mutation and the next painted frame while the same agent is still walking. Check a change to another project too. Verify all acceptance rows, four themes and states, keyboard and contrast. Report platform-specific evidence gaps. No user-level installation, real prompt disclosure, benchmark on Mac or automatic permission answer.

```ts
expect(maxBrowserReceiptToVisibleMs).toBeLessThanOrEqual(1000)
```

- [ ] Run `VITE_TV_TEST_HOOKS=1 pnpm --filter @taskville/web exec vite build && pnpm --filter @taskville/web exec playwright test -c ../../tests/e2e/web/playwright.config.ts miniature.spec.ts`. Record the failed assertion or missing contract before source edits.
- [ ] Start the exact client against a throwaway engine with synthetic names. Open a paired stream before sending the real synthetic held request. Assert the 00:30 answers at browser receipt and throughout the walk. Capture the client and study at matching times without real secrets. Run fresh viewers and an independent Opus screenshot-first review. Compare with private runtime observations and collect separate performance evidence on authorized platforms. Reserve an independent miniature pairing code in the test engine and ensure both web test codes survive the issue limit. Keep the supporting harness with the root spec. Confirm real question and plan observations from M11.08 or keep the acceptance gap open. Test against ed3cb208. No app timing runs on the Mac.
- [ ] Repeat the focused check and require a pass. Complete the task-tier checks and evidence above.
- [ ] Commit the owned paths and report under `M11.20`. Request independent review and record the reviewed commit.
