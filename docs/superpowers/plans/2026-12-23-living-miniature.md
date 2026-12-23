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
- Keep the existing demo and committed moments unchanged. Use recorded fields and the answer key at 30,000 ms. No imported models, post-processing, new dependencies or services. Do not change user-level settings or handle real permission decisions in tests.
- Each visible change requires a same-moment capture against A at each affected size. Record checks, unresolved comparisons, lessons and environment in `docs/tasks/M11.NN.md`. The report belongs to that ticket only.
- For each task run its focused check below, relevant package tests, typecheck, lint and `pnpm check` once. Run the full push tier once per wave. Use a reviewed PR per issue. Run `roborev review --branch --panel pre_merge --wait` before merge. Benchmark only on an authorized machine. No Mac benchmarks.

## Review Focus

1. Identical IDs across projects must not leak a decision or old input (12, 17, 19).
2. An unnamed notice races two bridge holds. There is no implicit authority and no collapsed pair of real holds (05).
3. A failed post spools expanded multiline text before normal redaction. Preserve no raw prompt prefix, secret or following line (09, 10).
4. A font loads or the inspector opens mid-walk. Anchor lines still identify the right body without overlapping a requester (16, 18, 20).
5. Losing one project while in history must leave the others legible and live, with no catch-up chimes (12, 19).

## File boundaries and interfaces

The first contract ticket owns the policy only. Adapter and domain tasks own source truth. The transport task owns the protocol addition, engine subscriber and CLI. The data task consumes committed envelopes. City and UI tasks consume the typed projections. Each ticket below lists its own paths. Search the repository for the listed symbol before adding a second definition.

- `ViewerContext` has readonly `surface`, `mode`, `paired`, `connection` and `privacy`. `ViewerCapabilities` has readonly booleans `answerRequests`, `readCode` and `openSessions`. These gate potential actions, never a stale or particular request.
- Extend the existing data sync options into `CitySyncOptions` with an abortable fetch, paired session secret, injected clock, retry scheduler and a city store. `CitySnapshot` exposes a map by project ID with cursor, connection, state, attention and a 200-event tail. `ScopedAgent` carries project, agent, optional session, current activity, tools and requests. `ScopedRequest` carries project ID and PendingRequest. Encode tuple keys as JSON arrays. Resolve an action by original IDs.
- The aggregate stream starts with `registry` containing project IDs, names and heads. Each `event` carries a StoredEnvelope. A `resnapshot` invalidates a supplied project or the whole subscription. Bootstrap buffers up to the existing stream queue bound, never silently skips. A new registry reconciles added and removed projects. Reconnect with a fresh registry and snapshot. Never parse a global sequence from project-local cursors.
- `Change` holds event kind, project ID, optional agent ID, event ID, receivedAt, sequence, elapsed-time origin and structured summary fields. `DescriptionOptions` includes privacy, locale, live or replay time, and a stable identity map. `Description` returns name, discriminator, primary line, optional context, source qualification and plain accessible text. Use the same descriptions in the list and scene.
- Pass the new fields in the filtered hook payload as `promptLine` or `title`. Never repurpose a raw `prompt` as an already filtered excerpt. Legacy inputs without these fields must keep their old event shape and deduplication behavior. All local prompt and title text passes the shared 96-code-point rule. Mask before truncation. When validation fails omit the optional field. Join a turn only by its recorded session. Privacy hides the local line and title.
- Use a bounded parser on the trusted shim path for the two context-bearing hooks. Keep ordinary tool calls on the existing shell and curl path. Never load code from a supervised working directory. Ship a self-contained redactor from existing release tooling. Keep the verified loopback POST and spool protections. Document the missing-runtime behavior before installing.

## Complexity tracking

| Addition | Reason | Bound |
| --- | --- | --- |
| One authenticated local event stream | One open connection per project can starve the decision card. | Existing queue, heartbeat and revocation limits. No new listener or credential. |
| A prompt filter in the installed hooks | The ordinary source redactor runs after a failed post has already written to disk. | Existing runtime and masking code. No extra service. |

