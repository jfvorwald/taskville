# The watch rehearsal (M12.07, #689)

The watch-only live view on one computer, with the real programs and invented data. Everything
listens on 127.0.0.1, lives in folders under `/var/tmp` that are removed afterwards, and reads and
writes nothing of this account: the programs get a throwaway `HOME`.

```sh
pnpm rehearse:watch --check            # the proofs, about a minute
pnpm rehearse:watch --measure          # one real minute each of Quiet, Everyday and Busy, latency, sizes
pnpm rehearse:watch --memory           # the relay's memory over ten minutes of Busy
pnpm rehearse:watch [--page <folder>]  # all of it at once, with a link to the page; Ctrl-C ends it
```

`--page` names the built watch page's folder (with an `index.html`). Without it, a stand-in page
lists what the relay sends.

| File | What it proves |
| --- | --- |
| `wire.test.ts` | no canary, token or path in any byte sent, the view, the relay's files and log, or the publisher's output; the key only in its header; only the two routes |
| `control.test.ts` | the same searches find a changed copy that leaks |
| `permission.test.ts` | a permission request goes to the terminal at once while sharing, and is held for a paired window |
| `silence.test.ts` | the silent rig is offline after 45 s; a cancelled one is gone at once; who may not look gets nothing |
| `restart.test.ts` | relay restart: all rigs back within a heartbeat; engine restart: nothing sent meanwhile |
| `off.test.ts` | `watch off` with a hanging relay: under 7 s, nothing sent after |
| `front.test.ts`, `demo.test.ts` | the small front and what the command starts |

Types: `pnpm exec tsc --noEmit -p tests/e2e/watch/tsconfig.json` (the root `tsc` does not take
`tests/e2e` in).
