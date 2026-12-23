# G9 evidence at 00:30

Open [the comparison](../index.html). The [answer key](../../../../fixtures/moments/README.md) was merged before the studies began. The [questions and grading rules](protocol.md) were fixed before the first look. The existing viewer and all three studies use the same synthetic sessions, permission request, Git commit and event times.

## What a glance revealed

| View | Both requests and available actions | Work plus the new commit | Located at least four places | Reason for the walk | Attention first on blur |
|---|---:|---:|---:|---:|---:|
| [Today's app](../checks/today/VIEWERS.md) | 0/5 | 0/5 | 0/5 | 0/5 | 0/2 |
| [A](../checks/A/VIEWERS.md) | 5/5 | 5/5 | 5/5 | 5/5 | 2/2 |
| [B](../checks/B/VIEWERS.md) | 5/5 | 5/5 | 5/5 | 5/5 | 2/2 |
| [C](../checks/C/VIEWERS.md) | 5/5 | 5/5 | 5/5 | 5/5 | 2/2 |

The first reading was a single 1440 × 900 day frame. The same five viewers then saw the empty city and three frames from the walk. Two other viewers saw only a 14 px blur. Each view used separate Claude Opus 5.6 and GPT-6.2 Sol readers. The numbers are repeatability checks among models. They provide no estimate of how many people would understand the app.

The five readers for each of A and C could distinguish the two same-folder sessions, knew what was uncertain and spotted the commit. That success hides two problems. In A the writer looked close to Review. In C the destination was clear mainly because of the label. A stronger check would ask viewers to point to both Workshop agents with the activity text hidden and tell which walkers have stopped.

## Which way to go

My recommendation is B’s pinned requests and log in A’s quieter town. Keep project colors on the bodies and mark a request with an amber ring and raised hand. The log should keep the latest meaningful change for each project in sight without repeating every active label. Use the short route from A and the destination plus recorded reason from B. Reserve C’s event marks for History. Separate two Workshop doors so the writer reads as belonging there. Stop the interrupted walk short of the lab.

A fresh Opus 5.6 reviewer compared the stills after the designs were frozen. It also prefers B’s structure, A’s restraint and C’s marks in History. It found A closest to the accepted illustration, B clearest about what happened and C easiest to scan in a crowd. It would shrink and recenter the town in quiet moments and use B’s single-request pager with the project name in the tiny window. I would keep the camera parked and both decisions simultaneously visible as in A. The owner’s rule on camera motion takes priority.

The reviewer saw B’s large roof props draw attention in quiet moments. Two blind readers initially wondered whether the plane belonged to the new commit. The design should make it a smaller, fixed sign. B’s use of a location in the log also made the second walk easier to interpret. The next version should distinguish a call that has already started from a walk that is still illustrating it.

## What was measured

| Measure | Today's app | A | B | C |
|---|---|---|---|---|
| Upright main / helper | 23 / 14 px | About 70 / 54 px | 67 / 44 px | About 70 / 54 px |
| Sampled silhouette contrast, day / night | 1.25 / 1.12 | 3.28 / 4.23 | Some edges below 3 | 3.79 / 6.43 |
| Desktop text | 11 to 13 px in the world | Minimum 14 px | Minimum 14 px | Minimum 14 px |
| Main labels at 2560 × 1440 | 12 px | About 24 px | About 26 px | About 24 px |
| Busy at 1440 × 900 | 32 of 240 samples had a quip over a label | 0 of 241 sampled label conflicts | 0 of 241 sampled label conflicts | 0 of 241 sampled label conflicts |
| 480 × 360 | Controls overlap | Both requests and actions fit | One request at a time | Both requests and actions fit |
| Request access | Other project requires navigation | One click or numbered key | Click a pin or N for next | One click or numbered key |

- **Figure size.** The height target is the standing body, excluding its exclamation point and floor ring. A and C use a roughly 70 px figure and 77% helper scale. Perspective is orthographic. Poses and antialiasing affect the precise top and bottom pixels.
- **Outline.** [The screenshot probe](../checks/outline.mjs) samples three rows through both sides of each helmet in the day and night frames. The results are the lowest of 36 values per frame, comparing the light shell to the nearby street. [A samples](../checks/A/outline.json) and [C samples](../checks/C/outline.json) preserve pixel coordinates and colors. These are samples, without an all-pixel guarantee. The baseline has a direct failing counterexample at the figure's side.
- **B’s edges.** [Opus's full measurement](../checks/B/REVIEW.md) uses a different method. It compares a figure against the same town without that figure, then measures the strongest light-to-dark step near the boundary from helmet to hip. The lowest individual median was 4.7 by day and 3.6 by night. On the weakest figure, only 64% of samples cleared 3 to 1. This misses a strict minimum. Do not compare a median against an A or C minimum as if they were measured the same way.
- **Text.** A and C use dark ink over amber for the requests. Relative luminance gives 8.16 to 1 at the darker end of the fill. Supporting text on the hover surface gives 8.38 to 1. Lavender on dark blue gives 5.79 to 1. These are selected pairs. For transparent labels and moving backgrounds full coverage remains unverified. Main text on the larger monitor scales by 1.6. The compact window uses 14 px type and prioritizes the requests. The L key or list button opens all agents.
- **Crowd.** The [capture harness](../checks/capture.mjs) samples the same label layout at quarter-second offsets from 0 through 60, checking tag intersections, screen bounds and coverage of requesting bodies. This is a deterministic layout test. It does not certify every rendered pixel, connecting line or arbitrary dataset. The [A report](../checks/A/capture.json), [B report](../checks/B/capture.json) and [C report](../checks/C/capture.json) also include the dimensions and positions from the final named captures. The open inspector covers two ordinary labels in A and three in C. Both requests remain visible. The panel is dismissible with Esc.
- **Motion and input.** [Live checks](../checks/motion.mjs) observed the 11:52 walk, the stop as the bridge request arrived, reduced motion and C's return to an earlier event. [Interaction checks](../checks/interactions.mjs) covered list, hotkeys, history, exact command plus description, preview actions, long paths, the other project's unknown request, failure, privacy and restricted watch surfaces. They ran offline. The C time marks are compact pointer shortcuts. The full range control also works from the keyboard. Touch sizing on the time marks and miniature people remains a limitation.
- **Delivery.** The [unmodified viewer](../checks/today/RESULTS.md) updated the label within 19 ms of dispatch for the read and 15 ms for Bash. The held request appeared after 27 ± 3 ms while the person was still moving. These are single observations from the engine POST to the browser DOM. They do not measure physical display latency.
- **Historical only.** The [previous M1 run](../../../STATUS.md) associated with [#560](https://github.com/jfvorwald/taskville/issues/560) reported 59.9 fps moving, 20.1 at rest and 256 million idle instructions per second. The unchanged client was not benchmarked again. B’s original Mac browser script also timed 40 seeks and sampled frame gaps, contrary to the owner’s instruction. Those timings are excluded here. Both probes are now gated off on macOS and require an explicit opt-in elsewhere. The software-rendered Linux captures cannot reproduce those Apple counters. The performance comparison remains unmeasured.
- **B’s interactions.** I rechecked the 13 story tests, key-only request navigation, links between the log and town, and the safe watch view. The exact command is in the pin before the simulated action. Opening the request also shows its separate description. The first keypress of N takes the oldest request. A second press cycles to the other one. B’s 480 × 360 view keeps a larger person and one decision pin in view. The town is cropped and History is omitted at that size. On the phone, 11:55’s label covers part of the helper and the left edge trims the project marker. A probe flagged horizontal overflow for index-scout in the selected view, but its text was visible.

## What ran where

The reference app was built and played on Ubuntu 24.04 under WSL2. A paired project stream was active before the synthetic bridge POST. The engine held the request and supplied its exact input to the open viewer. No response was sent. All ten replays reached the end. The demo and application packages did not change.

A and C use procedural Three.js with the dependency bundled into each file. Their local authoring and targeted offline browser checks ran on macOS. The final image sets and crowd sweeps ran in Chromium 156 with SwiftShader on Ubuntu under WSL2 at one CSS pixel per image pixel. The Linux font fallback exposed an A phone text overflow, which was corrected before freezing. Two B capture attempts timed out after the crowd sweep. Restarting the headless browser between Busy and Empty let the rest finish. The reproduction script now includes that restart. The four-way picture was checked against each source image pixel by pixel. Phone and small-window dimensions are browser tests only. No native Windows, native Linux desktop, signed desktop build, hosted viewer or real session was tested here.

The three-rig example contains two online machines and a third offline. Only the safe fields are presented. An inferred test run becomes Unknown when the projection cannot carry its uncertainty. The standalone files also contain local synthetic data for switching views. They do not implement publisher security or send data.

## Design tools and decisions

| Skill | What changed and what should draw the eye |
|---|---|
| jaq-design | Kept the navy Cyberpunk city, app typography and familiar controls. Requests carry the strongest color. Desktop and phone inspections caught the double-scaled canvas and Linux text clipping. |
| frontend-design | Used the edges of a single model for A and two project streets for C. A starts with the people. C starts with which project they belong to. |
| threejs-game-director | Locked the camera, answer key and walk frames. A change in the tool label leads movement, and an interruption holds the figure. |
| threejs-aaa-graphics-builder | Gave the six places different roofs, added inset visors, foot shadows, directional light and practical lights by the doors. The figures read against the paving even at night. |
| threejs-game-ui-designer | Put the exact request, available actions and stable session time beside the person. The compact view spends its limited height on the two requests. |
| unslop | Removed frames around quiet labels, reduced crossing paint, dropped competing decoration and checked each size. The last change is one sentence in A. |

The owner asked for three options and a single stop. I chose the directions without an additional brainstorming round. The brief limits this stage to the default theme. The design work retains room for the other themes and for breaks, banter and sound. The studies do not simulate events the fixture lacks. The decision record and the two pre-show reference comparisons are in [the study log](game-progress.md). The [evidence inventory](evidence.json) uses the named files and native PNG dimensions from this offline run. It is independent of a game server or a production QA hook.

[Opus’s two passes](../checks/B/REVIEW.md) show how the same six skills shaped B, including the move of Dispatch to the near corner and the separation of log sentences from exact command text. All three designs stayed independent through the two comparisons with the approved plate.

## Scope of the next decision

No design has been selected. No prompts are retained. No architecture edits are included. For a chosen direction, the proposed documentation scope is section 2 for a multi-project city, identity and requests, section 3 for recent events and replay, section 11 for movement and visibility, and section 12 for label placement, compact windows and keyboard access. Any protected section, constitution or scope change needs its exact wording approved separately.