**Constitution check before and after design** · The headless engine stays independent and CLI-observable. Events remain immutable, projections rebuildable and deterministic. Observations and presentation are distinguished. Commands keep existing authorization. Regressions start red. Shared geometry, one client and bounded data replace per-project views. Recheck against accepted tickets in the milestone retrospective.

---

### M11.04 · Declare viewer capabilities before wiring the city

**After** M11.03. **Lane** web-ui.

**Owns** `apps/web/src/data/capabilities.ts`.

**Interface** `viewerCapabilities(input: ViewerContext): ViewerCapabilities`.

- [ ] Write `apps/web/test/data/capabilities.test.ts`. Test that watch never inherits local capabilities. Use the nearby harness to construct these observations.

```ts
expect(viewerCapabilities(watch)).toEqual({ answerRequests: false, readCode: false, openSessions: false })
```

- [ ] Run `pnpm exec vitest run apps/web/test/data/capabilities.test.ts`. Confirm the named behavior or missing new interface fails before changing source.
- [ ] Freeze a pure deny-by-default policy. Cross surface (browser, desktop, watch), mode (live, history), paired, connection (connecting, live, stale, failed) and privacy. Unpaired, non-live transport, watch and invalid contexts deny all. Local live permits opening, and outside privacy, review and code. Local history permits only recorded code outside privacy. No credentials, action wiring or visible change.
- [ ] Rerun the focused command and require a pass. Exercise every combination, missing fields and invalid values. Verify identical browser and desktop policy. No engine or runtime grants.
- [ ] Commit only the owned paths, including the report, with `git commit -m "M11.04 Declare viewer capabilities before wiring the city"`. Request independent review and record the accepted commit.

### M11.05 · Resolve one permission once after a delayed Claude notice

**After** M11.04. **Lane** domain.

**Owns** `packages/domain/src/reducer/attention/requests.ts`, `packages/domain/src/reducer/index.ts`, `packages/domain/test/attention/**`, `packages/domain/test/reducer/snapshots/**`.

**Interface** `reduceRequests(state: RequestsState, event: StoredEnvelope): RequestsState`.

- [ ] Write `packages/domain/test/attention/delayed-notice.test.ts`. Test that a notice at 6.1 seconds clears at Allow before the shell finishes. Use the nearby harness to construct these observations.

```ts
expect(openIds(afterAllow)).toEqual([])
```

- [ ] Run `pnpm exec vitest run packages/domain/test/attention/delayed-notice.test.ts`. Confirm the named behavior or missing new interface fails before changing source.
- [ ] Merge a nameless Claude permission notice with a unique compatible open bridge hold for the same project, agent and session, either order. Preserve canonical bridge ID, input, first open time and aliases. Never conflate two holds, contradictory tools or guessed teammates. Bump REDUCER_VERSION and exercise checkpoint rebuild.
- [ ] Rerun the focused command and require a pass. Test both orders, concurrent tools, forged telemetry, two holds, spool, terminal fallback and deterministic replay. Resolution must come from an authorized source.
- [ ] Commit only the owned paths, including the report, with `git commit -m "M11.05 Resolve one permission once after a delayed Claude notice"`. Request independent review and record the accepted commit.

### M11.06 · Retire closed sessions and count only observed work

**After** M11.05. **Lane** domain.

**Owns** `packages/domain/src/selectors/{presence,index,attention}.ts`, `packages/domain/test/attention/**`, `apps/web/src/data/domain.ts`.

**Interface** `presence(state: ProjectState, agentId: string): Presence`.

- [ ] Write `packages/domain/test/attention/presence.test.ts`. Test that a separately working helper survives a closed main session. Use the nearby harness to construct these observations.

```ts
expect([presence(s, main), presence(s, helper)]).toEqual(["closed", "working"])
```

