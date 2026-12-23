# Synthetic moments

Quiet, Everyday and Busy each open on a populated city and play for 60 seconds. Their opening frames contain 1, 6 and 12 agents including helpers. All names, paths, commands, hook payloads and Git records are invented. The permission payload is synthetic too. No prompt text is included.

## Everyday score at 00:30

The fixture starts at 12:00:00 UTC on 2026-01-15. Use the state at exactly 30,000 ms together with the source events through that time. All six agents below are on Paper Tern.

| Project and agent | Glance answer |
| --- | --- |
| Kite Fen, Brindlefin, started 11:52:00 | Needs permission for Bash to run `pnpm test -- canopy`, held since 00:24 (6 s). Allow once, Deny or Open session. The work changed from reading the canopy index at Archives to possibly running tests, heading toward Test Lab before the request stopped the agent. |
| Lantern Shoal, Brindlefin, started 11:54:00 | Needs permission since 00:26 (4 s). The tool and input are unknown. Open session is the only action. |
| Kite Fen, Brindlefin, started 11:53:00 | At Workshop, editing `canopy-layer.ts` with Edit. |
| Kite Fen, Brindlefin, started 11:55:00 | At Workshop, writing `windward-palette.ts` with Write. Both Workshop sessions share the same username and the exact folder `/synthetic/kite-fen`. |
| Kite Fen, index-scout | A helper of the 11:52 Brindlefin. Reading `ridge-notes.md` at Archives. |
| Lantern Shoal, Brindlefin, started 11:51:00 (Codex) | Possibly running tests (`pnpm test -- tidepool`). This classification is a guess from the command. No result has been reported. |

At 00:29, Git recorded the Kite Fen commit **Add windward color samples**. It has no recorded agent. The long paths on the two Workshop calls are retained in their tool records. The Lantern Shoal permission session starts with unknown activity, and the minute also contains a failed turn, a helper's return and silent stretches.

## Three walk frames

| Time | What the viewer should be able to tell |
| --- | --- |
| 00:02 | The 11:52 Brindlefin left Dispatch at 00:01 for Archives to read `canopy-index.md`. |
| 00:19 | Brindlefin is working at Archives, still on the read. |
| 00:29.500 | The read ended at 00:20. At 00:21 Bash began, with a possible test run drawing Brindlefin toward Test Lab. The 00:24 permission request stops the second walk at a safe point. The request is for the exact command `pnpm test -- canopy`. |

These times define the activity beats. Walking positions belong to the city presentation.

## Replay API

Import from `fixtures/moments/index.ts` via a repo-relative path. `loadMoment("quiet" | "everyday" | "busy")` returns fresh data with:

- `startsAt`, `durationMs`, and `projects` with stable IDs, labels and synthetic project roots.
- `sources`, ordered raw Claude and Codex hooks, the raw bridge PermissionRequest, and the Git watcher input. `atMs` is relative to the opening frame. Send the negative offsets first to populate the scene.
- `events`, ordered protocol inputs and their parsed, normalized stored envelopes with per-project sequence numbers. These are the same envelopes folded by `stateAt(atMs)`, which returns the domain's project states with all events through the time included.

`EVERYDAY_SCORE_MS` and `EVERYDAY_WALK_FRAMES_MS` provide the fixed times. Standalone mockups can serialize selected `stateAt` results and `events` as JSON. Git is available in `events`; the domain state does not retain Git commits.

For a live capture, use a fresh throwaway engine per moment. Post the mapped Claude and Codex inputs and the Git watcher input through normal event ingest so session labels keep the synthetic username. Rebase their `occurredAt` to the capture start plus `atMs`, and map project IDs and synthetic roots to the registered throwaway projects. Source routes are also available for raw hook replay in a synthetic environment. Those routes take the session display name from the engine's OS username.

Open a paired stream on Kite Fen before the bridge beat. Post the entry with `kind: "bridge"` and its `payload` to `/v1/bridge/claude-code/permission`, with its `cwd` set to the registered throwaway project root. Keep that POST concurrent with playback since its response is held. The capture engine creates its own request ID and holds the exact input in memory.

`watchEverydayAt(atMs)` supplies the field-limited watch example. It derives Paper Tern from Everyday and adds an online Spool Heron and an offline Copper Snipe. Spool Heron's extra session comes from its own synthetic hooks. All names in this example are chosen aliases. The one-word activity field uses `unknown` when the local classification is a guess. This keeps the two possible test runs from looking certain. Only the local view gets their commands and the evidence for saying "possibly".
