# Watch-only live view, local half (M12)

Brief: [stage 4](../../handoffs/M11-START.md). Look: the approved JAQ Studios picture of study A. Gate: [G10](https://github.com/jfvorwald/taskville/issues/567). This plan covers what may be built before the gate: everything on one machine, on `127.0.0.1`, with synthetic data. Nothing is hosted, nothing leaves the machine, no setting outside the repository is written.

## What is built

```text
engine (rig 1) --observer stream--> publisher --safe fields only--> relay --SSE--> watch page
                                                     ^
two simulated rigs (fixture) -------------------------+
```

1. **Contract** (`packages/protocol/src/watch.ts`). The safe list as strict Zod schemas. An unknown field is an error, at the relay and in the page.
2. **Projection** (`packages/domain/src/watch/`). A pure function from a project's state, chosen names and a rig secret to the safe fields. It reads named fields and copies nothing whole.
3. **Publisher** (`apps/cli`, `taskville watch ...`). Reads the engine as an observer, projects, sends. Takes no instruction from the relay.
4. **Relay** (`apps/relay`, new). One Hono app with a `fetch` handler, so that the same code runs on Node here and in a Worker later. The sign-in check is the one in `deploy/staging/src/access.ts`, with a local signer in tests and the rehearsal. No route answers, reads code or opens anything.
5. **Watch page** (`apps/web`, `surface="watch"`). The same client, fed from the relay instead of the engine.

## The safe list

| Field | From | Rule |
| --- | --- | --- |
| rig name | given to the rig's key at the relay when the owner adds the rig | a rig cannot rename itself or take another's name |
| project name | chosen on the rig with `taskville watch name` | up to 24 characters, no control or direction characters, no more than four marks piled on one. Not chosen: "Project 1". Never a folder or the engine's name for it |
| name of main sessions | one alias per rig, chosen | default "Session". Never the account's name |
| start of a session | to the minute, only where the start was recorded | tells namesakes apart, as in the approved picture. First sight is never sent as a start |
| kind, and whose helper | session, helper, or unknown until the record says; parent by ID | helpers are called "Helper" |
| activity | one word: the recorded kind of work, or else the word from `selectors/presence.ts` | "needs_you", "waiting", "idle" and "failed" come first. While somebody works: "implementing", "testing", "reviewing", "researching", "documenting", "dispatching" or "handing_off" where recorded, "working" where the kind is unknown or guessed. "unknown" where the engine only guesses that anything happens |
| needs you, since | an open request of that agent, to the second | the time alone, left out where the recorded one is no real date. No kind, tool or text. A guessed request is marked "possibly" |
| IDs | keyed hash with an ID secret that never leaves the rig and is not its key | 16 characters, not to be matched between rigs or tried out by the relay |
| more | true where a bound cut the list | 64 projects, 200 agents, 64 KiB per state |

IDs, start times and `more` are not in the brief's list. They are shown to the owner at G10 like the rest. Everything else is dropped: commands, code, prompts, titles, task names, messages, paths, branches, commits, costs, models, tool names, quips, host and user names. Closed agents are not sent, unless a request of theirs is still open.

What even this list tells somebody who watches for a week: working hours, how long the owner takes to answer, how many sessions run, what kind of work each does and for how long, and start times that can be laid beside public commits. They also learn how many projects there are, idle ones included, and can follow each one by its stable ID. That goes to G10 in these words.

## Rules

- **Never holds a prompt.** The engine counts only a paired window that is not an observer. The publisher uses the command-line token and asks as an observer. The milestone's first test runs the real publisher with no window open: a permission request goes to the terminal at once. `viewer-presence.test.ts` already covers the route; this covers a publisher that somebody later changes to a paired session.
- **Loopback until G10.** The publisher refuses any other relay address, follows no redirect and uses no proxy from the environment. The relay binds `127.0.0.1` and checks `Host` and `Origin` as the engine does. Lifting this is a change of its own, after the owner's answer and with the approved wording. On a computer with several accounts, another account that takes the relay's port while the relay is down gets the rig's key and the safe list. Over a real connection TLS has to prevent that; no key is sent without it.
- **On is visible, off is one command.** `watch on` prints the exact state it would send, encoded by the code that sends it, and asks. `watch status` says since when, where to and what was sent last. `watch off` stops, whether or not the relay answers. The publisher keeps a small state file in the Taskville home; the engine only reads it and says so on a read route it has, and the local page shows "Shared". No new right for any token.
- **Each rig has its own key,** made at the relay (`relay add <name>`, `relay cancel <name>`, `relay list`). 32 random bytes, kept on the rig with mode 0600, at the relay as a digest. It can write one rig's state and read nothing. Cancelling works without the rig and ends its access at once.
- **What the relay keeps:** rig, name, digest, last heard. The latest state is in memory only. No history, no names in logs. After a restart every rig is there, offline until it is heard.
- **Silence is offline.** The publisher sends when the projected bytes changed, at most four times a second, and every 15 s. So the time of a send tells nothing the state does not. After 45 s the relay marks the rig offline by its own clock, its agents leave the counts, and the page says when it was last heard. One rig offline does not make the others partial.
- **A hostile rig or relay:** bounds and rate are enforced at the relay, IDs are scoped by rig, text is checked again in the page, errors are codes without content.

## On the wire (M12.03 and M12.04 agree on this)

| Request | Who | Meaning |
| --- | --- | --- |
| `PUT /v1/state` | publisher | The rig's whole state: the bytes of `encodeWatchState`, `Content-Type: application/json`. Sent when it changed and every 15 seconds |
| `DELETE /v1/state` | publisher | Goodbye. The rig is offline at once, not after 45 seconds |
| `GET /v1/view` | page | Server-sent events. `event: view`, the data is one `watchViewSchema` as JSON, always whole. A comment line every 15 seconds keeps it open |

The publisher sends `Authorization: Bearer <rig key>`. A rig key is `tvw_` and 43 characters of base64url, made of 32 random bytes. The relay keeps only its SHA-256.

| Answer | When |
| --- | --- |
| 204 | taken |
| 400 `bad_state` | not JSON, or not the contract |
| 401 `bad_key` | no key, a wrong one or a cancelled one: always the same answer |
| 413 `too_large` | over `WATCH_MAX_BYTES`, refused before it is parsed |
| 429 `too_fast` | with `Retry-After` in seconds: more than the rig may send, or a third request while two of its own are in flight |

A rig has at most two requests in flight at once (one state and one goodbye), and a request has about 10 s to arrive whole. A view stream ends after 10 minutes at the latest, and the page opens it again through the sign-in, so that somebody who was removed does not go on looking.

The body of an error is `{"error":"<code>"}` and nothing else. The publisher looks only at the status and at `Retry-After`; it never reads or follows anything else the relay says. The relay listens on `127.0.0.1:4790` unless told another port.

## Tickets

| ID | Title | After | Owns | Done when |
| --- | --- | --- | --- | --- |
| M12.01 | [The safe list as a contract and a projection](https://github.com/jfvorwald/taskville/issues/690) | - | `packages/protocol/src/watch.ts`, `packages/domain/src/watch/` | Canary text in every string of the state, also in fields added later, appears nowhere in the output. The three-rig fixture with its aliases passed in matches the study |
| M12.02 | [Let the city take its projects from another source](https://github.com/jfvorwald/taskville/issues/684) | M11.44, M11.45 | `apps/web/src/wiring/liveCity.ts`, a source interface in `apps/web/src/data/` | The engine source behaves as before, all page tests unchanged. A second source in tests feeds the same city without a pairing, a timeline or a project list |
| M12.03 | [A publisher that reads, projects and sends](https://github.com/jfvorwald/taskville/issues/685) | 01 | `apps/cli/src/watch/`, the engine client shared with `events.ts` | The test above. A minute of the fixture on the wire holds only safe fields. Restart of either side. No proxy, no redirect |
| M12.04 | [A relay that only shows](https://github.com/jfvorwald/taskville/issues/686) | 01 | `apps/relay/` | A list of all routes is a test. Cancelled and wrong key, signed out, oversized, unknown field, flood, silent rig, slow viewer, restart |
| M12.05 | [On, off, status, names, and "Shared" on the local page](https://github.com/jfvorwald/taskville/issues/687) | 03 | `apps/cli/src/commands/watch.ts`, `main.ts`, one engine read route, the header | Each command in `contracts/cli.md`. The mark goes on and off with the publisher, also after a crash |
| M12.06 | [The watch page](https://github.com/jfvorwald/taskville/issues/688) | 02, 04 | `apps/web/src/watch/`, page entry, rigs in the header | The approved picture side by side at the same moment, four themes, day and night, phone, 480 x 360. Rigs online and offline. No request for input, answer or launcher, and none reachable |
| M12.07 | [Rehearsal on one machine and the paper for G10](https://github.com/jfvorwald/taskville/issues/689) | 05, 06 | `docs/tasks/`, draft wording | Three rigs, one silent. Bytes on the wire searched for canaries. A `security-review` pass. Both lists of fields side by side with what each reveals. Costs, access and exact wording |

**After G10:** starting again after a restart (systemd, launchd, a Windows task), the pull request in the JAQ Studios repository, staging. The first needs the real address and machines this one cannot stand in for. The other two are hosted work.

## Complexity tracking

| New | Why | Simpler, and why not |
| --- | --- | --- |
| `apps/relay` | the engine must not be reachable from outside, and it can hold prompts | a tunnel or an embedded page: ruled out by the brief |
| a source interface in the page | one client for both, as the brief asks | a second page: a second copy of the interface |
| a second secret on the rig | stable IDs keep a robot in its place, and the engine's IDs contain names | sending the engine's IDs, or hashing them with the key the relay knows |

## For the owner at G10

Whether #432 is lifted, who can open the page, the monthly cost, the safe list or the fuller one, and the exact wording for ARCHITECTURE.md sections 4 ("One process, one port") and 13, the constitution ("Local mode binds loopback only") and `docs/guide/privacy.md` ("Nothing leaves your machine"). No default is applied to these.