- [ ] Run `pnpm exec vitest run packages/domain/test/attention/presence.test.ts`. Confirm the named behavior or missing new interface fails before changing source.
- [ ] Use current session, endedAt, openSessionCount, finishedAt, current requests and lastTurn. Return working, needs_you, waiting, idle, failed, unknown or closed. An ended agent leaves occupancy. Preserve still-open decisions separately. Only an observed working activity or running tool counts. Export the selector for both client and CLI consumers.
- [ ] Rerun the focused command and require a pass. Exercise an end without Stop, two sessions for one agent, waiting, unknown, failed turn, reopened work and pending requests.
- [ ] Commit only the owned paths, including the report, with `git commit -m "M11.06 Retire closed sessions and count only observed work"`. Request independent review and record the accepted commit.

### M11.07 · Warn about silent main sessions without inventing connections

**After** M11.06. **Lane** domain.

**Owns** `packages/domain/src/selectors/attention.ts`, `packages/domain/src/reducer/{entities/index,entities/sessions,entities/types,index}.ts`, `packages/domain/test/reducer/{late-events.test.ts,snapshots/**}`, `packages/domain/test/attention/**`.

**Interface** `attention(state: ProjectState, now: number, options?): Attention[]`.

- [ ] Write `packages/domain/test/attention/main-silence.test.ts`. Test that working main sessions cross the ten-minute threshold without an explicit connected event. Use the nearby harness to construct these observations.

```ts
expect([silentAt(600000), silentAt(600001)]).toEqual([false, true])
```

- [ ] Run `pnpm exec vitest run packages/domain/test/attention/main-silence.test.ts`. Confirm the named behavior or missing new interface fails before changing source.
- [ ] Qualify observed open working Claude and Codex sessions with unknown connection in addition to connected helpers. Exclude explicit disconnects, closed, idle, waiting, attention and late-only sessions. Project optional Session.lastLiveWorkAt for non-late live tool or activity starts owned by that session. Clear on reopen, use the later of matching live times, and bump REDUCER_VERSION. Require evidence for the current work. Keep injected time, the existing threshold and a heuristic duration. Suppress warnings on stale transport in the presenter. Never fabricate connections.
- [ ] Rerun the focused command and require a pass. Exercise both runtimes, a helper, idle, explicit disconnect, refreshed work and replay clock reversal.
- [ ] Commit only the owned paths, including the report, with `git commit -m "M11.07 Warn about silent main sessions without inventing connections"`. Request independent review and record the accepted commit.

### M11.08 · Verify questions and plans before offering permission answers

**After** M11.04. **Lane** engine.

**Owns** `docs/spikes/S-6-question-plan.md`, `apps/engine/src/bridge/{bridge,wire}.ts`, `apps/engine/test/bridge/**`, `apps/engine/src/commands/service.ts`, `apps/engine/test/commands/**`.

**Interface** `existing PermissionBridge entry and command service`.

- [ ] Write `apps/engine/test/bridge/interactive-tools.test.ts`. Test that plain Allow never answers a question or approves a plan. Use the nearby harness to construct these observations.

```ts
expect([heldFor("AskUserQuestion"), heldFor("ExitPlanMode")]).toEqual([false, false])
```

- [ ] Run `pnpm exec vitest run apps/engine/test/bridge/interactive-tools.test.ts`. Confirm the named behavior or missing new interface fails before changing source.
- [ ] Capture an AskUserQuestion and an ExitPlanMode in disposable Claude Code sessions with temporary project-local config. Record only version, hook and field names, behavior and synthetic shapes. Classify before a hold. For unsupported operations preserve session-only evidence where available and fall through. Refuse generic Allow server-side. Hold real verification open if user settings or credentials would need changes.
- [ ] Rerun the focused command and require a pass. Attach two actual observations separately from fixture tests. Include an ordinary Bash control and an unrelated tool with a similar name.
- [ ] Commit only the owned paths, including the report, with `git commit -m "M11.08 Verify questions and plans before offering permission answers"`. Request independent review and record the accepted commit.

### M11.09 · Protect prompt and title text before either shim can spool it

**After** M11.04. **Lane** cli.

