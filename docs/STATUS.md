# Status

Lead-owned cross-session summary. Teammates write their own reports in [tasks/](tasks/).

**Updated 2027-01-02 UTC.** The owner passed [G9](https://github.com/jfvorwald/taskville/issues/566) and chose **A, the living miniature**, with Courier for main sessions and Pip for helpers. The gate remains open by request. The [M11 ledger](../tickets.md) tracks the [design](superpowers/specs/2026-12-23-living-miniature-design.md) and [implementation plan](superpowers/plans/2026-12-23-living-miniature.md). Main has all of M11, the local half of M12, and all of M13: the desktop app for Linux, macOS and Windows, as [unsigned test builds](https://github.com/jfvorwald/taskville/releases/tag/desktop-v0.1.0) that no person is known to have used yet. **The city with every project is now the live view**: the data, the honest words, the exact review of a request, the moving city, and cards and lists that read at every size. Its buildings, light, people and review card have the approved look.

## M11 decisions and evidence

- M11.01 #564 passed four fixture checks. The clean Ubuntu run passed 6,075 tests. The [report](tasks/M11.01.md) records the initial group-writable permission failures and exact retest.
- M11.02 #565 remains on the study branch. The [comparison](https://github.com/jfvorwald/taskville/blob/8599f772383ce75f1ff498c33cdc388162096686/docs/ui/m11/README.md) and [robot studies](https://github.com/jfvorwald/taskville/blob/8599f772383ce75f1ff498c33cdc388162096686/docs/ui/m11/robots/NOTES.md) use invented data. The baseline held a synthetic permission in an isolated engine without answering. Keep the original scores separate from any implemented design.
- M11.03 #570 records the owner’s G9 choices and the exact signal wording in #571. The only approved prompt retention is a short masked first line on the originating machine. This is a design decision. Existing adapters still discard that text, and shims can spool raw events during an outage. No change to external settings, hosted behavior, the constitution or publication is authorized.
- The independent review identified six blockers. The [response](tasks/M11.03.md) revises the city layout, label timing, prompt handling and test order. #590 and #591 bring the plan to 19 implementation and verification tickets. The owner approved [#589 D1](https://github.com/jfvorwald/taskville/issues/589). Codex can be held only for a preselected or sole project. In All with several projects and no other eligible window, keep the request visible and answer in the terminal. Claude Code stays eligible across the displayed projects. #579 and #587 own the engine and UI changes.
- [#592](https://github.com/jfvorwald/taskville/pull/592) merged with the same tree as deefd8a4. GitHub Actions was disabled. On Ubuntu under WSL2 the workflow equivalents passed 6,075 workspace tests, 1,170 browser tests and 15 app scenarios. The full browser rerun followed a first run with a 34 px anchor shift in LiveRowGrowth. Isolating loopback cleared a smoke preflight stall. No test or setting changed.
- [#593](https://github.com/jfvorwald/taskville/pull/593) merged the [shared viewer policy](tasks/M11.04.md) and the exact D1 paragraph. All 116 focused cases passed on the Mac. The linked Ubuntu environment under WSL2 passed 6,191 workspace tests, 1,170 browser tests, 15 app scenarios and review panel 9. The last commit added only the report. The policy has no consumer yet.
- [#594](https://github.com/jfvorwald/taskville/pull/594) merged the [delayed notice fix](tasks/M11.05.md) at 2d55357e. The engine's answer now clears a matching Claude notice at once. On Ubuntu under WSL2, 6,509 workspace tests, 19 app scenarios and 1,170 browser tests passed. The last review panel did not pass. The owner accepted its rare timing cases in [#600](https://github.com/jfvorwald/taskville/issues/600), and #602 owns them.
- In #600 the owner also chose a simpler design for #577. Taskville leaves out a prompt or title line that may pass a credential and keeps main's masker, engine and database schema. #601 owns the masking gaps already on main.
- [#607](https://github.com/jfvorwald/taskville/pull/607) merged the [observed work rule](tasks/M11.06.md) at b5cc2912. The CLI, the header and the city now count only work Taskville has seen, and a closed agent leaves the city. On Ubuntu under WSL2, 6,562 workspace tests, 15 app scenarios and 1,178 browser tests passed. The last review's open points belong to #575 and #584.
- [#595](https://github.com/jfvorwald/taskville/pull/595) merged [prompt and title protection](tasks/M11.09.md) at 5f3d4899. A local filter runs before a hook writes or sends anything, and a line that may pass a credential is left out. On Ubuntu under WSL2, 7,092 workspace tests, 76 release tests, 15 app scenarios and 1,178 browser tests passed one small fix before the merge. Existing installs keep the old hook until they are installed again. #601, #604 and #605 hold the known gaps.
- [#596](https://github.com/jfvorwald/taskville/pull/596) merged [the six landmarks](tasks/M11.14.md) at 10ac97a8. The city has the shape of A, with room for people to wait and walk at every building. On Ubuntu under WSL2, 7,385 workspace tests, 15 app scenarios and 1,198 browser tests passed.
- [#610](https://github.com/jfvorwald/taskville/pull/610) merged [the idle pacer test with its own clock](tasks/M11.23.md) at 5b89ee59. The old test failed on a busy machine while the pacer was right. Together with #582, 7,517 workspace tests, 15 app scenarios and 1,210 browser tests passed on Ubuntu under WSL2.
- [#611](https://github.com/jfvorwald/taskville/pull/611) merged [Courier and Pip](tasks/M11.15.md) at d1aa70bc. An amber palm and ring mean that someone needs you, and every chest carries its project's color. On Ubuntu under WSL2, 7,520 workspace tests, 15 app scenarios and 1,214 browser tests passed. #583 has the open points on spacing and movement.
- On 26 December the owner answered [#608](https://github.com/jfvorwald/taskville/issues/608) (both defaults) and [#622](https://github.com/jfvorwald/taskville/issues/622) (after a reconnect, announce each open request once, #623). 15 tickets then merged in order, each by its own PR. Before each merge `pnpm check` ran on exactly what `main` would become. It passed every time but once: at #578 a speed test failed on the busy machine and passed three of three runs alone (#629).
  - [#624](https://github.com/jfvorwald/taskville/pull/624) [M11.07](tasks/M11.07.md) warns when a main session that was working goes silent for ten minutes. #608 D2 accepts its rare orderings around a restart.
  - [#597](https://github.com/jfvorwald/taskville/pull/597) [M11.08](tasks/M11.08.md) keeps questions and plans in the session that asked, and shows no preview line when the text names a credential (#608 D1).
  - [#625](https://github.com/jfvorwald/taskville/pull/625) [M11.11](tasks/M11.11.md) carries every project on one stream, and only a paired window keeps a request waiting.
  - [#626](https://github.com/jfvorwald/taskville/pull/626) [M11.21](tasks/M11.21.md) clears a request given back to the terminal once its turn has ended.
  - [#627](https://github.com/jfvorwald/taskville/pull/627) [M11.12](tasks/M11.12.md) adds the client data of a city with every project.
  - [#628](https://github.com/jfvorwald/taskville/pull/628) [M11.10](tasks/M11.10.md) keeps a session's title and one masked prompt line for the paired window only.
  - [#630](https://github.com/jfvorwald/taskville/pull/630) [M11.22](tasks/M11.22.md) shows every project in a test build.
  - [#631](https://github.com/jfvorwald/taskville/pull/631) [M11.16](tasks/M11.16.md) shows why someone walks, and stops them for a request.
  - [#632](https://github.com/jfvorwald/taskville/pull/632) [M11.13](tasks/M11.13.md) says the same honest words in labels, the list and for a screen reader.
  - [#633](https://github.com/jfvorwald/taskville/pull/633) [M11.17](tasks/M11.17.md) keeps Allow off until the exact input was on screen.
  - [#634](https://github.com/jfvorwald/taskville/pull/634) [M11.25](tasks/M11.25.md) recognizes a test run by its command.
  - [#635](https://github.com/jfvorwald/taskville/pull/635) [M11.26](tasks/M11.26.md) does not hold a request whose input JSON cannot keep.
  - [#636](https://github.com/jfvorwald/taskville/pull/636) [M11.27](tasks/M11.27.md) keeps a Codex request open until its own command has finished.
  - [#637](https://github.com/jfvorwald/taskville/pull/637) [M11.24](tasks/M11.24.md) keeps crews and waiting lines clear of whoever asks.
  - [#638](https://github.com/jfvorwald/taskville/pull/638) [M11.32](tasks/M11.32.md) measures the preview filter's speed in processor time, so other work on the machine cannot fail it.
- Of the page's tickets, #591 and #585 had the whole browser suite and the app tests on their own branch, #583 and #584 together, and #615 only the browser tests of the city. The full run on what `main` would become came with #587, below.
- [#641](https://github.com/jfvorwald/taskville/pull/641) merged [M11.18](tasks/M11.18.md) at 82f790d5. Each open request is a numbered card that covers nobody, a phone gets a short city and then the list, and single keys open a request but never answer one. On Ubuntu under WSL2, 8,736 workspace tests passed on what `main` became, and 748 of 748 browser tests of the changed parts. The last review passed.
- [#643](https://github.com/jfvorwald/taskville/pull/643) merged [M11.19](tasks/M11.19.md) at 99807c0e. The city with every project is the live view, and the old one-project view is gone. Projects are filters that never hide a request, History only watches and is one press away from the live card, and a request makes one chime and one notification. On Ubuntu under WSL2, 8,761 workspace tests passed on what `main` became. Just before the last small fixes, all 17 app scenarios, 5 crews scenarios and 1,861 browser tests passed, and after them the 804 browser tests of the changed parts. The last review's one open point is a known limit in the pull request.
- [#646](https://github.com/jfvorwald/taskville/pull/646) merged [M11.33](tasks/M11.33.md) at c421116c. Whoever scrolls up in the Live tab while output streams in now stays where they are. A test that failed now and then had been right about that. Four others no longer depend on the machine's speed. On Ubuntu under WSL2, 8,761 workspace tests, 17 app scenarios, 5 crews scenarios and 1,876 browser tests passed on what `main` became.
- [#647](https://github.com/jfvorwald/taskville/pull/647) merged [M11.31](tasks/M11.31.md) at 718bc213. After a reconnect the page tells you once about each request that opened while it was away and is still open (#622). On Ubuntu under WSL2, 8,781 workspace tests, 17 app scenarios, 5 crews scenarios and 1,893 browser tests passed on what `main` became.
- [#651](https://github.com/jfvorwald/taskville/pull/651) merged [M11.30](tasks/M11.30.md) at dc121972. The running city has the approved look: lit windows and doors, buildings with depth, people in their project's color, quiet names, and a review card in the approved order. It costs about 3 percent of frame time by night with twelve people, on software rendering. On Ubuntu under WSL2, 8,863 workspace tests, 17 app scenarios, 5 crews scenarios and 1,973 browser tests passed on what `main` became.
- [#652](https://github.com/jfvorwald/taskville/pull/652) merged [M11.34](tasks/M11.34.md) at fb096c11. A Codex patch request says which files it edits, writes or deletes, or "Input unknown" when that cannot be read for certain. On Ubuntu under WSL2, 8,892 workspace tests, 17 app scenarios, 5 crews scenarios and 1,974 browser tests passed on what `main` became.
- [#655](https://github.com/jfvorwald/taskville/pull/655) merged [M11.29](tasks/M11.29.md) at 6f44d154. Someone who asks stands within 0.26 m of the same place on every run, and helpers step out of the way of the head and raised hand of the one who asks. On Ubuntu under WSL2, 8,925 workspace tests, 17 app scenarios, 5 crews scenarios and 1,983 browser tests passed on what `main` became.
- [#658](https://github.com/jfvorwald/taskville/pull/658) merged [M11.36](tasks/M11.36.md) at c30d2506. The proof of the running city had found faults, and they are fixed: the panel says where a session works, down to the folder; a request opened by key takes the keyboard to its card; a helper that crosses the city says so; the header says when the engine is offline; and on a small window an open request is one sheet over the list. On Ubuntu under WSL2, 8,926 workspace tests, 17 app scenarios, 5 crews scenarios and 2,047 browser tests passed on what `main` became.
- [#660](https://github.com/jfvorwald/taskville/pull/660) merged [M11.37](tasks/M11.37.md) at 065a7bbe. A recorded name with a line break or an invisible character in it is now read in every way, and nothing of it is shown if any reading holds a secret. The old mask missed a secret that such a character set off from the word that names it. What the engine records is not changed; #601 has that, to be settled before the live view (M12). On Ubuntu under WSL2, 10,273 workspace tests, 17 app scenarios, 5 crews scenarios and 2,047 browser tests passed on what `main` became.
- [#662](https://github.com/jfvorwald/taskville/pull/662) merged [M11.38](tasks/M11.38.md) at 3883407e. In the agent list, Enter now selects a row while another agent is selected or a request is open. On Ubuntu under WSL2, 10,273 workspace tests, 17 app scenarios, 5 crews scenarios and 2,051 of 2,052 browser tests passed on what `main` became. The other, which counts idle animation frames, passed alone.
- [#665](https://github.com/jfvorwald/taskville/pull/665) merged [M11.35](tasks/M11.35.md) at 1782b1d9. Helpers end in the same places whatever the frame rate, and where the default view shows them. The one behind the Test Lab dome in the first pictures now stands in full view. On Ubuntu under WSL2, 10,280 workspace tests, 17 app scenarios, 5 crews scenarios and 2,052 browser tests passed on what `main` became.
- [#667](https://github.com/jfvorwald/taskville/pull/667) merged [M11.39](tasks/M11.39.md) at 5659341f. The ten valid points of the first picture review are fixed. Each asking robot carries its card's number, a project that was not read says so, no bubble claims what did not happen, and the last change names the file where the agent's own events show it. On Ubuntu under WSL2, 10,309 workspace tests, 17 app scenarios, 5 crews scenarios and 2,083 browser tests passed on what `main` became.
- [#671](https://github.com/jfvorwald/taskville/pull/671) merged [M11.40](tasks/M11.40.md) at d62688ab. The card you point at, focus or select stays where it is while its panel opens. A request stands close to its robot and goes back to it, also in steampunk, where a sign had taken its place. `pnpm check` passed with 10,327 workspace tests on what `main` became.
- [#672](https://github.com/jfvorwald/taskville/pull/672) merged [M11.28](tasks/M11.28.md) at 46ab71ea. Two different commands that one agent asks for side by side now have a mark each, so the answer to the first no longer hides that the second waits. One short real session of Claude Code and one of Codex showed that both tools do this ([#645](https://github.com/jfvorwald/taskville/issues/645), closed). On Ubuntu under WSL2, 10,332 workspace tests, 17 app scenarios, 5 crews scenarios and 2,089 browser tests passed on what `main` became, with both.
- On 27 December the owner answered [#640](https://github.com/jfvorwald/taskville/issues/640), closed: some windows and the door lights stay on by day, dimmer than at night. [#674](https://github.com/jfvorwald/taskville/pull/674) merged it as [M11.41](tasks/M11.41.md) at 0f01573f, with the approved sentence in section 2.5 of ARCHITECTURE.md. The street lamps are off until dusk. On Ubuntu under WSL2, 10,333 workspace tests, 17 app scenarios, 5 crews scenarios and 2,102 browser tests passed on what `main` became.
- The last review of the running city's pictures against the study found eight faults. [#678](https://github.com/jfvorwald/taskville/pull/678) merged [M11.42](tasks/M11.42.md) (#676): cards stay by their own robots, off the paths of whoever walks and off doors, and opening a request moves only the cards its panel covers. [#680](https://github.com/jfvorwald/taskville/pull/680) merged [M11.43](tasks/M11.43.md) (#677) at ab94e5af: a path has its project's color, a robot turns in level with its workstation, and a city without its engine is veiled and says when it last heard from it. On the last stretch to its place a robot still looks at nobody: [#679](https://github.com/jfvorwald/taskville/issues/679). On Ubuntu under WSL2, 10,370 workspace tests, 17 app scenarios, 5 crews scenarios and 2,174 browser tests passed on what `main` became.
- Left in M11: #588 proves the running city against the study. Part 1, a test of the real client, is built: every update reached the screen within 0.3 seconds in each passing run, against a limit of one second. It found the faults that #654 fixed. The final pictures went to five fresh viewers, who all got everything right, and to two who saw them only blurred and found the request that was waiting. The design reviewer found no serious fault and eight smaller ones. Two of them, and five small faults found on the way, are fixed: [#698](https://github.com/jfvorwald/taskville/pull/698) merged [M11.45](tasks/M11.45.md) (#683) at 52518110. A wait stops where the page no longer knows, the header says "So far:", and the two lamps that stood before people have moved. On Ubuntu under WSL2, 10,835 workspace tests, 17 app scenarios, 5 crews scenarios and 2,191 browser tests passed on what `main` became. The names of buildings and the lines of the cards are fixed too: [#721](https://github.com/jfvorwald/taskville/pull/721) merged [M11.48](tasks/M11.48.md) (#705) at 2be95131, so that no name lies over a helper, and [#722](https://github.com/jfvorwald/taskville/pull/722) merged [M11.44](tasks/M11.44.md) (#682) at 9c5dfedb. In the running page, lines through somebody else are down from 349.5 to 186.9 seconds a minute summed over the cards, and lines that cross are up from 99.2 to 138.7, all of that in a busy city. On Ubuntu under WSL2, 11,073 workspace tests, 17 app scenarios, 5 crews scenarios and 2,285 of 2,287 browser tests passed on what `main` became; the other two did not wait long enough and are repaired. Still to do: a big crowd stops the page ([#704](https://github.com/jfvorwald/taskville/issues/704), in progress). Then the pictures are taken once more. One smoke test of the built page is red on `main` since #676 and is repaired in #588. The retrospective ([#692](https://github.com/jfvorwald/taskville/issues/692)) comes last. #612 waits for the owner. #567 governs the hosted half and #568 governs publishing. Write the retrospective at the end of each milestone.

## M12, the watch-only live view

- The [plan](superpowers/plans/2026-12-27-watch-live-view.md) covers the local half only: one machine, `127.0.0.1`, synthetic data. Nothing is hosted before [G10](https://github.com/jfvorwald/taskville/issues/567).
- [#693](https://github.com/jfvorwald/taskville/pull/693) merged [M12.01](tasks/M12.01.md) at 4a185aa1: the list of what may leave a machine, as a strict contract, and the one function that makes it from the recorded state. A separate security review found nothing that leaks. On Ubuntu under WSL2, 10,526 workspace tests passed on what `main` became. A first run had failed 368 command-line tests only because it was started with the wrong Node.
- [#695](https://github.com/jfvorwald/taskville/pull/695) merged [M12.04](tasks/M12.04.md) at 7837e088: the relay, which only shows. It takes each computer's state under that computer's own key and shows them together to whoever is signed in and on the list. A separate security review with a running relay found no way past either, and some ways to block it, which are fixed. On Ubuntu under WSL2, 10,665 workspace tests passed on what `main` became.
- [#696](https://github.com/jfvorwald/taskville/pull/696) merged [M12.03](tasks/M12.03.md) at ce4c8c7a: the publisher, which reads the engine and sends the safe list to a relay on the same computer. Of 1,851 permission requests in a separate security review, none was kept waiting by it. On Ubuntu under WSL2, 10,828 workspace tests passed on what `main` became.
- [#700](https://github.com/jfvorwald/taskville/pull/700) merged [M12.02](tasks/M12.02.md) at a28f8e80: the page can take its projects from another source than the local engine, without a pairing, and says nothing false when it does. No existing page test changed. On Ubuntu under WSL2, 10,838 workspace tests, 17 app scenarios, 5 crews scenarios and 2,209 browser tests passed on what `main` became.
- [#702](https://github.com/jfvorwald/taskville/pull/702) merged [M12.05](tasks/M12.05.md) at bbba721a: `taskville watch on`, `off`, `status` and `name`, and the word "Shared" in the page's header. Nothing is sent unless the running engine says that it shows this very sharing. A separate security review ran the commands for real, and four panels looked at them. On Ubuntu under WSL2, 10,998 workspace tests, 17 app scenarios, 5 crews scenarios and 2,223 browser tests passed on what `main` became.
- [#706](https://github.com/jfvorwald/taskville/pull/706) merged [M12.06](tasks/M12.06.md) at bdbcebee: the watch page, one city of every computer that shares. It asks for one stream and can answer nothing. It was built and tried on one computer; nothing is hosted. A separate security review ran the built page and found, among other things, a count that stayed on it after the sign-in had ended; that is fixed. On Ubuntu under WSL2, 11,050 workspace tests passed on what `main` became, and 17 app scenarios, 5 crews scenarios and 2,266 browser tests on the commit before the last, after which only a test and the report changed. The review also found that about 25 agents or more make the page stop while it places their cards, the local page too: [#704](https://github.com/jfvorwald/taskville/issues/704), in M11.
- [#708](https://github.com/jfvorwald/taskville/pull/708) merged [M12.07](tasks/M12.07.md) at eb9708b6: `pnpm rehearse:watch` runs the real engine, publisher, relay and page on one computer with three invented rigs. Nothing private was in anything sent or shown, sharing held no permission request, and the page came back after each restart. 11,050 workspace tests passed on what `main` became; the rehearsal's own 59 checks and 9 browser tests run by their own command.
- Known limit until the owner's answer at G10: on a computer with several accounts, another account that takes the relay's port while the relay is down gets that computer's key and the safe list. A hosted relay is reached over TLS only.
- [#730](https://github.com/jfvorwald/taskville/pull/730) merged [M11.47](tasks/M11.47.md) at f16e52da: a big crowd no longer stops the page. With 50 agents the page took minutes to come up and then lost its cards; now the longest look for places is 34 ms. Up to 12 agents nothing moves. With 25 to 35 some crowds show one to three cards fewer, and with 100 and more the city's own drawing is still slow without a graphics card. On Ubuntu under WSL2, 11,212 workspace tests passed on what `main` became, and 2,289 browser tests, 17 app scenarios and the crew scenarios with the same page.
- The local half of M12 is done. At [G10](https://github.com/jfvorwald/taskville/issues/567) the owner took all five recommended answers on 28 December, so the hosted half goes on up to a second yes for one exact release.
- [#732](https://github.com/jfvorwald/taskville/pull/732) merged the approved wording: the live view in ARCHITECTURE.md, the constitution at 1.4.0 and the privacy guide.
- [#744](https://github.com/jfvorwald/taskville/pull/744) merged [M12.09](tasks/M12.09.md) at dcc03d2c: the relay as a Cloudflare Worker, with the page behind the sign-in. It trusts neither the sign-in at the edge nor a rig's pass, and checks both again. Two fresh clones build the same release, byte for byte. It ran in the real Workers runtime on one computer; nothing is hosted. All ten GitHub checks passed, and the page's 9 browser tests under the policy it will be served with.
- **M13 is under way** ([plan](superpowers/plans/2026-12-28-desktop-app.md), #711 to #718 and #720). [#724](https://github.com/jfvorwald/taskville/pull/724) merged the [measurements](tasks/M13.01.md) of Tauri 2 and Electron 46. The plan's rule ended in a tie, and the lead chose Electron 46. [#723](https://github.com/jfvorwald/taskville/pull/723) merged [M13.09](tasks/M13.09.md): Ctrl-C ends the engine also while a page is open. [#726](https://github.com/jfvorwald/taskville/pull/726) merged the Windows folder rules of [M13.02](tasks/M13.02.md): a session in a `C:\` folder finds its project, and a network folder that somebody else named is not looked up. The engine itself still refuses to start on Windows. [#727](https://github.com/jfvorwald/taskville/pull/727) merged the command-line half of [M13.05](tasks/M13.05.md): `init --ask-first` shows everything before it writes. [Decision #710](https://github.com/jfvorwald/taskville/issues/710) is answered as recommended: runs on macOS and Windows, the rule for private files on Windows, and the app's wording.

### Going on since the evening of 28 December

The owner took every recommended answer: G10 for the hosted half of the live view (#567), #710 and #612. GitHub Actions is on. The hosted half has its [plan](superpowers/plans/2026-12-28-watch-hosted.md) and tickets M12.08 to M12.12 (#733 to #737); #612 became M13.10 (#738). Session names stay off unless turned on.

The checks run on GitHub again. [#741](https://github.com/jfvorwald/taskville/pull/741) and [#746](https://github.com/jfvorwald/taskville/pull/746) made them reliable: a Node that no other account can change, the browser tests in six parts, and 20 seconds for a unit test. [#743](https://github.com/jfvorwald/taskville/pull/743) fixed a real fault that a slow machine had shown: the agent list took the keyboard back from somebody who had moved on.

[#749](https://github.com/jfvorwald/taskville/pull/749) merged [M12.08](tasks/M12.08.md) at 8f75cdc8: the publisher reaches a hosted relay over TLS, sends a rig's key to one address only, and sends a change at most every four seconds there. [#748](https://github.com/jfvorwald/taskville/pull/748) merged [M11.49](tasks/M11.49.md) at f98d33e8: the city no longer works on what did not change. It computes 13 to 14 percent less than before and its longest frame fell from 75 to 50 ms, but it still computes 2.1 times what the old app did while agents move and 1.6 times at rest, both at the same 60 and 20 frames a second. Whether that is enough is [decision #750](https://github.com/jfvorwald/taskville/issues/750); work goes on as if it is.

[#753](https://github.com/jfvorwald/taskville/pull/753) merged M11.51 ([#752](https://github.com/jfvorwald/taskville/issues/752)) at 46dd7318: each browser test file has its own storage. A test that failed in 11 of 30 runs on GitHub then passed in 30 of 30. [#756](https://github.com/jfvorwald/taskville/pull/756) merged [M11.50](tasks/M11.50.md) at 97f0c8b0: a card stands nearer to its robot, and a long name keeps to one row without losing the part that tells two agents apart. In a busy city two lines still cross a robot. [#758](https://github.com/jfvorwald/taskville/pull/758) merged [M11.52](tasks/M11.52.md) at 4c26b7ed: a card's line stands out from every wall and ground, at 3 to 1 or more, where 35 cases were below that. Both passed all eight GitHub checks.

[#755](https://github.com/jfvorwald/taskville/pull/755) merged [M13.04](tasks/M13.04.md) at 187c8dc4: the desktop app. It finds the engine that this computer's Taskville records or starts one, pairs, and shows the city. The engine proves who it is before the app sends it anything. Seven security reviews looked at it; the last found no serious fault, and its smaller points are fixed. 11,818 workspace tests and 65 tests of the real app passed on Ubuntu under WSL2, and all eight GitHub checks. On GitHub's Mac 61 of 65 passed at the first try, with start, pair and watch among them; three failed for reasons of the tests, one is skipped. On GitHub's Ubuntu 24.04 it does not start by itself: that system allows Chromium's sandbox only after a command that a person runs once.

[#764](https://github.com/jfvorwald/taskville/pull/764) merged [M11.20](tasks/M11.20.md) at fd734d83: the final proof of the living miniature, with the new cards and lines. The real page passed 46 of 46, and two more fresh viewers read everything right. On a graphics card it runs at 60 frames a second while agents move and 20 at rest, like the old app, and computes 2.11 times as much while moving and 1.50 times at rest (#750). What needs a real session, a phone or a second screen was not tried.

[#766](https://github.com/jfvorwald/taskville/pull/766) merged [M13.13](tasks/M13.13.md) at 731379b3: an engine that is stopping no longer proves itself for whoever takes its port. [#767](https://github.com/jfvorwald/taskville/pull/767) merged the [retrospective of M11](retros/M11.md) at 56193517. Two tests that failed on a slow machine were repaired: the speed of the prompt filter is now a comparison ([#770](https://github.com/jfvorwald/taskville/pull/770), 81bb866e), and the camera's test waits for the camera ([#772](https://github.com/jfvorwald/taskville/pull/772)).

[#774](https://github.com/jfvorwald/taskville/pull/774) merged [M13.02](tasks/M13.02.md) at 4a32c236 and [#775](https://github.com/jfvorwald/taskville/pull/775) merged [M13.03](tasks/M13.03.md) at 1950528a: the engine, the command line and the hooks on Windows. Private files are checked by who may open them there, and a hook asks the engine for its proof before it sends a token. The whole suite passed on GitHub's Windows machine. No real session of Claude Code or Codex ran on Windows yet.

[#776](https://github.com/jfvorwald/taskville/pull/776) merged [M13.05](tasks/M13.05.md) at 0122e6ec: a person picks a folder in the app, sees everything that would be written, and says yes or no. Its tests passed on GitHub's Ubuntu and Mac.

[#777](https://github.com/jfvorwald/taskville/pull/777) merged [M13.10](tasks/M13.10.md) at 6610edbe: every command sends the token only to the engine that this home records, once that engine has proven itself, on the same connection and past no proxy (decision #612). An engine from an older Taskville has to be started anew once; the command says so.

[#781](https://github.com/jfvorwald/taskville/pull/781) merged [M11.54](tasks/M11.54.md) at 7b77f4d3: the page says so when a connected engine no longer answers. A real engine that hung was noticed after 42 s and was back 0.3 s after it went on; before, the page showed the old city as if it were live. A computer that slept was not tried.

[#782](https://github.com/jfvorwald/taskville/pull/782) merged [M13.06](tasks/M13.06.md) at 7e54d848: closing the app's window leaves it in the tray or menu bar with the number of open requests, the system says when somebody needs you while nobody looks, and there are a small window and opening at login. Nothing can be answered from the tray or a notification. Its tests ran on GitHub's Ubuntu under a virtual screen and on its Mac; a real tray, a notification that a person sees and a real login were not tried on any system.

[#783](https://github.com/jfvorwald/taskville/pull/783) merged the first half of [M13.08](tasks/M13.08.md) at c801f23f: `pnpm desktop:build` makes an unsigned test build of the app that starts without Node or a checkout, and `pnpm desktop:prove` checks it from the start to an answer. That ran on GitHub's Ubuntu and Mac with invented sessions. Nothing is published, and a full security review is owed before anything is. [#784](https://github.com/jfvorwald/taskville/pull/784) merged [M13.17](tasks/M13.17.md) at 2e455f7d: in the app's small window the city takes the room that is kept for requests while nobody asks, 238 pixels of height where it had 124.

[#740](https://github.com/jfvorwald/taskville/pull/740) merged more of [M13.07](tasks/M13.07.md) at 87798197: from now on every pull request runs the whole suite on Linux, macOS and Windows, and the app's tests on Linux and macOS. The whole suite passed on a real Mac for the first time (12,237 tests), and on Windows in three parts.

[#785](https://github.com/jfvorwald/taskville/pull/785) merged [M12.10](tasks/M12.10.md) at 6e0498d7: `taskville watch on --keep` lets sharing come back by itself after a restart, as a user service of systemd on Linux and a launch agent on a Mac. It shows both files and the commands before it asks, starts only programs that no other account can replace, and `taskville watch off` removes all of it. It ran on a real systemd; on a Mac only its tests ran, on GitHub's. No computer was restarted with it.

[#795](https://github.com/jfvorwald/taskville/pull/795) merged [M13.07](tasks/M13.07.md) at 6e0498d7, and #785 with it: the desktop app and its tests run on Windows in the checks of every pull request. The app asks its own engine to stop on a port that nobody else holds, and says in its window why it refuses a home. On GitHub's Windows machine 98 tests passed and 5 were skipped. No person has started, paired, watched and answered with it on Windows yet.

[#805](https://github.com/jfvorwald/taskville/pull/805) merged twelve tickets at 5df91357, proven together by one run of all 19 checks, because GitHub's Mac machines are scarce:

- [M13.12](tasks/M13.12.md): `taskville watch on --keep` works on Windows, as one task of the person's own account at their logon. It ran in the real Task Scheduler of GitHub's Windows machine; nobody has logged on to or restarted a computer with it yet.
- [M11.58](tasks/M11.58.md): a request that was open when the engine restarted is kept as "Possibly needs you" and sends the reader to the terminal. Before, it vanished while the agent still waited.
- [M11.57](tasks/M11.57.md): the commands say what is so, and name a next step that works.
- [M11.56](tasks/M11.56.md): installing the hooks keeps the rest of the settings file, and its backup.
- [M11.60](tasks/M11.60.md): the only project counts as the sole project, so its Codex requests can be answered in Taskville.
- [M11.59](tasks/M11.59.md): the request card keeps what you type, names what is asked, and says after an answer only what is recorded. The city marks the request that the panel shows.
- [M13.15](tasks/M13.15.md): on a Mac, a file that an access list opens to another account is refused, with the command that mends it.
- [M11.61](https://github.com/jfvorwald/taskville/issues/802), [M11.62](tasks/M11.62.md) and [M13.19](tasks/M13.19.md): a test that failed at dusk, a sign that flashed in History, and which Macs check what.
- [M12.13](tasks/M12.13.md) and [M13.18](tasks/M13.18.md): two repairs of the tests on slow computers.

[#816](https://github.com/jfvorwald/taskville/pull/816) merged five more at 771cc469, again proven by one run of all 19 checks:

- [M11.55](tasks/M11.55.md): the README, the guide and every picture show the city as it is now.
- [M13.08](tasks/M13.08.md): a test build of the app for Windows, next to those for Linux and macOS. The packed app passes its proof on Ubuntu, both kinds of Mac and Windows Server. No person has used one yet.
- [M13.20](tasks/M13.20.md): the app shows the line that starts Claude Code so that its requests can be answered there.
- [M13.16](tasks/M13.16.md): the app's window comes back when the process that draws it dies. It had stood at "Starting Taskville" for good.
- [M13.21](tasks/M13.21.md): tests have time on GitHub's Intel Macs, where `main` had failed after #805.

[#819](https://github.com/jfvorwald/taskville/pull/819) merged the [retrospective of M13](retros/M13.md) and [M13.22](tasks/M13.22.md) at e56f5f51: the waits inside six tests have time on Intel Macs too. `main`'s run after #816 had failed there in three tests. The other two judged the computer and not the code, which [M13.23](tasks/M13.23.md) corrects, merged with [#822](https://github.com/jfvorwald/taskville/pull/822) at dea29711. [M13.24](tasks/M13.24.md) (#824) then ends a start in the desktop tests that now and then never came back: the test tool waited, not the app. It also gives four more tests the time that GitHub's slower machines need. `main`'s run at dea29711 passed on every system, the Apple-chip Macs among them. Its run after [#825](https://github.com/jfvorwald/taskville/pull/825) passed there too, in all but one browser test, which looked for the keyboard a frame too early. [M13.25](tasks/M13.25.md) corrects that test, the only one of 2,425 with this mistake.

Small and open: [#837](https://github.com/jfvorwald/taskville/issues/837), newer versions of two tools of ours. [#754](https://github.com/jfvorwald/taskville/issues/754), long folder names on Windows, is closed as not planned: the change would have let more secrets through and helped few names.

On 30 December the owner answered [G11](https://github.com/jfvorwald/taskville/issues/568) with "all recommended": the MIT license, no signing yet, a pre-release on GitHub, the Linux archive as it is, and a security review of the whole app first. The speed of the new city is accepted ([#750](https://github.com/jfvorwald/taskville/issues/750)). [M13.26](tasks/M13.26.md) (#832) brought the license, and [M13.27](tasks/M13.27.md) (#831) the run that builds and proves the four files and publishes them only when it is told to. A first run with publishing off passed on all four systems.

The security review is done, by Claude Sonnet 5.6: the owner wants only the latest models ([#833](https://github.com/jfvorwald/taskville/issues/833)), and Codex and Claude Opus 5.6 had been stopped by their safety filters. It found nothing critical ([M13.28](tasks/M13.28.md)). [M13.29](tasks/M13.29.md) (#836) closes two ways past the app's sandbox. The check of versions found that every Node 26 before 26.15.1 has a critical flaw; [M13.30](tasks/M13.30.md) (#838) raises Node, Hono and Vite, and ends the fault of [#729](https://github.com/jfvorwald/taskville/issues/729). A checkout now asks for Node 26.15.1. With both in, [run 52899633724](https://github.com/jfvorwald/taskville/actions/runs/52899633724) built and proved all four files again, at 97c3a844: 64 checks on Linux, 57 on each Mac, 71 on Windows. Nothing was uploaded.

On 1 January the owner said yes to publishing, and [`desktop-v0.1.0`](https://github.com/jfvorwald/taskville/releases/tag/desktop-v0.1.0) is out as a pre-release: four files and `SHA256SUMS`, from 433026c5 by [run 53228023288](https://github.com/jfvorwald/taskville/actions/runs/53228023288), after the proof had passed on all four systems. Downloaded without signing in, every file had its checksum. A build of the same commit on another computer gave the same Linux file, byte for byte. G11 stays open until the owner closes it.

Waiting for the owner:

- A key for the test version of the live view (#736). After it come the proof that strangers are refused, the retrospective of M12 (#737), and the second yes.

Waiting for their author: the three pull requests from outside. #761 and #762 need a yes to the MIT license and today's `main`, and #762 a correction. #760 is no longer needed since #838. The owner allowed the answers and the checks.

## Earlier work

The #560 measurements are **historical M1 results**. They are not a new benchmark of this branch. Open owner holds include #84 and #86 (staging deploy held in #432) and #69 (live permission run held by #289). Experiment #231 closed with its comparison report.

## Done in web performance wave W1 and backlog wave 7 (2026-11-10)

| Ticket | PR | Outcome |
| --- | --- | --- |
| W1.01 #268 profile | #552 | moving shortfall is the pacer to R3F handoff (draws every other frame); idle CPU split into present, scene content and 60 Hz polling; [report](tasks/W1.01.md) |
| W1.03 #547 measure.ts idle window | #553 | settle before the idle window, frames from WebGL clear, `--dpr`; roborev 7867 PASS; [report](tasks/W1.03.md) |
| W1.02 #546 pacer draws every display frame | #554 | `invalidate()` before the next rAF: moving 33.3 to 60.0 fps; roborev 7873 PASS; [report](tasks/W1.02.md) |
| W1.05 #549 static city draw calls | #555 | 54 to 20 static draw calls (merged building meshes, instanced ground); roborev 7880 PASS; [report](tasks/W1.05.md) |
| W1.04 #548 idle pacing without 60 Hz polling | #557 | idle sleeps on a timer aimed at the frame pacer's deadline (at most 22 callbacks/s, was 60); first version dropped idle to 18.9 fps, caught by a new test and fixed; roborev 7895 medium (75 Hz deadline) fixed, 7913 PASS; CI-only idle test failures root-caused by the debugger to test settle timing and irregular SwiftShader frames, tests fixed; [report](tasks/W1.04.md) |
| W1.07 #551 fewer DOM commits while moving | #559 | bounds already held (1 commit per frame in the real OverlayRoot); guard tests only; roborev 7907 PASS (one low); [report](tasks/W1.07.md) |
| W1.08 #561 instructions per process in measure.ts | #562 | retired instructions/s and effective GHz per Chromium process (decision #560 D2); roborev 7921 medium (process set changes) fixed, 7925 PASS; [report](tasks/W1.08.md) |
| M5.28 #368 envelope click focuses the exact card | #558 | optional `toolCallId` on `team.message` (decision #556), adapter sets it, Live tab focuses that card; roborev 7898 medium (engine masking) fixed, 7910 PASS; [report](tasks/M5.28.md) |
| M5.14 #281 feed agent index | #375 | subset fold with a full-fold fallback after the debugger round; roborev 7848 PASS; [report](tasks/M5.14.md) |
| M6.15 #364 checkpoint log dedupe | #544 | roborev 7854 PASS; [report](tasks/M6.15.md) |
| M6.18 #542 checkpoint lock timing test | #545 | bounded by busy timeouts granted, not wall time; roborev 7859 low fixed; [report](tasks/M6.18.md) |
| W1.06 #550, #560 idle frame budget decisions | none | defaults accepted per the owner's standing instruction: keep 20 fps idle; compare builds by instructions/s, since idle CPU % swings about 3x with clock state for the same work |
| #231 orchestration experiment | none | comparison A (M3 teammates) vs B (M4 to M6 subagents) in taskville-benchmarks/runs/comparison-A-vs-B.md; summary on the issue |

**Idle CPU (#268, closed):** the debugger showed the W1.01 profile's 6.8 to 8.7% came from a loaded machine whose hot cores ran the same work about 3x cheaper; retired instructions per second are flat across builds (W1.05 cut about 6%). Quiet M1: about 14 to 18% of one core idle at 20 fps; clock-pinned (the profile's condition): 5.0 to 6.5%. Reaching under 5% on a quiet machine needs fewer idle frames (decision #560 alternative).

Wave run on the W1.04 head d55f61d (main plus W1.04, merged unchanged as 3a34c80; push tier, each suite once in sequence): `pnpm check` 6,071 of 6,071; release 73 of 73; browser 1,170 of 1,170; app e2e all specs passed (breaks IDLE_FPS 20.3); web smoke 4; crews 5 (first attempt ran against a build without test hooks: a run-script error, passed on the hooks build); permission replay 6; telemetry replay 7; clean-machine install of staging release 419f15599c09d101 PASS. Flakes: the W1.02 idle control browser test read 23 of 22 once in a local all-city run and passed alone (first on record). Final headed measure on main: moving 59.9 fps, idle 20.1 fps, idle CPU 19.1% quiet, 256 M instructions/s (unchanged by W1.04). NOT RUN: cross-browser, headed GPU fps on a reserved machine, live Claude Code and Codex runs.

## Done in backlog wave 6 (2026-11-09)

| Ticket | PR | Outcome |
| --- | --- | --- |
| M8.21 #537 a session's first cwd | #540 | a session that registered without a cwd has its first later cwd checked (on any line carrying its id, skipped lines included), and the raw cwd is checked with every session cwd; roborev 7807 and 7824 (both high) fixed; [report](tasks/M8.21.md) |
| M6.14 #361 recorded target without a scan | #539 | a per-array index of each agent's openings as primitive pairs; no moment reads, no iteration of other agents' requests, earliest duplicate opening kept; one medium accepted at the review cap with reasoning; [report](tasks/M6.14.md) |
| M6.16 #367 linear crewRuns, memoized bars | #541 | per-agent fold instead of copying a shared agents map; bars skip re-rendering on playhead ticks; [report](tasks/M6.16.md) |

In progress: M5.14 #281 (feed agent index, PR #375, resumed from 2026-11-04): merged with main (migration V6), measured (feed fold about 250 ms against tens of seconds on a spread-out day log); the subset fold drifted from the full fold three times on retention inputs (roborev 7827, 7838), so it is with the debugger for a principled fix. Follow-up filed: #542 (checkpoint foreign-lock timing test flakes under load; an archives-review timing test flaked once too).

Wave run on main 939c3a1 (push tier, each suite once in sequence): `pnpm check` 6,016 of 6,016; release 73 of 73; browser 1,150 of 1,150; app e2e all specs passed (breaks IDLE_FPS 20.0); web smoke 4; crews 5; permission replay 6; telemetry replay 7; clean-machine install PASS. No flakes. NOT RUN: cross-browser, headed GPU fps, live Claude Code and Codex runs. This run also covers wave 5.

## Done in backlog wave 5 (2026-11-09)

| Ticket | PR | Outcome |
| --- | --- | --- |
| M8.19 #531 checkpoints after import | #535 | an import schedules its archive's checkpoint build (deferred, yielding); in-flight builds are shared per storage so the import and the timeline routes never build twice; a pruned archive stops quietly; [report](tasks/M8.19.md) |
| M8.20 #533 per-session cwd check | #536 | the mapper reports each line's cwd and each session's cwd from one parse; the importer validates the file and every session against the root (absolute paths only, the stored value is the checked value); pre-validation allowance 5,000 lines, 16 MiB or 10,000 events with an `onSkip` reason; security review PASS WITH FINDINGS (one low filed as #537); [report](tasks/M8.20.md) |

Follow-up filed: #537 (check a session's first cwd even when it registered without one). No push-tier run for this two-ticket wave (engine and adapter only, `pnpm check` 5,989 of 5,989 per ticket); the next batch's run covers it.

## Done in backlog wave 4 (2026-11-09)

| Ticket | PR | Outcome |
| --- | --- | --- |
| M10.05 #523 many open previews | #528 | previews fetch only the input body; demand is granted within the 128-body cache; a preview past it shows "details not loaded" and recovers; [report](tasks/M10.05.md) |
| M8.10 #473 transcript importer hardening | #527 | swapped-file check, one 100,000-node budget per line, 1,000 blocks per line, 1,000-event batches, capped maps, session-scoped keys, transactional line state; security review PASS WITH FINDINGS (M1, M2 fixed; L1, L2 to #529); [report](tasks/M8.10.md) |
| M8.18 #529 one descriptor, no re-registration | #532 | one descriptor per file, the imported content's first cwd is validated, a cwd-free prefix is skipped after one batch, new sessions refused at the cap; security review PASS WITH FINDINGS (four lows to #533); [report](tasks/M8.18.md) |
| M8.09 #471 archive seeks | #530 | measured 9 to 12 s near the end of a 200,000-event archive, blocking the event loop; archive checkpoints every 1,000 positions bring it to 15 to 27 ms; replays yield; upkeep shares a 250 ms lock-wait budget; first seek before checkpoints still 6.7 s (yielding), build-after-import filed as #531; [report](tasks/M8.09.md) |

Follow-ups filed: #531 (build archive checkpoints right after import), #533 (validate each session's cwd where it is used).

Wave run on main 5a69165 (push tier, each suite once in sequence): `pnpm check` 5,971 of 5,971; release 73 of 73; browser 1,147 of 1,148 (LiveFollow "scrolling up preserves the read position on append" read 62 against a bound of 3 after ResizeObserver loop errors, passed alone 22 of 22: flake, first time); app e2e all specs passed (breaks IDLE_FPS 20.0); web smoke 4; crews 5; permission replay 6; telemetry replay 7; clean-machine install PASS. NOT RUN: cross-browser, headed GPU fps, live Claude Code and Codex runs.

## Done in backlog wave 3 (2026-11-09)

| Ticket | PR | Outcome |
| --- | --- | --- |
| M7.35 #515 staging budget test flake | #519 | measures CPU time with medians instead of wall time; bounds unchanged; a reintroduced per-request rebuild still fails it; [report](tasks/M7.35.md) |
| M8.17 #517 archive pruning failure edges | #521 | the archive is committed with a pessimistic dropped count, then corrected; each import sweeps evidence pointers whose archive row is gone; [report](tasks/M8.17.md) |
| M10.04 #489 logbook evidence budget and needs-you | #520 | open previews share one evidence budget with expanded groups (none reserved in privacy mode); a pending request with no single matching running call gets its own "Needs you" entry; 13 or more open previews filed as #523; [report](tasks/M10.04.md) |
| M8.16 #509 finish recorded before registration | #525 | the backward crew scan also covers a registration in the window with no visible finish, and reads each stretch once; [report](tasks/M8.16.md) |
| M9.13 #497 idle plan tick frames | #524 | the 1 s plan tick sets React state only when the plan changes, so an idle City requests no frame; [report](tasks/M9.13.md) |

Follow-up filed: #523 (Live logbook preview bodies with 13 or more open previews exceed the evidence cache).

Wave run on main d44d41c (push tier, each suite once in sequence): `pnpm check` 5,928 of 5,928; release 73 of 73; browser 1,146 of 1,146; app e2e all specs passed (breaks IDLE_FPS 20.0); web smoke 4; crews 5; permission replay 6; telemetry replay 7; clean-machine install PASS. No flakes. NOT RUN: cross-browser, headed GPU fps, live Claude Code and Codex runs.

## Done in backlog wave 2 (2026-11-09)

| Ticket | PR | Outcome |
| --- | --- | --- |
| M8.14 #500 strict archive evidence cap | #514 | cap checked per body; the new archive is committed before old evidence is pruned; an evicted archive's details read "no longer stored"; roborev 7668 high fixed, two failure-of-failure edges filed as #517; [report](tasks/M8.14.md) |
| A1.03 #511 Codex forwarder shim test flake | #516 | a desktop app probed new loopback ports; the test listener now ignores non-curl clients like the shared harness; [report](tasks/A1.03.md) |
| M9.14 #512 break-time chatter flake | #518 | a real bug: `useBreakPlan` read the clock during render, so a React bail-out render dropped Bubbles' plan effect; the clock is now read only when a tracked input changes; deterministic regression test; [report](tasks/M9.14.md) |

Follow-ups filed: #515 (staging worker budget timing test flakes under load), #517 (archive pruning: atomic counts, no orphaned pointers on failure).

## Done in backlog wave (2026-11-09)

| Ticket | PR | Outcome |
| --- | --- | --- |
| A1.00 #503 phase `returned` | #505 | a tool call can finish with no outcome reported; domain and logbook handle it (neutral node, "Edit returned: <file>"); [report](tasks/A1.00.md) |
| A1.01 #483 Codex hook mapper | #506 | pure mapper per S-5; Interrupt leaves open calls unfinished; MCP activity marked heuristic; [report](tasks/A1.01.md) |
| A1.02 #507 Codex route, bridge, installer | #510 | `POST /v1/sources/codex/hooks`, permission bridge with a 5 s hold and exact-match resolution, `taskville install codex` writing `.codex/hooks.json` only; security review PASS WITH FINDINGS (fixed); live Codex run NOT RUN (needs hooks trusted in /hooks); [report](tasks/A1.02.md) |
| M8.15 #501 archive window edges | #508 | superseded seeks, bucket click target, crew runs across windows; [report](tasks/M8.15.md) |
| M7.34 #493 engine break lock re-read | #504 | re-reads the pid before renaming; [report](tasks/M7.34.md) |

Wave run on main d971e75 (each suite once): `pnpm check` 5,922 of 5,922; release 73 of 73; browser 1,135 of 1,136 (BreakTime.chatter speaker alternation failed under load, passed alone: third time, #512); app e2e all specs (breaks discarded a window with movement, then IDLE_FPS 20.0); web smoke 4; crews 5; permission replay 6; telemetry replay 7; clean-machine install PASS. NOT RUN: cross-browser, headed GPU fps, live Claude Code and Codex runs.

## Done in post-G8 follow-ups (2026-11-09)

| Ticket | PR | Outcome |
| --- | --- | --- |
| M9.12 #494 idle fps on CI | #496 | not a product bug: a walk could start inside the sample; the spec now discards windows with movement; [report](tasks/M9.12.md) |
| M8.12 #485 archive retention and evidence cap | #498 | newest 5 archives per project, kind and root; soft 1 GiB archive evidence cap; byte-based yielding; strict cap filed as #500; [report](tasks/M8.12.md) |
| M8.13 #488 archive playback and strip | #499 | gaps over 10 minutes play as 2 s; bounded strip; windowed paging; picker refresh every 15 s; edge cases filed as #501; [report](tasks/M8.13.md) |

## Done in M8 Post-release: imports and replies (2026-11-08)

Design: [imports](superpowers/specs/2026-11-08-imports-design.md). Retro: [retros/M8.md](retros/M8.md).

| Ticket | PR | Outcome |
| --- | --- | --- |
| M8.06 #463 archives storage, job runner, imports API | #466 | archive scope for evidence, conflicts, caps, one import engine-wide; security review and roborev 7422, 7448 fixed; [report](tasks/M8.06.md) |
| M8.01 #89 Git importer | #467 | NUL-framed log, detached HEAD, bounded source id, error codes; roborev 7428, 7439 fixed; [report](tasks/M8.01.md) |
| M8.02 #90 transcript importer | #468 | redact whole strings before cutting, slug scope by cwd, line cap, O_NOFOLLOW and O_NONBLOCK; security confirm PASS; [report](tasks/M8.02.md) |
| M8.07 #464 archive timelines | #469 | archive state, events and listing on the occurredAt clock, chunked replay; [report](tasks/M8.07.md) |
| M8.08 #465 `taskville import` | #470 | defaults from cwd, retries, clean Ctrl-C; [report](tasks/M8.08.md) |
| M8.04 #91 spike: typed replies | #480 | no-go for now (development flag, interactive only, no delivery ack); [S-4](spikes/S-4-replies.md) |
| M8.05 #105 spike: Codex adapter | #482 | go, hooks-first; adapter ticket #483; [S-5](spikes/S-5-codex.md) |
| M8.11 #478 importers wired, archive evidence over HTTP | #484 | end-to-end import test against a real engine; project id validated in evidence ids; [report](tasks/M8.11.md) |
| M8.03 #92 archives in the history UI | #487 | timeline picker, Git markers and chip, archive clock for crew bars, failed-switch recovery; e2e passes; [report](tasks/M8.03.md) |
| M8.RT #102 retro | lead G8 PR | [retros/M8.md](retros/M8.md); lessons L-235 to L-238 |

## Done in M10 Agent panel readability (owner request, 2026-11-08)

Design: [agent panel readability](superpowers/specs/2026-11-08-agent-panel-readability-design.md).

| Ticket | PR | Outcome |
| --- | --- | --- |
| M10.01 #474 feed rows never overlap | #481 | one-frame overlap fixed with a pre-paint re-measure; anchoring holds; [report](tasks/M10.01.md) |
| M10.03 #476 shell, sticky header, Crew and Files | #479 | 440 px panel fitting its content, header and tabs stay, crew thread, contrast tokens per theme; [report](tasks/M10.03.md) |
| M10.02 #475 Live tab as a logbook | #486 | one line per tool call with a status glyph and duration, details folded; [report](tasks/M10.02.md) |

Also merged: M7.32 #472 (#490, spool lock safe when `mkdir` is not atomic: the real cause of the recurring shim flake), M9.11 #460 (#477, breaks tests under load), crews e2e update (#492). Follow-ups filed: #471, #473, #483, #485, #488, #489, #493, #494.

Wave run on main 95d6d1e (push tier, each suite once in sequence): `pnpm check` 5,701 of 5,701; release 71 of 71; browser 1,110 of 1,110; app e2e all specs passed (breaks IDLE_FPS 21.0 locally, archives included); web smoke 4; crews 4 of 5 (broken by the intended logbook and panel changes, fixed in #492, then 5 of 5); permission replay 6; telemetry replay 7; clean-machine install PASS. CI flake: breaks idle fps 27 on CI (third time, M9.12 #494). NOT RUN: cross-browser, headed GPU fps, live Claude Code runs.

## Done in follow-ups batch (2026-11-08)

| Ticket | PR | Outcome |
| --- | --- | --- |
| M7.30 #434 hook shim posts only to a live engine | #456 | shim and OTel headers helper check `engine.json` (regular file, matching origin with localhost as 127.0.0.1, live pid of at most 7 digits) before reading the token; same-user limits and OTel header caching in `apps/cli/docs/hooks-security.md` (ARCHITECTURE section 13 left to the owner); security review PASS WITH FINDINGS (1 medium docs, 6 low); roborev 7378 medium fixed, 7389 PASS; [report](tasks/M7.30.md) |
| M7.31 #435 dirty production refused, dirty on /health | #457 | `buildRelease` refuses a dirty production tree regardless of `--allow-dirty`; `/health` release carries `dirty: true`; protocol health schema accepts it (lead-approved edit outside Owns); runbook fresh-install rule; code review 3 mediums and roborev 7375 fixed, 7392 PASS; [report](tasks/M7.31.md) |
| M9.09 #453 break time follow-ups | #458 | demo stamps `startAtMs + atMs/speed` so sped-up runs never run ahead of wall time; activity with returned work; strict e2e; a resting agent told to stay never stops on a held plaza node (seeded fuzz found two more cases; fifth recurrence of plaza sharing); roborev 7384 fixed, 7399 PASS; [report](tasks/M9.09.md) |
| M9.10 #459 Live tab keeps a reader's scroll | #462 | wave and then CI failure of the LiveEvidenceWindow navigation test; debugger root cause: the follow effect pinned to the bottom on any commit that landed before the browser's scroll event, so a reader's first scroll could snap back (real product bug, not a clock dependency); fixed with a deterministic regression test; code review PASS WITH FINDINGS (5 low, pre-existing or optional); roborev 7407 PASS; [report](tasks/M9.10.md) |

Wave run on main ef5ea0c, each suite once in sequence: `pnpm check` 5,461 of 5,461; release 71 of 71; browser 972 of 974 (BreakTime.chatter failed, passed alone: flake, second on record; LiveEvidenceWindow "loads new rows on navigation" failed again alone and then in CI: finding #459, fixed in M9.10); app e2e all specs passed except breaks (on-break count at chatter read 1, passed alone with IDLE_FPS 21.2: flake, #460); web smoke 4; crews 5; permission replay 6; telemetry replay 7 (exercises the new shim gate through a real engine); clean-machine install of a staging release PASS. NOT RUN: cross-browser, headed GPU fps, live Claude Code runs.

## Done in M9 Break time (owner request, 2026-11-07)

Design: [break time](superpowers/specs/2026-11-07-break-time-design.md); ARCHITECTURE sections 1, 2.2 and 2.3 updated (#444).

| Ticket | PR | Outcome |
| --- | --- | --- |
| M9.01 #437 break planner | #445 | pure, seeded; roborev 7275 one fixed, one answered (spot shift is the price of replay equals live); [report](tasks/M9.01.md) |
| M9.02 #438 bar and smoke corner | #446 | dead-end break spots; roborev 7272 (walk through the bench) fixed; [report](tasks/M9.02.md) |
| M9.06 #439 breaks demo scenario | #447 | `taskville demo --scenario breaks`; own source and ID prefix after roborev 7278, 7297; [report](tasks/M9.06.md) |
| M9.03 #440 banter phrases and chatter bubbles | #448 | 8 headlines and reactions per theme; roborev 7317 PASS; [report](tasks/M9.03.md) |
| M9.04 #441 Break time setting and on-break labels | #449 | Waiting or Idle plus "on break"; roborev 7320, 7328 fixed; [report](tasks/M9.04.md) |
| M9.05 #442 navigator break trips, emotes, wobble | #450 | roborev 7314, 7331 fixed; [report](tasks/M9.05.md) |
| M9.08 #451 wiring into city, labels, panel, bubbles | #452 | strict attribution, idle seeds, paused chatter; plaza sharing recurred four times and was root-caused by the debugger (one reservation source); [report](tasks/M9.08.md) |
| M9.07 #443 e2e and idle fps | #454 | e2e passes; idle 21 fps on SwiftShader with 4 agents on break (target 20); [report](tasks/M9.07.md) |

Wave run on main 3a4e3a4: `pnpm check` 5,382 of 5,383 (staging-worker budget timing test failed once, passed alone); browser 974 of 974; app e2e passed (including breaks); web smoke 4; crews 5; permission replay 6; telemetry replay 7. Flakes this wave: staging-worker budget (twice), ActionCard focus in CI (second on record), BreakTime.chatter browser (once, new test), shim spool concurrency in CI (second on record), unidentified `pnpm check` failures while three checks ran at once (L-214). NOT RUN: cross-browser, headed GPU fps, live Claude Code runs.

## Done in M7 Private staging (close-out, 2026-11-07)

| Ticket | PR | Outcome |
| --- | --- | --- |
| M7.06 #87 push tier and release security review | lead M7 close PR | release `14a645aaf0280aa8`: clean-machine install PASS, `pnpm check` 5,128 of 5,128, release 67 of 67, browser 939 of 940 (LiveFollowPins flake, passed alone), app e2e, web smoke 4, crews 5, permission replay 6, telemetry replay 7; security review PASS WITH FINDINGS (3 low, filed #434 and #435); manifest hashes and `pnpm audit --prod` clean; cross-browser and live runs NOT RUN; [report](tasks/M7.06.md) |
| M7.05 #85 runbook | #429 | rehearsed locally per #432 D1 (upgrade, rollback, restore byte-identical); staging sections held; roborev 7251 high and 7252, 7255 mediums fixed, post-commit 7256 PASS; [report](tasks/M7.05.md) |
| M7.29 #428 lockfile guard residue | #433 | platform-aware omissions, committed keys checked; roborev 7242 medium (unpinned platform on Linux CI) fixed, 7246 PASS; [report](tasks/M7.29.md) |
| M7.04 #86 staging access control | none | held by the owner (decision #432); labeled blocked |
| M7.RT #101 retro | lead M7 close PR | [retros/M7.md](retros/M7.md); lessons L-225 to L-228 |

## Done in M7 Private staging (staging batch, 2026-11-07)

| Ticket | PR | Outcome |
| --- | --- | --- |
| M7.28 #427 clean-machine install check | #430 | harness 10 of 10 locally twice; release workflow clean-install green on a fresh runner (54 s); roborev 7231 three mediums fixed, 7236 PASS; ActionCard focus browser test flaked once in CI (passed on rerun); [report](tasks/M7.28.md) |
| M7.27 #425 lockfile guard compares integrity and importers | #426 | roborev 7219 two mediums fixed; 7224 two mediums after the cap moved to #428; [report](tasks/M7.27.md) |
| M7.03 #84 staging Worker (code; deploy pending M7.04) | #422 | demo-backed read-only /v1, Access-verified /pair, single-use codes in a Durable Object, engine CSP, synthetic commands; code review (unsorted project, CPU) and security review (CSP, sessions) fixed test-first; security confirm PASS; roborev 7212 PASS; [report](tasks/M7.03.md) |
| M7.02 #83 release packaging | #424 | one self-contained tarball, content-derived release id covering commit, dirty flag and lockfile, secrets scan over the staged tree, bundle guard; roborev 7199 two highs and security M1/M2 fixed; [report](tasks/M7.02.md) |
| M7.26 #421 release identity on /health and in the header | #423 | badge and STAGING banner; code review High (bundled release path) fixed test-first; roborev 7191 PASS; [report](tasks/M7.26.md) |

Not run: the push-tier full suite (once per wave, in M7.06 after the deploy).

## Done in M7 Private staging (local-setup batch, 2026-11-06)

| Ticket | PR | Outcome |
| --- | --- | --- |
| M7.25 #418 permission e2e open-only under load | #419 | test hold window 30 s for answer tests, 3 s kept for hold-end tests; reproduced with 25x CPU throttling; roborev 7178 PASS; [report](tasks/M7.25.md) |
| M7.24 #413 main session named after the person running it | #417 | owner request; engine passes the OS username; ARCHITECTURE 8.1 sentence updated; roborev PASS; existing sessions keep their old name; [report](tasks/M7.24.md) |
| M7.23 #412 main session leaves idle during a turn | #416 | REDUCER_VERSION 9; roborev High (Working label hid unknown, constitution) fixed by reverting the label; confirm PASS; [report](tasks/M7.23.md) |
| M7.01 #81 staging spike | #414 | [S-3](spikes/S-3-staging.md): option C recommended; decision #415 open, #81 stays open until answered; three review rounds (6 medium, 1 low) fixed; [report](tasks/M7.01.md) |
| M7.22 #405 default project by last activity | #410 | `lastEventAt` on /v1/projects; roborev 7124 PASS; [report](tasks/M7.22.md) |
| M7.20 #402 CrewHighlight lift test on the owner's Mac | #407 | cause: SwiftShader draw gaps under load; tests pin the clock; roborev 7119 PASS; CI shim spool test flaked once (passed on rerun); [report](tasks/M7.20.md) |
| M7.18 #399 global options before the command | #406 | roborev 7116 and 7132 fixed test-first; post-commit 7139 PASS (no third panel per cap); [report](tasks/M7.18.md) |
| M7.19 #400 start pairs the opened browser (P0) | #409 | osascript stdin on macOS, 0600 redirect page elsewhere; recovery copy names p only with a key listener; roborev 7127 fixed, 7138 PASS; decision #408 closed; real owner-browser run pending owner; [report](tasks/M7.19.md) |

Wave run on main bc0457f (M7 local-setup batch): `pnpm check` 4,927 of 4,927; browser 934 of 937, 3 load flakes (CityCrew.anchors, ConnectedPrivacySearch, LiveEvidenceWindow; all passed alone, 32 of 32); app e2e passed (first attempt blocked by an orphaned demo engine from 2026-11-04 holding port 4817, stopped); web smoke 4 of 4; crews 5 of 5; telemetry replay passed; permission e2e failed twice (finding #418, fixed in #419). The earlier attempt on 97c9243 hit the 1 hour background limit; its partial result (24 unit failures) did not reproduce on bc0457f.

Earlier M7 merges: M7.07 to M7.17, M7.21 (see task reports).

## Done in M4 Stuck and interaction (awaiting owner review at G4)

Gate summary: [G4 #75](https://github.com/jfvorwald/taskville/issues/75). Retro: [retros/M4.md](retros/M4.md). Lessons L-182 to L-195.

| Ticket | PR | Outcome |
| --- | --- | --- |
| M4.08 #49 session opener | #273 | [report](tasks/M4.08.md) |
| M4.05 #53 stuck visuals | #274, clip #316 | fps of stuck agents unmeasured (#268 open); [report](tasks/M4.05.md) |
| M4.02 #51 permission bridge | #275 | decision #271 defaults in force; [report](tasks/M4.02.md) |
| M4.12 #272 flaky shim test | #276 | orchestrator port probes; [report](tasks/M4.12.md) |
| M4.06 #54 quip and emote bubbles | #277 | [report](tasks/M4.06.md) |
| M4.01 #50 global attention feed | #278 | interim Back to Unsorted; [report](tasks/M4.01.md) |
| M4.03 #52 command service | #280 | known limitations in the report; [report](tasks/M4.03.md) |
| M4.09 #55 soundscape | #287 | [report](tasks/M4.09.md) |
| M4.04 #61 bridge and command wiring, installer hook | #288 | decision #284 defaults applied; [report](tasks/M4.04.md) |
| M4.07 #62 action card | #294 | [report](tasks/M4.07.md) |
| M4.16 #302 opener retry key | #304 | [report](tasks/M4.16.md) |
| M4.15 #293 hidden characters, reload reset | #305 | [report](tasks/M4.15.md) |
| M4.14 #290 header count from the global feed | #297 | [report](tasks/M4.14.md) |
| M4.13 #286 audio parking after failed loads | #299 | [report](tasks/M4.13.md) |
| M4.10 #69 permission e2e | #308 | replay 6/6; live run NOT RUN pending #289 (issue open); [report](tasks/M4.10.md) |
| M4.11 #70 security review | review on #70 | fixes in #309 (M4.17, #310); H1 rests on #198 |
| M4.17 #309 security review fixes | #310 | [report](tasks/M4.17.md) |

Wave run on main (a7d2d01): `pnpm check` 4,179 of 4,179; browser 335 of 345 with 10 load flakes (all 8 files passed alone); app e2e, permission replay and telemetry replay pass; web smoke theme switch failed twice: Settings unreachable while an agent is selected (#315, from the M5.07 sidebar composition).

## Done in M5 Crews and code feed and M6 History (awaiting owner review at G5 and G6)

Gate summaries: [G5 #76](https://github.com/jfvorwald/taskville/issues/76), [G6 #80](https://github.com/jfvorwald/taskville/issues/80). Retros: [retros/M5.md](retros/M5.md), [retros/M6.md](retros/M6.md). Lessons L-206 to L-215.

| Ticket | PR | Outcome |
| --- | --- | --- |
| M5.15 #285 feed closes every parallel call | #351 | idless frames, web consumers, closure before retention; confirming review CONFIRMED; [report](tasks/M5.15.md) |
| M5.22 #337 highlight wrapper safety | #352 | [report](tasks/M5.22.md) |
| M5.21 #334 attribution polish | #353 | [report](tasks/M5.21.md) |
| M6.09 #311 history Escape | #354 | capture phase, dialogs keep Escape; [report](tasks/M6.09.md) |
| M6.10 #312 card and header polish | #355 | three rounds on the lookup bound; follow-up #361; [report](tasks/M6.10.md) |
| M6.12 #347 checkpoint hardening | #357 | allowlisted logs, streamed batches, validated backfill; follow-up #364; [report](tasks/M6.12.md) |
| M6.07 #79 subagent run bars | #358 | debugger: mirror the domain via applyRegistration; follow-up #367; [report](tasks/M6.07.md) |
| M5.13 #175 strict attribution | #359 | [report](tasks/M5.13.md) |
| M5.26 #348 highlight test hook | #362 | [report](tasks/M5.26.md) |
| M5.04 #63 teammate envelopes | #363 | card scroll descoped to #368; privacy and occlusion fixed; [report](tasks/M5.04.md) |
| M6.05 #78 history entry from the agent panel | #326 | decision #325 scope; [report](tasks/M6.05.md) |
| M5.12 #104 OTel receiver | #370 | security review fixes (loopback-only helper, project scope, uninstall); decisions #360, #374; follow-up #369; [report](tasks/M5.12.md) |
| M5.27 #365 shim spool corruption | #371 | real stale-lock race, found from a CI failure; [report](tasks/M5.27.md) |
| M6.13 #356 checkpoint test deflake | #372 | [report](tasks/M6.13.md) |
| M5.RT #99, M6.RT #100 retros | #377 | |
| Wave fixes | #378 | three browser tests broken by intended changes; [report](tasks/WAVE-M5M6.md) |
| M5.14 #281 feed agent index | #375 (draft) | held for decision #376 |

Wave run on main a93d5a1: `pnpm check` 4,493 of 4,493; app e2e, web smoke 4, crews 5, permission replay 6, telemetry replay 7 pass; browser 906 of 912, fixed in #378 and rerun 912 of 912.

## In progress: M5 Crews and code feed and M6 History

| Ticket | PR | Outcome |
| --- | --- | --- |
| M5.01 #56, M5.03 #58, M5.05 #59, M5.06 #64, M5.07 #65, M5.16 #296 | #291, #301, #292, #307, #303, #298 | merged earlier |
| M6.01 #60, M6.02 #68, M6.03 #73 | #282, #300, #306 | merged earlier |
| M5.19 #315 Settings reachable with an agent selected (P0) | #319 | admin-merged 2026-11-02; [report](tasks/M5.19.md) |
| M5.17 #313 visible evidence, bounded cache | #320 | admin-merged; [report](tasks/M5.17.md) |
| M5.02 #57 subagent crews (incl. M5.18 #314 via child #322) | #321 | admin-merged; [report](tasks/M5.02.md) |
| M6.04 #77 back-to-live pill | #324 | lead merged main in (docs-only conflicts); decision #323 default in force; [report](tasks/M6.04.md) |
| M6.06 #74 replay fidelity | #327 | lead resolved CityRoot and overlay conflicts; panel 6582 PASS; [report](tasks/M6.06.md) |
| M6.08 #279 replay checkpoints | #330 | lazy plus eager-on-ingest checkpoints; seek worst p95 17.0 and 47.3 ms (load 10 to 12, untimed warm-up); confirming review PASS; follow-up #332; [report](tasks/M6.08.md) |
| M5.10 #67 stuck attribution for crews | #328 | roborev 6596 and 6619 fixed; confirming review PASS; follow-up #334; [report](tasks/M5.10.md) |
| M5.20 #318 flaky large-state memory test | #335 | root cause: 892 per-step ingests; batch ingest, 79 ms idle, 933 ms under 40 busy loops; panel 6640 PASS; [report](tasks/M5.20.md) |
| M5.08 #66 crew tab and family highlight | #329 | render-time highlight (B1), rig ground pan, reduced motion; confirming review PASS after two roborev panels and three fix rounds; result summary pending decision #333; follow-up #337; clip NOT RUN; [report](tasks/M5.08.md) |
| M5.23 #338 privacy: bound and gate recorded paths (P1 security) | #339 | displayPath rule in hidden cards, Files tab and panel header; rows keyed by path; panel 6653 fixed; re-review 6660 non-leak mediums deferred to #341; [report](tasks/M5.23.md) |
| M5.09 #71 code rendering, editor links, privacy mode | #331 | shiki 4.5.0 lazy (JS regex engine), text-only rendering, editor links, deny-by-default privacy; security confirmation PASS; action card under privacy is decision #336; crafted-path residual fixed in M5.23 #339; [report](tasks/M5.09.md) |
| M5.11 #72 crews e2e (replay) | #344 | 4 of 4 pass, ingest-to-panel lag 46 ms (send 51 ms); highlight seen-fail checked; roborev 6677 fixed, 6690 PASS; code review PASS; follow-up #348; [report](tasks/M5.11.md) |
| M5.25 #342 Crew tab result summary (decision #333 D1) | #346 | capped at 280 code points, hidden under privacy; REDUCER_VERSION 7; panel 6699 PASS, re-review 6713 answered (v7 never released); code review BLOCKED then CONFIRMED; [report](tasks/M5.25.md) |
| M6.11 #332 checkpoint follow-ups | #345 | boot backfill (best effort under a busy lock); seek after reboot with no warm-up worst p95 34.4 ms (lively, 50,005 events); panels 6682 fixed, 6705 PASS; code review fixed, security PASS; follow-up #347; [report](tasks/M6.11.md) |
| M5.24 #341 privacy group caps and search hit names | #343 | cap 32 plus exact "and N more"; unloaded searches reported as searches; per-window output budget (debugger round after a lifetime ledger starved the tail); panels 6674 and 6694 fixed, post-commit 6683 and 6691 fixed; confirming review CONFIRMED; [report](tasks/M5.24.md) |

- Draft: M6.05 #78 (PR #326), required panel 6555 failed on a valid attribution finding; owner decision #325 limits it to producers with explicit task IDs.
- Not started: M5.04 #63, M5.12 #104, M5.13 #175, M6.07 #79, M6.09 #311, M6.10 #312, M5.14 #281, M5.15 #285; follow-ups #334, #337, #347 (M6.12), #348 (M5.26); retros #99, #100; gates #76, #80.
- Flakes this session (load average 25 to 48 from parallel workers and roborev): engine `checkpoints.test.ts` "state at many positions equals a full replay" (5 s timeout, 3 times, passes alone); web `test/wiring/start.test.ts` (twice). The M6.11 timing pins were made baseline-relative.
- Performance: #268 (web budget) stays open; lively-day seeks now meet 300 ms with checkpoints (#279), existing logs need the boot backfill in #332.
- Workers this session: Claude Agent-tool specialists (test-writer and implementer at definition defaults, Sonnet; code-reviewer, security-reviewer and debugger at their defaults), in lead-made worktrees under `.worktrees/`. Confirming reviews after the two-panel roborev cap were independent code-reviewer and security-reviewer passes.

## Done in wave 2 (M3 Live city)

Gate summary: [G3 #48](https://github.com/jfvorwald/taskville/issues/48). Retro: [retros/M3.md](retros/M3.md). Lessons L-118 to L-181. Merged as a chain of merge-commit PRs (lead/m3 merge chain; no force pushes).

| Ticket | PR | Outcome |
| --- | --- | --- |
| M3.01 #26 web scaffold, engine static hosting, pairing page | #229 | [report](tasks/M3.01.md) |
| M3.02 #30 client data layer | #238 | sync abort race fixed in M3.23; [report](tasks/M3.02.md) |
| M3.03 #31 overlay host and anchors | #239 | [report](tasks/M3.03.md) |
| M3.04 #32 city layout and buildings | #240 | instanced meshes on theme switch fixed in M3.24; [report](tasks/M3.04.md) |
| M3.05 #33 block agents | #241 | [report](tasks/M3.05.md) |
| M3.07 #37 theme system and cyberpunk | #242 | [report](tasks/M3.07.md) |
| M3.06 #36 navigation state machine | #243 | [report](tasks/M3.06.md) |
| M3.18 #232 navigator queue flag | #244 | [report](tasks/M3.18.md) |
| M3.11 #38 camera, selection, glow, fade | #245 | [report](tasks/M3.11.md) |
| M3.12 #44 day and night lighting | #246 | [report](tasks/M3.12.md) |
| M3.15 #39 settings panel | #247 | [report](tasks/M3.15.md) |
| M3.08 #41, M3.09 #42, M3.10 #43 themes | #248, #249, #250 | reports [08](tasks/M3.08.md), [09](tasks/M3.09.md), [10](tasks/M3.10.md) |
| M3.17 #230 cross-ticket wiring | #251 | no task report |
| lead: @axe-core/playwright | #252 | dependency for M3.14 |
| lead: e2e one engine per spec | #255 | harness |
| M3.13 #45 celebrations | #253 | [report](tasks/M3.13.md) |
| M3.14 #46 accessibility and comfort | #254 | [report](tasks/M3.14.md) |
| M3.20 #234 emissive level | #259 | [report](tasks/M3.20.md) |
| M3.22 #237 reduced motion wiring | #260 | [report](tasks/M3.22.md) |
| M3.19 #233 test hooks behind a build flag | #261 | [report](tasks/M3.19.md) |
| M3.21 #235 token contrast | #262 | [report](tasks/M3.21.md) |
| M3.23 #256 data and overlay review fixes | #264 | [report](tasks/M3.23.md) |
| M3.25 #258 settings and wiring review fixes | #265 | [report](tasks/M3.25.md) |
| M3.24 #257 city rendering review fixes | #266 | [report](tasks/M3.24.md) |
| M3.26 #263 flaky browser tests | #267 | [report](tasks/M3.26.md) |
| M3.16 #47 performance budget and smoke | #269 | below budget, #268; [report](tasks/M3.16.md) |

## Done in wave 2 (M2)

Gate summary: [G2 #40](https://github.com/jfvorwald/taskville/issues/40). Retro: [retros/M2.md](retros/M2.md). Lessons L-45 to L-117.

| Ticket | PR | Outcome |
| --- | --- | --- |
| M2.01 #20 hook shim with spool | #186 | fixed or answered; [report](tasks/M2.01.md) |
| M2.02 #21 source endpoint | #179, #181 | [report](tasks/M2.02.md) |
| M2.03 #22 adapter: sessions, tools, notifications | #182 | [report](tasks/M2.03.md) |
| M2.04 #23 adapter: subagents and teams | #180 | [report](tasks/M2.04.md) |
| M2.06 #27 evidence store | #189 | [report](tasks/M2.06.md) |
| M2.07 #28 spool ingest, late semantics | #191, #196 | [report](tasks/M2.07.md) |
| M2.08 #29 install and uninstall | #195 | [report](tasks/M2.08.md) |
| M2.09 #25 live Git watcher | #192 | [report](tasks/M2.09.md) |
| M2.10 #34 real-session e2e | #208 | replay 7/7, 0 todo; [report](tasks/M2.10.md) |
| M2.11 #35 security review | #205; fixes #218, #219, #220 | 3 medium fixed; F4 #214 and F5 #215 retained; [report](tasks/M2.11.md) |
| M2.12 #173 pairing link, persisted pairings | #199 | [report](tasks/M2.12.md) |
| M2.13 #183 reducer rules for real sessions | #197 | [report](tasks/M2.13.md) |
| M2.14 #185 redactor GitHub tokens | #188 | [report](tasks/M2.14.md) |
| M2.15 #143 attention ordering | #201 | [report](tasks/M2.15.md) |
| M2.16 #167 bounded projection state | #204 | [report](tasks/M2.16.md) |
| M2.17 #194 redactor nested values | #200 | [report](tasks/M2.17.md) |
| M2.18 #166 projection cache, SQLite limits | #203 | SC-006 still MISSED; [report](tasks/M2.18.md) |
| M2.19 #207 CLI retired counts | #221 | [report](tasks/M2.19.md) |
| M2.20 #209 crew mapper team task | #217 | 8-hex scope trade-off accepted; [report](tasks/M2.20.md) |
| M2.21 #210 Git lazy fetch (F1) | #218 | [report](tasks/M2.21.md) |
| M2.22 #211 redaction gaps (F2) | #219 | 4 crafted gaps pre-existing on main: #222 (decision #223 closed on default); [report](tasks/M2.22.md) |
| M2.23 #212 private home (F3) | #220 | [report](tasks/M2.23.md) |
| M2.RT #96 retro | #224 | [report](tasks/M2.RT.md) |

Wave verification on main 44f5af1 with no workers running: `pnpm check` 94 files, 2,275 tests; real-session replay 7/7; `pnpm perf:unit` 14; SC-004 and SC-005 PASS (see Measurements). Flake F-2 (M2.10 replay under load). Recovery audit: [RECOVERY-2026-10-31](tasks/RECOVERY-2026-10-31.md).

Workers this session (all stopped after handoff, branches frozen, worktrees kept): Claude Sonnet 5.5 medium for M2.20, M2.10 completion, M2.19; Sonnet 5.5 high for M2.21, M2.22, M2.23; Haiku 5.5 low for the lessons copy. The live usage display could not be read from the lead session; work ended well inside the provisional 19:50 EDT cutoff.

## Remaining decisions

Answered 2026-11-03 (defaults applied): #333 (result summary follow-up #342, merged), #336 (action card keeps the exact input under Hide code; documented in tasks/M5.09.md), #198 (accept and document; residual restated at G5), #289 (live permission e2e stays NOT RUN; replay only).

Open owner decision issues: #178, #190, #198. Defaults remain in force; none blocks M3. Closed on the owner's "accept defaults" on 2026-10-31 19:02 EDT: #174, #176 (D2 applied: constitution 1.3.0 allows roadmap tickets with explicit contracts per milestone; M3 Constitution Check runs in its retro), #184, #187, #202, #206. Earlier: #213 (CLI token keeps root registration; residual risk in the G2 summary) and #223 (#219 merged; targeted linear rules, #222 after G2).

SC-006 remains MISSED (valid figure 39.7%, not a quiet machine; 28.7% and M2.16's overlap invalid). The 1x eight-hour run remains M7 work.

## Done in wave 1 (M1)

| Ticket | PR | roborev | Checks |
| --- | --- | --- | --- |
| [#95](https://github.com/jfvorwald/taskville/issues/95) M1.RT Retrospective and lessons | [#171](https://github.com/jfvorwald/taskville/pull/171) | job 5020 pass, no findings | `pnpm retro M1` (written sections preserved on re-run); `pnpm check` 1287 tests ([retro](retros/M1.md), [report](tasks/M1.RT.md)) |
| [#103](https://github.com/jfvorwald/taskville/issues/103) M1.21 Performance and soak checks | [#169](https://github.com/jfvorwald/taskville/pull/169) | 5005: 3 medium fixed; re-review 5011: 1 medium fixed; post-commit 5007: 1 medium fixed | SC-004 and SC-005 pass; SC-006 MISS filed as #166 ([report](tasks/M1.21.md)) |
| [#14](https://github.com/jfvorwald/taskville/issues/14) M1.15 fix: demo parsers reject non-finite values | [#159](https://github.com/jfvorwald/taskville/pull/159) | 4979 pass, no findings | demo 97, CLI 60, `pnpm check` 1278 tests on main ([report](tasks/M1.15-fix.md)) |
| [#18](https://github.com/jfvorwald/taskville/issues/18) M1.16 CLI demo commands | [#156](https://github.com/jfvorwald/taskville/pull/156) | 4957: 1 medium fixed; re-review 4962: 1 high, 1 medium fixed; post-commit 4964 pass | CLI 60 tests incl. `demo start` against a real `serve`; `pnpm check` 1203 tests on main ([report](tasks/M1.16.md)) |
| [#16](https://github.com/jfvorwald/taskville/issues/16) M1.14 CLI: serve, status, events, requests | [#153](https://github.com/jfvorwald/taskville/pull/153) | 4918: 2 high, 1 medium fixed; re-review 4924: 1 medium fixed; post-commit 4931: 1 medium fixed | CLI 39 tests incl. quickstart goldens, engine 266, `pnpm check` 1182 tests on main; first CI run failed on the merge ref, fixed ([report](tasks/M1.14.md)) |
| [#17](https://github.com/jfvorwald/taskville/issues/17) M1.18 security fixes F4, F6 (pairing code TTL, opener values) | [#164](https://github.com/jfvorwald/taskville/pull/164) | 4990: 1 medium answered with evidence; re-review 4995 pass | engine and CLI 343 tests, `pnpm check` 1287 tests on main ([report](tasks/M1.18-F4.md)) |
| [#17](https://github.com/jfvorwald/taskville/issues/17) M1.18 security fix F3 (redaction gaps) | [#158](https://github.com/jfvorwald/taskville/pull/158) | 4935: 2 high; re-review 4945: 3 high; post-commit 4950, 4958, 4965: 7 high; all fixed test-first; 4970 pass | adapters 213 tests, 41 adversarial inputs within 30 ms; `pnpm check` 1273 tests on main ([report](tasks/M1.18-F3.md)) |
| [#17](https://github.com/jfvorwald/taskville/issues/17) M1.18 security fixes F1, F2, F5 | [#152](https://github.com/jfvorwald/taskville/pull/152) | 4930 pass, no findings | engine 253 tests, `pnpm check` 1123 tests on main; a mutation per fix ([report](tasks/M1.18-F1.md)) |
| [#15](https://github.com/jfvorwald/taskville/issues/15) M1.13 Snapshots and resumable SSE streams | [#149](https://github.com/jfvorwald/taskville/pull/149) | 4903 pass; re-review 4909 pass; post-commit 4899 (1 high, 1 medium) and 4906 (1 medium) fixed | engine 245 tests (31 stream) incl. crash-resume, 100 disconnect cycles, slow consumer; `pnpm check` 1115 tests on main ([report](tasks/M1.13.md)) |
| [#14](https://github.com/jfvorwald/taskville/issues/14) M1.15 Seeded six-agent demo producer | [#146](https://github.com/jfvorwald/taskville/pull/146) | 4876: 4 medium fixed; re-review 4882: 2 medium fixed; post-commit 4886 pass | demo 92 tests incl. US3-2 over 20 seeds; `pnpm check` 1084 tests on main ([report](tasks/M1.15.md)) |
| [#13](https://github.com/jfvorwald/taskville/issues/13) M1.12 Ingest pipeline | [#145](https://github.com/jfvorwald/taskville/pull/145) | 4872 and post-commit: 2 medium, several low fixed; re-review 4885 pass (1 low fixed) | engine 214 tests (41 ingest) incl. golden fixtures, concurrency; `pnpm check` 993 tests on main; mutation checks ([report](tasks/M1.12.md)) |
| [#9](https://github.com/jfvorwald/taskville/issues/9) M1.07 Domain reducer and composition with M1.08 | [#139](https://github.com/jfvorwald/taskville/pull/139) | 4818: 5 medium fixed; re-review 4831: 3 fixed, 1 answered; 4838 (third raise of one finding) routed to #138; post-commit 4861 pass | domain 203 tests, `pnpm check` 952 tests on main; fixture replay snapshots ([report](tasks/M1.07.md)) |
| [#94](https://github.com/jfvorwald/taskville/issues/94) M1.19 Retro tooling: milestone report generator | [#141](https://github.com/jfvorwald/taskville/pull/141) | 4844: 4 medium fixed; re-review 4851: 1 high, 1 medium fixed; post-commit 4852: 1 high, 1 medium fixed; 4853 pass | retro 109 tests incl. golden report and Mermaid validation; `pnpm check` 877 tests ([report](tasks/M1.19.md)) |
| [#10](https://github.com/jfvorwald/taskville/issues/10) M1.08 Domain attention, requests, and commands | [#137](https://github.com/jfvorwald/taskville/pull/137) | job 4827: 1 medium fixed; re-review 4836 pass | domain 128 tests, `pnpm check` 768 tests on main; mutation check per security rule ([report](tasks/M1.08.md)) |
| [#11](https://github.com/jfvorwald/taskville/issues/11) M1.09 Engine storage: SQLite event log and projections | [#134](https://github.com/jfvorwald/taskville/pull/134) | job 4815 pass, no findings | engine 173 tests (43 storage), `pnpm check` 703 tests on main; mutation check per safeguard ([report](tasks/M1.09.md)) |
| [#12](https://github.com/jfvorwald/taskville/issues/12) M1.17 Event fixtures and golden tests | [#130](https://github.com/jfvorwald/taskville/pull/130) | job 4797 pass, no findings | protocol 322 tests incl. golden fixtures and a mutation check; `pnpm check` 660 tests on main ([report](tasks/M1.17.md)) |
| [#8](https://github.com/jfvorwald/taskville/issues/8) M1.11 Config file and Taskville home | [#128](https://github.com/jfvorwald/taskville/pull/128) | 4776: symlinked-home chmod fixed; final 4781 pass | engine 130 tests, `pnpm check` 635 tests on main, CI pass; mutation checks on opener and file modes ([report](tasks/M1.11.md)) |
| [#24](https://github.com/jfvorwald/taskville/issues/24) M1.20 Secret redaction module | [#127](https://github.com/jfvorwald/taskville/pull/127) | 4740: 2 high, 1 medium fixed; re-review 4752: 3 new high fixed; post-commit 4763: 2 high regressions fixed; final post-commit 4783 pass (no third panel, per rule) | adapters 143 tests, `pnpm check` 592 tests on main, CI pass ([report](tasks/M1.20.md)) |
| [#6](https://github.com/jfvorwald/taskville/issues/6) M1.06 Canonical JSON and state hashing | [#124](https://github.com/jfvorwald/taskville/pull/124) | job 4767 pass, no findings | domain 63 tests incl. NIST vectors and isolated-context parity; `pnpm check` 450 tests on main ([report](tasks/M1.06.md)) |
| [#5](https://github.com/jfvorwald/taskville/issues/5) M1.05 Protocol v1 schemas | [#123](https://github.com/jfvorwald/taskville/pull/123) | job 4744 pass; re-review after rebase 4762: 1 medium, 1 low fixed (confirmed by 4769) | protocol 296 tests, `pnpm check` 388 tests, CI pass ([report](tasks/M1.05.md)) |
| [#7](https://github.com/jfvorwald/taskville/issues/7) M1.10 Engine HTTP core, auth, pairing | [#119](https://github.com/jfvorwald/taskville/pull/119) | jobs 4701/4704 and 4724 findings fixed; final 4733 pass | engine 87 tests, `pnpm check` 92 tests, CI pass; mutation check per security rule ([report](tasks/M1.10.md)) |
| [#4](https://github.com/jfvorwald/taskville/issues/4) M1.04 Spike S-2 crews attribution | [#118](https://github.com/jfvorwald/taskville/pull/118) | job 4720: 1 high fixed; re-review 4728 pass (2 low fixed) | `pnpm check` pass; fixtures parse; redaction grep clean; [findings](spikes/S-2-crews.md), [report](tasks/M1.04.md) |
| [#3](https://github.com/jfvorwald/taskville/issues/3) M1.03 Spike S-1 permission hook | [#111](https://github.com/jfvorwald/taskville/pull/111) | job 4680: 1 high, 2 medium fixed; re-review 4694: fixed or answered with evidence; background 4707 pass | `pnpm check` pass; fixture redaction grep clean; [findings](spikes/S-1-permission-bridge.md), [report](tasks/M1.03.md) |
| [#1](https://github.com/jfvorwald/taskville/issues/1) M1.01 Align spec 001 with architecture | [#112](https://github.com/jfvorwald/taskville/pull/112) | job 4675: 2 high fixed; re-review 4684: 1 medium fixed; background reviews of fix commits pass | Done-when grep passes; side-by-side table in [report](tasks/M1.01.md); `pnpm check` 6/6 |
| [#2](https://github.com/jfvorwald/taskville/issues/2) M1.02 Scaffold workspace, quality gate, CI | [#108](https://github.com/jfvorwald/taskville/pull/108) | pass, job 4668, no findings | `pnpm check` 6/6 locally, on a clean clone and in CI ([report](tasks/M1.02.md)) |

## Waiting on the owner

Open decision tickets: [label `waiting:user`](https://github.com/jfvorwald/taskville/issues?q=is%3Aopen+label%3Awaiting%3Auser).

- G4 [#75](https://github.com/jfvorwald/taskville/issues/75): the M4 gate review.
- [#323](https://github.com/jfvorwald/taskville/issues/323): live chime while browsing history (M6.04); architecture default implemented.
- [#333](https://github.com/jfvorwald/taskville/issues/333): source of a finished subagent's result summary (M5.08); rows show "not reported" meanwhile.
- [#336](https://github.com/jfvorwald/taskville/issues/336): whether Hide code also hides the action card's request input (M5.09); default keeps the exact input visible.
- [#198](https://github.com/jfvorwald/taskville/issues/198): sessions not minted by the run the human started can now approve prompts (M4.11 H1); default accept and document in force.
- [#289](https://github.com/jfvorwald/taskville/issues/289): live permission e2e writes `~/.claude.json`; NOT RUN meanwhile.
- [#284](https://github.com/jfvorwald/taskville/issues/284): bridge hook port-squatting residual; defaults applied.
- [#271](https://github.com/jfvorwald/taskville/issues/271): permission request fall-through stays open and unanswerable (default in force).
- [#236](https://github.com/jfvorwald/taskville/issues/236): theme mockup fidelity (defaults block nothing).
- [#178](https://github.com/jfvorwald/taskville/issues/178), [#190](https://github.com/jfvorwald/taskville/issues/190), [#198](https://github.com/jfvorwald/taskville/issues/198): engine, protocol and installer decisions on their defaults.

Items there are blocking only if the ticket says so; everything else proceeds on its stated default.

## Measurements

| What | Value | Command | Ticket |
| --- | --- | --- | --- |
| Web city, six demo agents moving / idle (M3.16) | 33.5 fps (target 60, MISS) / 21.0 fps (target 20); idle browser CPU 11.3% of one core (target under 5%, MISS) | `node tests/e2e/web/measure.ts --headed` on main 4490436 code, real GPU, no workers (a roborev job running) | #47, #268 |
| `.claude/check.sh` wall time, clean clone | 0.72 s | `time ./.claude/check.sh` (macOS, Node 26.8.2, pnpm 12.4.2) | #2 |
| Redaction, adversarial 100,000-char inputs | at most 27 ms each alone (23 inputs); up to 285 ms under parallel `pnpm check` | adapters test suite | #24 |
| `pnpm check` wall time (36 files, 768 tests) | 8.1 s | `time pnpm check` (macOS, Node 26.8.2) | #10 |
| Live `pnpm retro M1` | 7.2 s | `time pnpm retro M1` | #94 |
| `demo run --seed 42 --duration 2h --offline` (quickstart section 4) | same hash twice, 0.24 s | by hand, Node 26.8.2 | #18 |
| Offline 8-hour calm demo run | 127 ms | demo test suite (Node 26.8.2) | #14 |
| SC-004 batch over HTTP to real `serve`, M2 wave | p50 92.8 ms, max 99.5 ms (5 runs): PASS | `pnpm perf batch` on main 44f5af1, no workers running (Apple M1, Node 26.8.2) | #96 |
| SC-005 ingest to SSE viewer, M2 wave | idle max 12.2 ms, with demo max 10.2 ms (1,000 probes each): PASS | `pnpm perf latency` on main 44f5af1 | #96 |
| SC-006 calm soak after #203 | 39.7% MISS (98.9 to 138.2 MiB); 28.7% rerun invalid (overlapped another soak) | `pnpm perf soak` | #166, #206 |
| Real-session replay | 7 pass, 0 todo (19.5 s) | `node --test tests/e2e/claude-code-telemetry/` | #34 |
| SC-004 batch over HTTP to real `serve` | median 155.8 ms, max 205.4 ms (5 runs); target under 1 s: PASS | `pnpm perf batch` (Apple M1, 16 GiB, Node 26.8.2) | #103 |
| SC-005 ingest to SSE viewer | idle median 1.7 / p95 4.0 / max 15.1 ms; with demo median 2.2 / p95 6.1 / max 44.9 ms (1,000 probes each); target under 250 ms: PASS | `pnpm perf latency` | #103 |
| SC-006 RSS growth hour 1 to 8, calm demo at 480x | 14.1%, rerun alone 26.6%; target under 10%: MISS (#166); heap after GC flat 16.6 to 16.7 MiB (diagnostic, not committed) | `pnpm perf soak` | #103 |
| Ingest a 1,000-event batch (SC-004) | median 63.0 ms over 5 runs (56.9 to 88.0 ms), about 15,900 events/s | `pnpm --filter @taskville/engine run bench:ingest` (macOS, Node 26.8.2); reported, not gated | #13 |
| Replay 10,012 events / hash result | 51 ms / 5.9 ms (one run) | throwaway script, Node 26.8.2 | #9 |
| Hash a 759,588-byte state | about 9.6 ms (mean of 20 runs) | one-off script, not committed (Node 26.8.2) | #6 |
| Notification `permission_prompt` delay after PermissionRequest | 6.011 to 6.016 s (3 runs) | spike server log, Claude Code 2.1.312 | #3 |
| Terminal No to hook connection close | 15 ms (1 run) | spike server log | #3 |

Targets in the spec are not measurements until a ticket records them here with the command that produced them.

## Known follow-ups

- [#166](https://github.com/jfvorwald/taskville/issues/166) SC-006 RSS miss; [#167](https://github.com/jfvorwald/taskville/issues/167) projection state grows without bound. Not on the G1 list; raised for the owner to schedule.
- Quickstart run by hand on main on 2026-10-31: all steps behave as specified; two stale expectations corrected (L-42).

- Security review #17: all six findings fixed and merged (#152, #158, #164); #17 closed. M4's command service must catch `OpenerValueError` from `renderOpener`. No exchange attempt limit (the code is 256-bit, valid 10 minutes).

- M1.18 F3 accepted false positives: `docker run -u 1000:1000` masks the group, `rsync -u host:/srv` masks the path, a curl line with a Digest header is masked to its end (#160 D2).

- M1.14: `POST /v1/projects` lives in `apps/engine/src/projects/` (CLI token, `projects` scope; decision #110 default). Pairings stay in memory (#113 open). Usage errors exit 1 (cli.md names no code); oversized lines are rejected as `event_too_large` by line number. NOT RUN: Windows; a pairing round trip from a real browser.
- CI failures: F-CI-1, PR #153's first run (merge ref after #152 changed `bootEngine`), fixed in the PR.

- M1.18 F5 residual: a client that stalls before catching up on the backlog is not cut off (memory bounded, sockets capped at 64, no write timeout in that phase). `bootEngine` now requires `pairing`. NOT RUN: real file-descriptor exhaustion.

- Security review #17: F3 (redaction misses `Authorization: Token` and `curl -u`) is rated medium as the redactor is heuristic; `.roborev.toml` would rate a broken masking invariant high. Fixed before G1 either way. The reviewer recommends memory-only pairings for #113. Reviewer NOT RUN: engine tests and probe scripts (read-only shell); each fix PR reproduces its finding with a failing test.

- M1.13: `resnapshot` with `reducer_rebuilt` is never sent (rebuilds run only at boot). `apps/engine/src/http/errors.ts` gained `unknown_project`. NOT RUN: a real browser client (Node `fetch` streaming stands in).

- M1.15: demo needs-you moments are telemetry-only requests ("Open session" only, never Allow), since only `taskville:bridge` requests are answerable. Offline hashes are not comparable to engine-run hashes (the engine assigns event IDs and receive times). NOT RUN: posting to a real engine and wall-clock pacing at 1x (both land with #18).

- M1.12: control-character stripping keeps tab and line feed (events.md only says "stripped"); producer-set `late: true` is passed through (default); `POST /v1/projects` left to #16.

- [#143](https://github.com/jfvorwald/taskville/issues/143): the attention reducer orders requests with `Date.parse`, which feeds `stateHash`; switch to `compareTimestamps`. Not on the G1 list; raised for the owner to schedule.

- M1.19: NOT RUN: rendering through real Mermaid (a strict local validator is used) and flake counting on real data (none yet). Re-recording the snapshot needs `biome check --write` on it.

- M1.08: requests and commands are never pruned from state; the soak check (#103) should watch it. Closure edge case: a parallel tool call's `PostToolUse` in the same session closes a pending prompt as `answered_elsewhere` (#135 D2). Test envelope builders duplicated across attention and reducer tests (cleanup after #9).

- M1.09: the `pairings` table and `SqlitePairingRecords` exist but are not wired (decision #113). `serve` (#16) boot order: `openStorage`, `ensureUnsortedProject`, `rebuildStaleProjections(storage, reducer)`, listen. Ingest (#13) passes masked, untruncated fields to `clientContentHash`.

- M1.17: expected reducer snapshots deferred to #9 (no contract defines them yet); a non-JSON line is expected as `invalid_envelope` (events.md names no code); the reference model checks producer policy before `unknown_project`, an order the fixtures do not pin.

- M1.11: default port 4807; config projects registered at start (decision #110 default); POSIX-only file modes (Windows NOT RUN).

- Flakes: F-1 (M1.20 timing bound under parallel load, fixed by raising the bound; L-19).
- M1.20 for ingest (#13): strip control characters before redacting so spans match stored text; the 280-character cut can split a marker (the UI must not assume whole markers). Accepted false negative: unquoted letters-only `password: value`; accepted false positive: upper-case `*_KEY` names always masked.

- M1.06: `stateHash` format is `<reducerVersion>:<hex>` (the `:` separator is a choice; R-7 only says prefixed). The domain import scan covers imports only; #9 extends it to clock, randomness and host globals.

- M1.05: engine `http/errors.ts`, `/health` and pairing bodies duplicate shapes now in `@taskville/protocol`; the engine should import them (candidate follow-up ticket). Ingest (#13) decides whether the batch route forces `late: false`. data-model.md's agent kind list lacks `unknown` (the protocol follows ARCHITECTURE.md 6). If G1 keeps the S-2 heuristics, M2 needs a protocol flag such as `parentHeuristic`.

- M1.10: pairing sessions are stored behind an interface, in memory until M1.09 (#11) backs it with the `pairings` table; `/health` reports `db`, `walMode`, `version` once `serve` (#16) passes them in. Pairing codes are 256-bit (contract says 128-bit; stronger).

- S-2 NOT RUN: TaskCreated/TaskCompleted (task tools unavailable in 2.1.312), Elicitation, StopFailure, PermissionDenied, and a recorded payload from a user-settings hook fired by a teammate (steps for the owner in the findings doc).
- Spike sessions added folder-trust entries to `~/.claude.json` and fired user-level hooks once (L-11); owner to decide whether to clean them.

- #12 (M1.17): quickstart now expects `invalid.jsonl` to include an `unknown_project` line.
- Spec 001 defaults where the architecture gives none: silent-trouble threshold 10 min, `inputPreview` 2,000 chars, input reason 4,000 chars before truncation, custom `--pace` syntax (see [M1.01 report](tasks/M1.01.md)).

- Nothing yet enforces that `packages/protocol`, `domain` and `adapters` import no Node built-ins (one shared tsconfig with `types: ["node"]`). Owning tickets (#5, #6, #24) add a package-local test for it.
- Packages still carry M1.02 placeholder tests; owning tickets remove them when real tests land.

## Next

2026-11-04: stopped at G5 #76 and G6 #80 for owner review. After the owner answers #376, #374 and #360, the open follow-ups are #361, #364, #367, #368, #369, #373, then M7 (only with the owner's authorization).

2026-11-04 carry-over: M5.11, M5.24, M5.25 and M6.11 are merged. Next M5/M6 batch, disjoint Owns: M5.15 #285 and M5.14 #281 (engine feed, run in order, same paths), M6.09 #311 (history Escape), M5.21 #334 (crew attention), M5.22 #337 then M5.26 #348 (crew highlight), M6.12 #347 (checkpoint hardening). Then M5.04 #63, M5.13 #175, M6.07 #79, M6.10 #312, M5.12 #104, the M6.05 #78 draft (decision #325 scope), the M5 and M6 wave runs, retros #99 and #100, and the G5 #76 and G6 #80 summaries.

M4 to its wave run, retro and the G4 summary on #75 (left open for owner review), then M5 and M6 under the same authorization. Still to schedule: #268 (web performance), #236 (theme fidelity), and the post-G3 follow-ups #214, #215, #222 and the browser-test follow-ups in the M3.26 report. The next milestone runs in T3 Code with Claude subagents as the orchestration experiment's comparison run (#231); M3's baseline snapshot is linked from the G3 summary.
