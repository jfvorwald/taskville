# Following the same minute

Open [index.html](index.html) from a local copy of this directory. The comparison uses the original PNGs. The shortcuts 0, A, B and C change the view. F hides the controls. Esc brings them back. Scores and limits sit below the frame.

Each of [A](A.html), [B](B.html) and [C](C.html) can also travel alone. Open one from disk in a WebGL 2 browser. No server, build, account or real permission is required. The pages do not connect to a Taskville engine.

- The fixture starts full and runs for one minute. The [scored second](../../../fixtures/moments/README.md) is 00:30.
- Add `?t=30&paused=1` to inspect that frame. Use `&night=1` for night, `&selected=1` to open a request, `&studios=1` to see the three synthetic rigs, or `&moment=busy` for the crowd.
- The standalone pages contain synthetic local data for offline playback. The watch presentation limits what it shows. A future publisher would have to apply that boundary before transmission.
- The current app only has a local view. [The rehearsal](checks/today/README.md) uses a paired isolated browser while its synthetic permission is held.

The chosen robots are **Courier for main sessions and Pip for helpers**. [See both in town](robots/index.html?view=town&family=mixed) or [try the poses](robots/index.html). The [robot study notes](robots/NOTES.md) cover the two rounds of changes. The four scored views above stay as recorded.

## Reproduction

Use Node 26 and the frozen workspace dependencies from the repository root. The studies live entirely outside the product.

```sh
node docs/ui/m11/workbench/build.mjs
node docs/ui/m11/checks/interactions.mjs A C
node docs/ui/m11/checks/motion.mjs A C
node docs/ui/m11/checks/capture.mjs A C
node docs/ui/m11/checks/outline.mjs A C
node docs/ui/m11/checks/capture.mjs B plate
node docs/ui/m11/checks/check-captures.mjs docs/ui/m11/captures today A B C
node docs/ui/m11/checks/catalog.mjs
```

The build step makes A and C from the reducer snapshots and the procedural scene. B was authored separately. See [B’s source, checks and controls](checks/B/REVIEW.md). The normal browser check excludes both optional timing probes. They are disabled on macOS. The capture steps require Chromium and overwrite the selected study's evidence. The baseline has a separate engine replay. The [native image inventory](artifacts/evidence.json) records the frozen dimensions and SHA-256 digests. These checks do not measure frame rate.

The [protocol](artifacts/protocol.md), [design passes](artifacts/game-progress.md) and [findings](artifacts/final-evidence.md) explain how to interpret the comparison.