**Owns** `apps/cli/hooks/{claude-code-shim,codex-shim}.sh`, `apps/cli/hooks/context-filter.mjs`, `apps/cli/src/commands/install*.ts`, `apps/cli/test/{shim,install}/**`, `apps/cli/docs/hooks-security.md`, `packages/adapters/src/redact/{context,index}.ts`, `packages/adapters/test/context.test.ts`, `scripts/release/{src,test}/**`.

**Interface** `localLine(value: unknown): string | undefined`.

- [ ] Write `apps/cli/test/shim/context.test.ts`. Test that a secret and second line never reach the wire, temporary file, spool or stderr. Use the nearby harness to construct these observations.

```ts
expect(allCapturedBytes).not.toContain(secret)
expect(allCapturedBytes).not.toContain(secondLine)
```

- [ ] Run `pnpm exec vitest run apps/cli/test/shim/context.test.ts`. Confirm the named behavior or missing new interface fails before changing source.
- [ ] Use bounded in-memory JSON parsing before any temporary or durable write. Pin the context mode in the installer for UserPromptSubmit and SessionStart. Use the existing runtime, trusted installed paths and shared redactor for these hooks only. Keep the shell and curl path for tool calls with no Node startup. An unclassified invocation must protect context too. Recognize both old and new commands on uninstall. Reduce prompt hooks to routing metadata and masked first line. Apply the same bound to session_title. No raw argv or regex JSON parser. Fail to metadata or a skipped marker and let the caller continue. Preserve ordinary tool events and replay IDs. Package the filter and preview its installation.
- [ ] Rerun the focused command and require a pass. Both shims up and down, lost response, escaped and duplicate keys, Unicode, malformed, over-limit and absent filter. Test install and removal in disposable homes only.
- [ ] Commit only the owned paths, including the report, with `git commit -m "M11.09 Protect prompt and title text before either shim can spool it"`. Request independent review and record the accepted commit.

### M11.10 · Retain local masked prompt context and an optional named title

**After** M11.07, M11.09, M11.11. **Lane** adapter.

**Owns** `packages/protocol/src/payloads.ts`, `packages/protocol/test/local-context.test.ts`, `packages/adapters/src/{claude-code/core/map,codex/map}.ts`, `packages/adapters/test/{claude-code/core,codex}/**`, `packages/domain/src/reducer/{entities/types,entities/sessions,entities/index,index}.ts`, `packages/domain/test/reducer/**`, `apps/engine/src/sources/{claude-code,codex}/**`, `apps/engine/src/ingest/normalize.ts`, `apps/engine/test/sources/**`, `apps/cli/src/commands/events.ts`, `apps/cli/test/local-context.test.ts`, `specs/001-headless-foundation/contracts/{events,cli}.md`, `docs/guide/privacy.md`.

**Interface** `Session.title?: string and Session.promptLine?: string`.

- [ ] Write `packages/domain/test/reducer/local-context.test.ts`. Test that a blank first line clears earlier context even with a second line. Use the nearby harness to construct these observations.

```ts
expect(currentSession(next).promptLine).toBeUndefined()
```

- [ ] Run `pnpm exec vitest run packages/domain/test/reducer/local-context.test.ts`. Confirm the named behavior or missing new interface fails before changing source.
- [ ] Allow optional title on session.started and promptLine on session.prompt_submitted. Remask with localLine before persistence, including legacy ingress and direct batches, before stripping controls, hashing or storing. Keep a line break from joining two lines. Never pass local context to the JSON output of either events follow mode. Test that boundary with the existing CLI. A new submission replaces or clears context. Old empty payloads still replay. Bump the reducer version. No new logs or route. Audit diagnostic and export paths.
- [ ] Rerun the focused command and require a pass. Trace both adapters through restart, snapshots, old spools and CLI. Assert no raw prompt or secret persisted. Keep new text out of diagnostics, export and watch. Distinguish title from username.
- [ ] Commit only the owned paths, including the report, with `git commit -m "M11.10 Retain local masked prompt context and an optional named title"`. Request independent review and record the accepted commit.

### M11.11 · Carry all live projects on one bounded connection

**After** M11.04. **Lane** engine.

