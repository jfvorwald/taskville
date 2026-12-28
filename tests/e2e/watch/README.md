# The watch rehearsal (M12.07, #689)

The watch-only live view on one computer, with the real programs and invented data. Everything
listens on 127.0.0.1, lives in folders under `/var/tmp` that are removed afterwards, and reads and
writes nothing of this account: the programs get a throwaway `HOME`.

## To look at it

1. Build the watch page: `pnpm --filter @taskville/web run build:watch`, which comes with #688.
2. `pnpm rehearse:watch --page apps/web/dist-watch`
3. Open the one link it prints. Ctrl-C ends everything.

Without `--page`, a stand-in page lists what the relay sends. The sessions of the first round
started minutes apart; from the second on they start together, and the page tells them apart by a
mark such as `#6e6`.

## To check it

```sh
pnpm rehearse:watch --check            # the proofs, about a minute
pnpm rehearse:watch --browser --page <folder> [--pictures <folder>]
                                       # the built page in Chromium, about two minutes
pnpm rehearse:watch --measure          # one real minute each of Quiet, Everyday and Busy, latency, sizes
pnpm rehearse:watch --memory           # the relay's memory over ten minutes of Busy (Linux only)
```

`--browser` uses the Playwright of `apps/web` and its Chromium (`PLAYWRIGHT_BROWSERS_PATH` where
that is kept elsewhere), with a throwaway home of its own. No proxy is used, whatever the
environment says.

| File | What it proves |
| --- | --- |
| `wire.test.ts` | no canary, token or path in any byte sent, the view, the relay's files and log, or the publisher's output; the key only in its header; only the two routes |
| `control.test.ts` | the same searches find a changed copy that leaks |
| `permission.test.ts` | a permission request goes to the terminal at once while sharing, and is held for a paired window |
| `silence.test.ts` | the silent rig is offline after 45 s; a cancelled one is gone at once; who may not look gets nothing |
| `restart.test.ts` | relay restart: all rigs back within a heartbeat; engine restart: nothing sent meanwhile |
| `off.test.ts` | `watch off` with a hanging relay: under 7 s, nothing sent after |
| `front.test.ts`, `demo.test.ts` | the small front and what the command starts |
| `runner.test.ts` | no proxy is asked; Ctrl-C, also mid-measurement, leaves no process and no folder |
| `units.test.ts` | the harness's own parts: the canary mark, a refused permission hook, memory sampling, byte counting |
| `runner.browser.ts` | Ctrl-C on `--browser` with a browser that hangs leaves none of it |
| `page.browser.ts` | the built page through the front: its policy, its requests, a silent rig, a relay restart, a sign-in that ends |

Types: `pnpm exec tsc --noEmit -p tests/e2e/watch/tsconfig.json` (the root `tsc` does not take
`tests/e2e` in).
