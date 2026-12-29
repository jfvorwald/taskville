# Tickets for the living miniature

[Owner decisions](https://github.com/jfvorwald/taskville/issues/566) · [Design](docs/superpowers/specs/2026-12-23-living-miniature-design.md) · [Tests and owned files](docs/superpowers/plans/2026-12-23-living-miniature.md)

The lead records each accepted base and result. A blocked ticket gets its main starting commit only after all listed dependencies merge. The test writer owns the failing regression, the implementer owns the smallest source change, and independent reviewers verify code and evidence. Each task also requires its report, checks and pre-merge review. The study stays on its own branch.

| ID | Title | State | Owner | After | Start | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| M11.01 | [Replay fixture](https://github.com/jfvorwald/taskville/issues/564) | done | lead | None | 2b612f9f | Four fixture tests and merged #569 at ed3cb208 |
| M11.02 | [City and character studies](https://github.com/jfvorwald/taskville/issues/565) | done | lead | 01 | ed3cb208 | 55 reference frames and 17 robot checks on 8599f772, G9 answer recorded |
| M11.03 | [Design and contracts](https://github.com/jfvorwald/taskville/issues/570) | done | lead | 02, G9 | ed3cb208 | Section comparison, Opus findings recorded, 19 tickets and passing panel 6. Merged #592 at 1ee7780c |
| M11.04 | [Declare viewer capabilities before wiring the city](https://github.com/jfvorwald/taskville/issues/572) | done | code-reviewer | 03 | 1ee7780c | `pnpm exec vitest run apps/web/test/data/capabilities.test.ts` passed 116 cases. Merged #593 at a272589d |
| M11.05 | [Resolve one permission once after a delayed Claude notice](https://github.com/jfvorwald/taskville/issues/573) | done | lead | 04 | a272589d | Delayed notice, bridge and replay tests in 6,509 workspace tests. Owner accepted the remaining timing cases in #600. Merged #594 at 2d55357e |
| M11.06 | [Retire closed sessions and count only observed work](https://github.com/jfvorwald/taskville/issues/574) | done | lead | 05 | 2d55357e | Presence, attention and city tests in 6,562 workspace tests. Merged #607 at b5cc2912 |
| M11.07 | [Warn about silent main sessions without inventing connections](https://github.com/jfvorwald/taskville/issues/575) | done | lead | 06 | b5cc2912 | `main-silence.test.ts` and `session-restart.test.ts` in 7,570 workspace tests. Merged #624 at d8ea1b98 |
| M11.08 | [Keep interactive questions and plan approvals in their session](https://github.com/jfvorwald/taskville/issues/576) | done | lead | 04 | d8ea1b98 | `interactive-tools.test.ts` and `context.test.ts` in 7,703 workspace tests. Merged #597 at 76710674 |
| M11.09 | [Protect prompt and title text before either shim can spool it](https://github.com/jfvorwald/taskville/issues/577) | done | lead | 04 | a272589d | Filter, shim, install and release tests in 7,092 workspace tests. Owner chose the simpler design in #600. Merged #595 at 5f3d4899 |
| M11.11 | [Carry all live projects on one bounded connection](https://github.com/jfvorwald/taskville/issues/579) | done | lead | 08 | 76710674 | `city.test.ts` in 7,813 workspace tests. Merged #625 at 3cb9e56c |
| M11.12 | [Compose project snapshots and recent events by scoped identity](https://github.com/jfvorwald/taskville/issues/580) | done | lead | 07, 11 | c97206fb | `citySync.test.ts` in 8,018 workspace tests. Merged #627 at f17beed5 |
| M11.21 | [Clear expired holds after an observed turn boundary](https://github.com/jfvorwald/taskville/issues/590) | done | lead | 07, 11 | 3cb9e56c | `released-hold.test.ts` in 7,882 workspace tests. Merged #626 at c97206fb |
| M11.10 | [Retain local masked prompt context and an optional named title](https://github.com/jfvorwald/taskville/issues/578) | done | lead | 09, 21 | f17beed5 | `local-context.test.ts` in 8,176 workspace tests. Merged #628 at bc4c868a |
| M11.14 | [Shape A’s six named landmarks and door slots in all themes](https://github.com/jfvorwald/taskville/issues/581) | done | lead | 04 | a272589d | Layout, clearance, parts and theme tests in 7,385 workspace tests. Merged #596 at 10ac97a8 |
| M11.15 | [Animate Courier and Pip with clear project and request signals](https://github.com/jfvorwald/taskville/issues/582) | done | lead | 14 | 0e175949 | Robot, crew and contrast tests in 7,520 workspace and 1,214 browser tests. Merged #611 at d1aa70bc |
| M11.22 | [Mount the all-project city early for paired comparisons](https://github.com/jfvorwald/taskville/issues/591) | done | lead | 12 | bc4c868a | `CityPreview.browser.test.tsx`, and 8,177 workspace tests. Merged #630 at 0d610d99 |
| M11.23 | [Give the idle pacer test its own clock](https://github.com/jfvorwald/taskville/issues/609) | done | lead | none | c38a5b80 | `RenderPacer.browser.test.tsx` in 1,210 browser tests. Merged #610 at 5b89ee59 |
| M11.16 | [Reserve slots and explain motion without following the agent](https://github.com/jfvorwald/taskville/issues/583) | done | lead | 15, 22 | 0d610d99 | `route-reason.test.ts` in 8,273 workspace tests. Merged #631 at 128a27b1 |
| M11.13 | [Preserve possibly and unknown in labels and the list](https://github.com/jfvorwald/taskville/issues/584) | done | lead | 16, 21 | 128a27b1 | `describe.test.ts` in 8,447 workspace tests. Merged #632 at 8062b3e5 |
| M11.17 | [Make live requests truthful and review the exact input before action](https://github.com/jfvorwald/taskville/issues/585) | done | lead | 08, 13 | 8062b3e5 | `ScopedDecision.browser.test.tsx`, and 8,530 workspace tests. Merged #633 at 0d06113c |
| M11.18 | [Place readable labels, decisions and the latest change at each size](https://github.com/jfvorwald/taskville/issues/586) | done | lead | 13, 16, 17 | db2cb44b | `Layout`, `Sizes` and `Keys` browser tests, 8,736 workspace tests. Merged #641 at 82f790d5 |
| M11.19 | [Connect the paired client, inspector and read-only history to the city](https://github.com/jfvorwald/taskville/issues/587) | done | lead | 10, 18 | 706df268 | `LivingMiniature` and the page's browser tests, 8,761 workspace tests. Merged #643 at 99807c0e |
| M11.20 | [Prove the running client against the selected study](https://github.com/jfvorwald/taskville/issues/588) | done | lead | 19, 36 | Pending | 46 of 46 of the proof, 60 frames a second moving and 20 at rest, 24 pictures, two more fresh viewers. The cost is decision #750. Merged #764 at fd734d83 |
| M11.25 | [Record on the tool call that its command looks like a test run](https://github.com/jfvorwald/taskville/issues/616) | done | lead | 13 | 0d06113c | Shim and describe tests in 8,536 workspace tests. Merged #634 at ec567f5b |
| M11.26 | [Do not hold a request whose input has a number JSON cannot keep](https://github.com/jfvorwald/taskville/issues/617) | done | lead | 17 | ec567f5b | Bridge tests in 8,543 workspace tests. Merged #635 at f67b9266 |
| M11.27 | [Keep a Codex request open when another call finishes](https://github.com/jfvorwald/taskville/issues/618) | done | lead | 21 | f67b9266 | Bridge and ingest tests in 8,554 workspace tests. Merged #636 at af144557 |
| M11.24 | [Give crews and waiting lines room for the drawn robots](https://github.com/jfvorwald/taskville/issues/615) | done | lead | 16, 17 | af144557 | Placement and crowd tests in 8,653 workspace tests. Merged #637 at 5a359a11 |
| M11.32 | [Measure the preview filter's speed in CPU time](https://github.com/jfvorwald/taskville/issues/629) | done | lead | 08 | 5a359a11 | `context.test.ts` in 8,653 workspace tests. Merged #638 at 581168e9 |
| M11.28 | [Keep the mark when one of two side-by-side requests is answered](https://github.com/jfvorwald/taskville/issues/619) | done | lead | none | 8a7a9b7a | `pnpm check` 10,332 workspace and 2,089 browser tests. Merged #672 at 46ab71ea |
| M11.29 | [Same standing places on every run, and a hidden helper holds none](https://github.com/jfvorwald/taskville/issues/620) | done | lead | 18, 24 | d20ea104 | `navigator.helpers`, `navigator.clock` and `stepAside` tests in 8,925 workspace and 1,983 browser tests. Merged #655 at 6f44d154 |
| M11.30 | [Bring the running city to the approved look](https://github.com/jfvorwald/taskville/issues/621) | done | lead | 14, 15 | ca6828dc | `Look`, `Contrast`, `projectHues` and `robots` tests in 8,863 workspace and 1,973 browser tests. Merged #651 at dc121972 |
| M11.31 | [Announce a request that opened while the page was disconnected](https://github.com/jfvorwald/taskville/issues/623) | done | lead | 19 | c421116c | `LivingMiniature.attention` and `connect` tests in 8,781 workspace and 1,893 browser tests. Merged #647 at 718bc213 |
| M11.33 | [Jump to latest: a browser test fails now and then on a busy machine](https://github.com/jfvorwald/taskville/issues/614) | done | lead | none | 40b3799a | `LiveRowGrowth` and `LiveTouchScroll` in 1,876 browser tests, 8,761 workspace tests. Merged #646 at c421116c |
| M11.34 | [Say which file a Codex patch request is about](https://github.com/jfvorwald/taskville/issues/649) | done | lead | 30 | dc121972 | `describe` and `Look` tests in 8,892 workspace and 1,974 browser tests. Merged #652 at fb096c11 |
| M11.35 | [Helpers stand in the same, visible places whatever the frame rate](https://github.com/jfvorwald/taskville/issues/650) | done | lead | 29 | 41093598 | `spots.frames` and `spots.sight` tests in 10,280 workspace and 2,052 browser tests. Merged #665 at 1782b1d9 |
| M11.36 | [What the proof of the running client found](https://github.com/jfvorwald/taskville/issues/654) | done | lead | 29 | 6f44d154 | Panel, `Sizes`, `Keys`, `Contrast` and walking tests in 8,926 workspace and 2,047 browser tests. Merged #658 at c30d2506 |
| M11.37 | [Mask a secret beside a line break in a recorded name](https://github.com/jfvorwald/taskville/issues/657) | done | lead | 36 | 573c71d2 | `privacy` and `identity` tests in 10,273 workspace and 2,047 browser tests. Merged #660 at 065a7bbe |
| M11.38 | [Enter selects a row in the agent list while another agent is selected](https://github.com/jfvorwald/taskville/issues/606) | done | lead | none | c0f93324 | `AgentList` and `Keys` tests in 10,273 workspace and 2,052 browser tests. Merged #662 at 3883407e |
| M11.39 | [What the picture review found](https://github.com/jfvorwald/taskville/issues/664) | done | lead | none | 41093598 | `pnpm check` 10,309 workspace and 2,083 browser tests. Merged #667 at 5659341f |
| M11.40 | [The card you click stays where it is](https://github.com/jfvorwald/taskville/issues/669) | done | lead | none | 8a7a9b7a | `pnpm check` 10,327 workspace tests; 2,089 browser tests together with #619. Merged #671 at d62688ab |
| M11.41 | [Lit windows and doors by day](https://github.com/jfvorwald/taskville/issues/670) | done | builder | none | 8a7a9b7a | `pnpm check` 10,333 workspace and 2,102 browser tests. Merged #674 at 0f01573f |
| M11.42 | [Cards stay by their own robots and out of the way](https://github.com/jfvorwald/taskville/issues/676) | done | lead | none | 0f01573f | `pnpm check` 10,354 workspace and 2,104 browser tests. Merged #678 at 79c4fa91 |
| M11.43 | [Path colors, a straight last leg, and an offline city that looks offline](https://github.com/jfvorwald/taskville/issues/677) | done | builder | none | 0f01573f | `pnpm check` 10,370 workspace and 2,174 browser tests. Merged #680 at ab94e5af |
| M11.44 | [A card's line never runs through another robot](https://github.com/jfvorwald/taskville/issues/682) | done | builder | none | 387926bf | `pnpm check` 11,073 workspace and 2,285 of 2,287 browser tests, the other two repaired. Merged #722 at 9c5dfedb |
| M11.45 | [The last small faults of the final pictures](https://github.com/jfvorwald/taskville/issues/683) | done | builder | none | f94ccb1d | `pnpm check` 10,835 workspace and 2,191 browser tests. Merged #698 at 52518110 |
| M11.46 | [The retrospective without the project board](https://github.com/jfvorwald/taskville/issues/692) | done | lead | none | fd734d83 | [Retrospective](docs/retros/M11.md) of 50 tickets. Merged #767 at 56193517 |
| M11.47 | [A big crowd does not stop the page](https://github.com/jfvorwald/taskville/issues/704) | done | builder | M11.44 | 52d10b31 (what main became with #682) | `pnpm check` 11,212 workspace and 2,289 browser tests. Merged #730 at f16e52da |
| M11.48 | [A building's name never covers a helper](https://github.com/jfvorwald/taskville/issues/705) | done | builder | none | 5f259c0a | `pnpm check` 11,050 workspace tests, names lay over helpers 98 times before, never now. Merged #721 at 2be95131 |
| M11.49 | [The new city costs no more work than it has to](https://github.com/jfvorwald/taskville/issues/742) | done | builder | none | f16e52da | `pnpm check` 11,307 workspace tests and all GitHub checks. 2.07 times the old work moving, 1.6 times still: the target is not reached, decision #750. Merged #748 at f98d33e8 |
| M11.50 | [Cards sit near their robot, and a long name keeps one row](https://github.com/jfvorwald/taskville/issues/745) | done | builder, lead | none | 46dd7318 | All eight GitHub checks and 230 browser tests of cards and lists. Merged #756 at 97f0c8b0 |
| M11.51 | [Each browser test file has its own storage](https://github.com/jfvorwald/taskville/issues/752) | done | lead | none | 86d670dd | 30 of 30 runs of the group that had failed 11 of 30, and all GitHub checks. Merged #753 at 46dd7318 |
| M11.52 | [A line reads against any wall and ground](https://github.com/jfvorwald/taskville/issues/757) | done | lead | M11.50 | 97f0c8b0 | All eight GitHub checks; the worst case is 3.07 to 1. Merged #758 at 4c26b7ed |
| M11.53 | [The camera's test waits for the camera](https://github.com/jfvorwald/taskville/issues/771) | open | lead | none | 81bb866e | Its old form fails here with the numbers of GitHub's failure once frames are slow. #772 |

## Watch-only live view, local half (M12)

[Plan](docs/superpowers/plans/2026-12-27-watch-live-view.md) · Gate: [G10](https://github.com/jfvorwald/taskville/issues/567), which holds everything hosted.

| ID | Title | State | Owner | After | Start | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| M12.01 | [The safe list as a contract and a projection](https://github.com/jfvorwald/taskville/issues/690) | done | builder | none | 387926bf | `pnpm check` 10,526 workspace tests. Merged #693 at 4a185aa1 |
| M12.02 | [Let the city take its projects from another source](https://github.com/jfvorwald/taskville/issues/684) | done | builder | none | 52518110 | `pnpm check` 10,838 workspace and 2,209 browser tests. Merged #700 at a28f8e80 |
| M12.03 | [A publisher that reads, projects and sends](https://github.com/jfvorwald/taskville/issues/685) | done | builder | none | 4a185aa1 | `pnpm check` 10,828 workspace tests. Merged #696 at ce4c8c7a |
| M12.04 | [A relay that only shows](https://github.com/jfvorwald/taskville/issues/686) | done | builder | none | 4a185aa1 | `pnpm check` 10,665 workspace tests. Merged #695 at 7837e088 |
| M12.05 | [Turn sharing on and off, and show that it is on](https://github.com/jfvorwald/taskville/issues/687) | done | builder | none | ce4c8c7a | `pnpm check` 10,998 workspace and 2,223 browser tests. Merged #702 at bbba721a |
| M12.06 | [The watch page](https://github.com/jfvorwald/taskville/issues/688) | done | builder | none | a28f8e80 | `pnpm check` 11,050 workspace and 2,266 browser tests. Merged #706 at bdbcebee |
| M12.07 | [Rehearsal on one machine and the paper for G10](https://github.com/jfvorwald/taskville/issues/689) | done | builder, lead | none | 5f259c0a | `pnpm check` 11,050 workspace tests; `pnpm rehearse:watch` 59 checks and 9 browser tests. Merged #708 at eb9708b6. The paper is on #567 |
| M12.08 | [The publisher reaches a relay over TLS](https://github.com/jfvorwald/taskville/issues/733) | done | builder | none | ffe8d83c | `pnpm check` 11,383 workspace tests and all GitHub checks. Merged #749 at 8f75cdc8 |
| M12.09 | [The relay as a Worker, with the page behind the sign-in](https://github.com/jfvorwald/taskville/issues/734) | done | builder, lead | none | 4ffa066f | All ten GitHub checks, 234 relay tests and 9 browser tests. Merged #744 at dcc03d2c |
| M12.10 | [Sharing comes back after a restart](https://github.com/jfvorwald/taskville/issues/735) | open | builder | none | 8f75cdc8 | On `m12/keep`. The six points of its third review are being fixed; `--keep` then refuses where something is kept already |
| M12.11 | [The test version, and the proof that strangers are refused](https://github.com/jfvorwald/taskville/issues/736) | open | lead | M12.08 | - | See the [plan](docs/superpowers/plans/2026-12-28-watch-hosted.md) |
| M12.12 | [The retrospective of M12](https://github.com/jfvorwald/taskville/issues/737) | open | lead | M12.11 | - | See the [plan](docs/superpowers/plans/2026-12-28-watch-hosted.md) |

## Desktop app (M13)

[Plan](docs/superpowers/plans/2026-12-28-desktop-app.md) · Gate: [G11](https://github.com/jfvorwald/taskville/issues/568), which holds publishing. Decision: [#710](https://github.com/jfvorwald/taskville/issues/710).

| ID | Title | State | Owner | After | Start | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| M13.01 | [Measure Tauri 2 and Electron 46](https://github.com/jfvorwald/taskville/issues/711) | done | builder | none | f9e03981 | Electron 46, by the lead: the plan's rule ends in a tie. Merged #724 at 1571f871 |
| M13.02 | [The engine and the command line on Windows](https://github.com/jfvorwald/taskville/issues/712) | open | builder | M13.04 | 46dd7318 | Folder rules merged #726 at 2e069d25. The check of private files is on `m13/windows-private-files`; its last security review says merge |
| M13.03 | [Hooks on Windows](https://github.com/jfvorwald/taskville/issues/713) | open | builder | M13.02, M13.04 | 46dd7318 (on M13.02) | On `m13/windows-hooks`. The hook asks the engine for its proof before it sends a token. Its last security review asks for #765 first |
| M13.04 | [The app: find or start the engine, pair, show the city](https://github.com/jfvorwald/taskville/issues/714) | done | builder | M13.01 | 46dd7318 | `pnpm check` 11,818 workspace tests and 65 tests of the real app; seven security reviews. Merged #755 at 187c8dc4 |
| M13.05 | [Connect a project in the app](https://github.com/jfvorwald/taskville/issues/715) | open | lead | M13.04 | 6ec17bf8 | Command line merged #727 at daa44152. The screen is being built on `m13/connect` |
| M13.06 | [Small window, tray, notifications and opening at login](https://github.com/jfvorwald/taskville/issues/716) | planned | - | M13.04 | - | See the ticket |
| M13.07 | [macOS and Windows in the checks](https://github.com/jfvorwald/taskville/issues/717) | open | lead | M13.02, M13.03 | ffe8d83c | Reliable Linux checks merged #741 and #746. #740 adds macOS and Windows, and the tests of the app on Linux and macOS |
| M13.08 | [Test builds, the proof per system and the paper for G11](https://github.com/jfvorwald/taskville/issues/718) | open | - | M13.03, 05, 06 | - | Test builds on `m13/builds`, being built. The proof per system and the paper wait for M13.03, 05 and 06 |
| M13.09 | [Ctrl-C ends the engine while a page is open](https://github.com/jfvorwald/taskville/issues/720) | done | lead | none | 71edb449 | `pnpm check` 11,076 workspace tests; exit 0 in 0.55 s. Merged #723 at c4959f72 |
| M13.10 | [Every command sends its token only to the recorded engine](https://github.com/jfvorwald/taskville/issues/738) | open | lead | M13.04 | - | Decision #612, accepted on 28 December |
| M13.11 | [Long folder names on Windows are taken for secrets](https://github.com/jfvorwald/taskville/issues/754) | open | - | M13.03 | - | See the ticket |
| M13.12 | [Sharing comes back by itself on Windows](https://github.com/jfvorwald/taskville/issues/759) | open | - | M12.10, M13.02, M13.03 | - | See the ticket |
| M13.13 | [A stopping engine proves itself for whoever takes its port](https://github.com/jfvorwald/taskville/issues/765) | done | lead | none | 187c8dc4 | All eight GitHub checks. Merged #766 at 731379b3 |
| M13.14 | [The filter's speed test compares two sizes](https://github.com/jfvorwald/taskville/issues/769) | done | lead | none | 731379b3 | A quadratic stand-in fails all seven cases. Merged #770 at 81bb866e |
| M13.15 | [On a Mac an access list can open a file to another account](https://github.com/jfvorwald/taskville/issues/773) | open | - | M12.10, M13.02 | - | See the ticket |