**Owns** `apps/engine/src/stream/{city,hub,routes}.ts`, `apps/engine/test/stream/**`, `packages/protocol/src/{sse,index}.ts`, `packages/protocol/test/city-stream.test.ts`, `apps/cli/src/commands/events.ts`, `apps/cli/test/city-follow.test.ts`, `specs/001-headless-foundation/contracts/{cli,http-api}.md`.

**Interface** `GET /v1/city/events and taskville events follow --all --json`.

- [ ] Write `apps/engine/test/stream/city.test.ts`. Test that a commit during bootstrap is neither lost nor repeated. Use the nearby harness to construct these observations.

```ts
expect(sequencesByProject).toEqual({ a: [2, 3], b: [7] })
```

- [ ] Run `pnpm exec vitest run apps/engine/test/stream/city.test.ts`. Confirm the named behavior or missing new interface fails before changing source.
- [ ] Deliver CLI observation before the web consumer. Reuse StreamHub, auth, revocation, heartbeat and queue bounds. Send project registry with heads then committed scoped envelopes. Subscribe before capturing heads. Refresh discovery on new projects and resnapshot on overflow. Keep observer subscriptions separate from paired live city presence so CLI readers cannot create holds. No new pairing or command path.
- [ ] Rerun the focused command and require a pass. One stream for many projects, revocation, new projects, disconnect, overflow and snapshot race. Verify CLI alone never holds a permission and paired local city does. Preserve existing single-project streams.
- [ ] Commit only the owned paths, including the report, with `git commit -m "M11.11 Carry all live projects on one bounded connection"`. Request independent review and record the accepted commit.

### M11.12 · Compose project snapshots and recent events by scoped identity

**After** M11.06, M11.07, M11.10, M11.11. **Lane** web-ui.

**Owns** `apps/web/src/data/{city,citySync,cityTypes,recent,domain}.ts`, `apps/web/test/data/{city,citySync,recent}.test.ts`.

**Interface** `startCitySync(options: CitySyncOptions): Sync, CitySnapshot, ScopedAgent, ScopedRequest, recentChanges(events: readonly StoredEnvelope[]): readonly Change[]`.

- [ ] Write `apps/web/test/data/citySync.test.ts`. Test that the 00:29 Git change survives reconnect without an agent. Use the nearby harness to construct these observations.

```ts
expect(latest.kind).toBe("git.commit")
expect(latest.agentId).toBeUndefined()
```

- [ ] Run `pnpm exec vitest run apps/web/test/data/citySync.test.ts`. Confirm the named behavior or missing new interface fails before changing source.
- [ ] Keep independent project state and cursors. Subscribe before reading snapshots. Bound concurrent reads to three. Fetch the last 200 timeline positions ending at each snapshot cursor, then apply contiguous buffered events. Drop duplicates. Bound queues, resnapshot gaps, preserve stale states, and discard superseded generations. Do not derive the recent line from the retained last call.
- [ ] Rerun the focused command and require a pass. Same IDs across projects, 20 projects, stale snapshots, new project, reconnect, clipped history, four edits interrupted by a failure. No local event ring for watch.
- [ ] Commit only the owned paths, including the report, with `git commit -m "M11.12 Compose project snapshots and recent events by scoped identity"`. Request independent review and record the accepted commit.

### M11.13 · Preserve possibly and unknown in labels and the list

**After** M11.12, M11.16. **Lane** web-ui.

**Owns** `apps/web/src/data/{describe,identity,privacy}.ts`, `apps/web/test/data/{describe,identity,privacy}.test.ts`, `apps/web/src/city/{movement/labels,agents/label}.ts`, `apps/web/src/overlays/agent-list/rows.ts`, `apps/web/test/{city/movement,city/agents,overlays/agent-list}/**`.

**Interface** `describeAgent(agent: ScopedAgent, options: DescriptionOptions): Description and describeChange(change: Change, options: DescriptionOptions): string`.

- [ ] Write `apps/web/test/data/describe.test.ts`. Test that testing remains qualified while walking and in the list. Use the nearby harness to construct these observations.

