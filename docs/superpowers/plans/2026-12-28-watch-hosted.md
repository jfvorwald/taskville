# Watch-only live view, hosted half (M12)

Brief: [stage 4](../../handoffs/M11-START.md). The local half is [this plan](2026-12-27-watch-live-view.md); its safe list, rules and wire stay as they are. The owner answered [G10](https://github.com/jfvorwald/taskville/issues/567) on 28 December 2026: the hold of #432 is lifted for this one thing, only the owner may look, at most 6 US dollars a month, the safe list, the wording in ARCHITECTURE.md 4 and 13.

Two steps. First a test version with invented rigs that only the owner can open, and the proof that somebody who is not signed in is refused. Then, after a second yes for that exact release, the live one with the owner's own rigs.

## What is built

```text
rig: taskville watch on --https, pass and key--> /v1/state --+
                                                             +--> one Durable Object: the relay of the local half
owner's browser --sign-in at the edge--> page, /v1/view------+
```

| Part | Where | What it is |
| --- | --- | --- |
| The relay as a Worker | `apps/relay/src/worker/` | the same `createRelay`, held by one Durable Object, so there is one memory. A thin Worker in front checks what needs no state |
| The page | `apps/web/dist-watch` | the files built today, served by the Worker behind the same sign-in and list as the view |
| The frozen release | `scripts/` in this repository | one folder: the Worker in one file, the page, a manifest with the hash of each. Its ID is the hash of the manifest |
| Names, addresses, secrets, deploying | the private repository of JAQ Studios | by that repository's rules. Nothing of it is written here |

## Rules added to those of the local half

- **Nothing is open to strangers.** The edge in front lets a rig through to `/v1/state` only with a pass made for machines, and a browser to everything else only after the sign-in. The Worker does not trust that the edge did its part: it checks the rig key itself, and the sign-in again (signature, audience, address on the list).
- **One line for a rig.** What the owner pastes once at `watch on` is the rig key, or the key and the pass in one line. Both are kept in the same private file and go over TLS only. The pass opens nothing but the way to `/v1/state`; the key decides whose state it is.
- **The page's files are behind the sign-in too.** Signed out, every path answers with a refusal, and says nothing about what is there.
- **No route for the owner either.** Rigs are added and cancelled by the owner's own deploy login, which replaces one secret of the Worker: rig, name and digest of each. That restarts the relay, so a cancel counts at once. No request can change the list.
- **What is stored:** when each rig was last heard. The state is in memory only, as approved. After a restart rigs are offline until they are heard, at most 15 seconds.
- **The key is sent over TLS only.** The publisher takes `https://<name>` with an ordinary certificate check, or a loopback address as before. No other `http`, no address with a user, path or query, no redirect, no proxy from the environment, no way to switch the certificate check off, also not by `NODE_TLS_REJECT_UNAUTHORIZED`.
- **The daily limits are shared.** A plan without charges has daily limits that every site of the account shares. To a hosted relay the publisher sends a change at most every 4 seconds (4 a second stays for loopback), so a rig that never pauses sends at most 21,600 requests a day, and four of them stay under 100,000. More rigs than that would need a plan with charges or a slower pace. A stranger does not reach the Worker at all. The Worker refuses a key that no rig has before it wakes the relay, and holds each rig, and each other address, to a rate. None of this stops a broken rig or a stolen key from using up the day: a refused request counts too, until its pass and its key are cancelled. A relay with a rig on all day also stays awake, about 10,800 of the plan's 13,000 GB-s a day, so no test relay is left with rigs on beside the live one.
- **Test and live are apart:** their own Worker, relay, secrets, sign-in and address. The test one only ever gets invented rigs. It says "Test" and its release ID on the page; the live one shows neither.
- **A release goes live as it was tested:** the same files, compared by hash. Nothing is built again.

## Coming back by itself

"I turn it on once per rig. After that it comes back by itself when the rig restarts."

`taskville watch on --keep` shows the bytes and asks as `watch on` does, and also shows the one file it will write for the system: a systemd user unit, a launchd agent or a task of the Windows scheduler. After a yes it writes and starts it. The publisher then runs without a terminal, waits for an engine and never starts one. `watch off` ends it, takes the file away and says so, whether or not the relay or the engine answers. `watch status` says whether it comes back. A home that another account may write to is refused, as today.

It never keeps the engine running and never counts as somebody who can answer.

## Tickets

| ID | Title | After | Owns | Done when |
| --- | --- | --- | --- | --- |
| M12.08 | The publisher reaches a relay over TLS | - | `apps/cli/src/watch/`, `apps/cli/src/commands/watch.ts`, `contracts/cli.md` | A real TLS server with a wrong name, an expired and an unknown certificate gets neither key nor pass. Every other form of address is refused as written. The pace is seen on the wire |
| M12.09 | The relay as a Worker | - | `apps/relay/src/worker/`, `scripts/release/` for the watch release, `apps/relay/test/worker/` | It runs in the real Workers runtime on this computer: rigs, view, page, signed out, wrong audience, not on the list, cancelled key, restart. All routes are a list in a test. The frozen folder is the same bytes when built twice |
| M12.10 | Sharing comes back after a restart | 08 | `apps/cli/src/watch/keep/`, `apps/cli/src/commands/watch.ts`, `contracts/cli.md` | With a throwaway home: written after a yes only, exactly what was shown; off takes all of it away. Really run under systemd here, and under the Windows scheduler and launchd only where a machine allows it |
| M12.11 | The test version, and the proof that strangers are refused | 08, 09 | the private repository; here only `docs/tasks/M12.11.md` | The owner has the link. Root, page files, view, unknown paths and every fallback address refuse somebody signed out. Three invented rigs on the page |
| M12.12 | The retrospective of M12 | 11 | `docs/retros/M12.md` | Written before the owner is asked for the second yes |

A `security-review` reads M12.08 to M12.10 before they merge, and the running test version before the owner gets the link.

## Complexity tracking

| New | Why | Simpler, and why not |
| --- | --- | --- |
| A Durable Object | one memory for all rigs and viewers | the Worker alone: each copy has its own memory, so a viewer would miss rigs. A stored state: the owner approved memory only |
| `--keep` and three system files | the brief: turned on once, back after a restart | starting it with the engine: the engine would then decide about sharing |

## For the owner

The sign-in rule for the test address has to be made by the owner, or by a key only the owner can give. The second yes, for the exact release. Whether the account's plan has charges; without them nothing is billed and the daily limits hold.