```ts
expect([label, list, inTransit].every(s => s.includes("Possibly running tests"))).toBe(true)
```

- [ ] Run `pnpm exec vitest run apps/web/test/data/describe.test.ts`. Confirm the named behavior or missing new interface fails before changing source.
- [ ] Use the recorded words table for label, inspector, list and screen reader. Stabilize suffixes across filter and membership changes. Preserve guesses on every surface. Keep quoted descriptions separate from real input. No prompt-derived title or guessed ownership. Apply privacy before returning display strings.
- [ ] Rerun the focused command and require a pass. Same name and folder, same second, missing title, long paths, returned vs succeeded, Git, controls, privacy, Unknown and inferred work.
- [ ] Commit only the owned paths, including the report, with `git commit -m "M11.13 Preserve possibly and unknown in labels and the list"`. Request independent review and record the accepted commit.

### M11.14 · Shape A’s six named landmarks and door slots in all themes

**After** M11.04. **Lane** web-city.

**Owns** `apps/web/src/city/{layout,buildings,lighting}/**`, `apps/web/src/themes/**`, `apps/web/test/city/{layout,buildings,lighting}/**`, `apps/web/test/themes/**`.

**Interface** `buildCityLayout and existing palette contracts`.

- [ ] Write `apps/web/test/city/layout/miniature.test.ts`. Test that Workshop slots stay nearer Workshop than Review. Use the nearby harness to construct these observations.

```ts
expect(workshopSlots.every(slot => nearestDoor(slot) === "Workshop")).toBe(true)
```

- [ ] Run `pnpm exec vitest run apps/web/test/city/layout/miniature.test.ts`. Confirm the named behavior or missing new interface fails before changing source.
- [ ] Follow A’s six landmarks, quiet empty roofs, shared streets and contact light. Use fixed work slots close to the right door. Preserve break sites, theme identity and local lighting overrides. Keep draw batching, no remote assets. No person-follow camera.
- [ ] Rerun the focused command and require a pass. Validate all four themes, day and night, empty and occupied city. Compare the empty scene with A. Preserve the navigation graph and fixed bounds.
- [ ] Commit only the owned paths, including the report, with `git commit -m "M11.14 Shape A’s six named landmarks and door slots in all themes"`. Request independent review and record the accepted commit.

### M11.15 · Animate Courier and Pip with clear project and request signals

**After** M11.14. **Lane** web-city.

**Owns** `apps/web/src/city/agents/**`, `apps/web/src/city/attention/**`, `apps/web/test/city/{agents,attention}/**`.

**Interface** `AgentBlock and a reusable robot pose rig`.

- [ ] Write `apps/web/test/city/agents/robots.test.ts`. Test that the raised palm clears the visor at default city yaw. Use the nearby harness to construct these observations.

```ts
expect(projectedGloveLeft - projectedHeadRight).toBeGreaterThan(0)
```

- [ ] Run `pnpm exec vitest run apps/web/test/city/agents/robots.test.ts`. Confirm the named behavior or missing new interface fails before changing source.
- [ ] Use the chosen procedural robot silhouettes. Instance and share fixed parts. Reuse transforms for opposing stride, planted foot, looking at a book and raised palm. A helper stays visibly distinct without progressive shrinking. Keep amber and a static reduced-motion signal. Reserve both body and glove extents for labels. Do not overwrite concurrent label work.
- [ ] Rerun the focused command and require a pass. Verify resting, walking, reading, interruption, breaks and both lights at native sizes. Assess height, 3:1 silhouette and cost against a real crowd. No per-frame allocations.
- [ ] Commit only the owned paths, including the report, with `git commit -m "M11.15 Animate Courier and Pip with clear project and request signals"`. Request independent review and record the accepted commit.

### M11.16 · Reserve slots and explain motion without following the agent

**After** M11.12, M11.15. **Lane** web-city.

**Owns** `apps/web/src/city/{movement,interaction,crew,breaks}/**`, `apps/web/test/city/{movement,interaction,crew,breaks}/**`.

**Interface** `project-scoped navigator and existing cameraRig`.

- [ ] Write `apps/web/test/city/movement/route-reason.test.ts`. Test that a new request stops the trip without panning the camera. Use the nearby harness to construct these observations.

```ts
expect([at24.walking, at24.position, viewAfter]).toEqual([false, safePoint, viewBefore])
```

- [ ] Run `pnpm exec vitest run apps/web/test/city/movement/route-reason.test.ts`. Confirm the named behavior or missing new interface fails before changing source.
- [ ] Route between actual door slots. Make the cause and dotted destination visible during the entire walk. Interrupt on a hold or new work. Keep identity while re-routing. Stop autonomous centering. Seed rest and chatter from the existing inputs. Suppress decorative motion and disable automatic camera moves.
- [ ] Rerun the focused command and require a pass. Check 2, 19, 21, 24 and 29.5 seconds, moved targets, interruption from break, selecting a distant helper, hidden tab, reduced motion and replay.
- [ ] Commit only the owned paths, including the report, with `git commit -m "M11.16 Reserve slots and explain motion without following the agent"`. Request independent review and record the accepted commit.

### M11.17 · Make live requests truthful and review the exact input before action

**After** M11.08, M11.13. **Lane** interaction.

**Owns** `apps/web/src/overlays/action-card/**`, `apps/web/test/overlays/action-card/**`, `apps/web/src/overlays/host/{props,types}.ts`, `apps/web/test/overlays/host/**`.

**Interface** `live request target { projectId, requestId, agentId, sessionId } and capability-aware intent binding`.

- [ ] Write `apps/web/src/overlays/action-card/ScopedDecision.browser.test.tsx`. Test that switching to a same-named request in another project drops the previous fetch result. Use the nearby harness to construct these observations.

```ts
expect(screen.queryByText(oldSecret)).toBeNull()
expect(sentCommands).toHaveLength(0)
```

- [ ] Run `pnpm --filter @taskville/web run test:browser src/overlays/action-card/ScopedDecision.browser.test.tsx`. Confirm the named behavior or missing new interface fails before changing source.
- [ ] Apply the ceiling to input lookup, review, open and decisions. Key each operation to the live target and generation. Treat unknown, unsupported, stale, mismatched or absent evidence as unavailable. No command on ambient click or history. Clear held input and revealed values synchronously on target or privacy change. Enable Allow only after full exact review.
- [ ] Rerun the focused command and require a pass. Test empty, malformed and clipped inputs, missing tool, no session target, expired hold, privacy, paired and watch, history, two windows racing and a duplicate click. Exercise server refusal as well.
- [ ] Commit only the owned paths, including the report, with `git commit -m "M11.17 Make live requests truthful and review the exact input before action"`. Request independent review and record the accepted commit.

### M11.18 · Place readable labels, decisions and the latest change at each size

**After** M11.13, M11.16, M11.17. **Lane** web-ui.

**Owns** `apps/web/src/overlays/{header,agent-list,bubbles,project-picker,miniature}/**`, `apps/web/src/overlays/host/{collision,anchors,projection}.ts`, `apps/web/src/overlays/host/Anchor*.tsx`, `apps/web/src/city/movement/{AgentLabels.tsx,labels.module.css}`, `apps/web/src/styles/tokens.css`, `apps/web/test/overlays/{header,agent-list,bubbles,host}/**`.

**Interface** `Miniature overlay bound to CitySnapshot, Description and the shared AnchorSource`.

- [ ] Write `apps/web/src/overlays/miniature/Layout.browser.test.tsx`. Test that Busy has three reachable requests and no overlapping labels. Use the nearby harness to construct these observations.

```ts
expect([conflicts, coveredRequests, clippedControls]).toEqual([[], [], []])
```

- [ ] Run `pnpm --filter @taskville/web run test:browser src/overlays/miniature/Layout.browser.test.tsx`. Confirm the named behavior or missing new interface fails before changing source.
- [ ] Reserve bodies and decisions first. Place text by measured bounds and join displaced labels to their person. Honor the desktop, monitor, phone and compact layouts. Add a static recent line. Keep the agent list complete and keyboard accessible. Wire the three numbered Busy decisions plus N, L and H. Suppress optional bubbles before losing work.
- [ ] Rerun the focused command and require a pass. Sample every quarter second and transition for 60 seconds. Check both compact decisions, phone order, focus, zoom, fallback with no GPU, long input and controls. Avoid name-only keys.
- [ ] Commit only the owned paths, including the report, with `git commit -m "M11.18 Place readable labels, decisions and the latest change at each size"`. Request independent review and record the accepted commit.

### M11.19 · Connect the paired client, inspector and read-only history to the city

**After** M11.18. **Lane** web-ui.

**Owns** `apps/web/src/{App.tsx,SceneRoot.tsx,SceneRoot.module.css}`, `apps/web/src/wiring/**`, `apps/web/src/overlays/{index.tsx,host/OverlayHost.tsx,agent-panel/**,settings/**,overlays.module.css}`, `apps/web/src/history/**`, `apps/web/src/city/index.tsx`, `apps/web/src/data/{project,store,react,sync}.ts`, `apps/web/src/overlays/OverlayRoot*.tsx`, `apps/web/test/{data,wiring,history,overlays/agent-panel,overlays/settings}/**`.

**Interface** `App, SceneRoot and one scoped live model with project-specific history`.

- [ ] Write `apps/web/src/wiring/LivingMiniature.browser.test.tsx`. Test that a live alert from another project exits history and resolves the live target before any action. Use the nearby harness to construct these observations.

```ts
expect([mode, target.projectId, submitted]).toEqual(["live", "lantern", 0])
```

- [ ] Run `pnpm --filter @taskville/web run test:browser src/wiring/LivingMiniature.browser.test.tsx`. Confirm the named behavior or missing new interface fails before changing source.
- [ ] Use the shared capability policy at every consumer and never instantiate local adapters on a watch surface. Bind scoped identities across selection, list, evidence and priority. Keep the existing one-project feed lazy, clean up old streams, protect stale state and replay. Preserve settings, privacy, sound and history controls. No new delivery surface.
- [ ] Rerun the focused command and require a pass. Verify all six agents and two requests in live, archived history, privacy, unpair, partial offline, hidden/resume, late data, no code or action path for watch and no unsupported session launch.
- [ ] Commit only the owned paths, including the report, with `git commit -m "M11.19 Connect the paired client, inspector and read-only history to the city"`. Request independent review and record the accepted commit.

### M11.20 · Prove the running client against the selected study

**After** M11.19. **Lane** review.

**Owns** `tests/e2e/web/miniature.spec.ts`, `tests/e2e/web/miniature/**`, `apps/web/e2e/miniature/**`.

**Interface** `paired disposable capture harness and the fixed moments API`.

- [ ] Write `tests/e2e/web/miniature.spec.ts`. Test that requests and labels update within a second during motion. Use the nearby harness to construct these observations.

```ts
expect(maxBrowserReceiptToVisibleMs).toBeLessThanOrEqual(1000)
```

- [ ] Run `VITE_TV_TEST_HOOKS=1 pnpm --filter @taskville/web exec vite build && pnpm --filter @taskville/web exec playwright test -c ../../tests/e2e/web/playwright.config.ts miniature.spec.ts`. Confirm the named behavior or missing new interface fails before changing source.
- [ ] Start the exact client against a throwaway engine with synthetic names. Open a paired stream before sending the real synthetic held request. Assert the 00:30 answers at browser receipt and throughout the walk. Capture the client and study at matching times without real secrets. Run fresh viewers and an independent Opus screenshot-first review. Compare with private runtime observations and collect separate performance evidence on authorized platforms.
- [ ] Rerun the focused command and require a pass. Verify all acceptance rows, four themes and states, keyboard and contrast. Report platform-specific evidence gaps. No user-level installation, real prompt disclosure, benchmark on Mac or automatic permission answer.
- [ ] Commit only the owned paths, including the report, with `git commit -m "M11.20 Prove the running client against the selected study"`. Request independent review and record the accepted commit.
