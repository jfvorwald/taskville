# Lessons learned

A running log, newest first. Anyone working on Taskville adds an entry when something surprises them: a wrong assumption, a failed approach, a flaky test, a review finding worth remembering, a tool quirk. Milestone retros in [retros/](retros/) summarize and link these.

Rules:

- One entry per lesson. Keep it short and specific enough that someone else would act differently next time.
- Never delete an entry. If a lesson turns out wrong, add a new entry that supersedes it and link back.
- Every entry has an **Action**: a change already made (link it), a ticket (link it), or "none, awareness only".

Entry format:

```markdown
### L-<number>: <one-line lesson>
- **Date:** YYYY-MM-DD · **Milestone:** M<n> · **Ticket:** #<issue> · **Recorded by:** <agent or person>
- **What happened:** <one or two sentences>
- **Lesson:** <what to do differently>
- **Action:** <link to change or ticket, or "none, awareness only">
```

## Entries

### L-354. When a computer is slow, look at its memory before its processor
- **Date** 2026-12-30 · **Milestone** M13 · **Ticket** #835 · **Recorded by** lead
- **What happened** Browser tests failed with timeouts and the load stood at 77. Too many runs at once looked like the reason. It was half of it: `/tmp` lives in memory here and held 15 GB of old files, so little was left.
- **Lesson** Read `free -m` and `/proc/pressure/memory` first. A load figure does not say what is short.
- **Action** none in the code. The owner is asked about the old files.

### L-353. A pinned version needs somebody who looks
- **Date** 2026-12-30 · **Milestone** M13 · **Ticket** #835 · **Recorded by** lead
- **What happened** The Node packed with the desktop app was pinned by hand. It had missed three security releases and a critical notice, days before it was to be published. The security review could not see it, since it may not use the network.
- **Lesson** Look at Node's notices and at `pnpm audit --prod` before every build that is published, and say in a review's brief who does that part.
- **Action** #838.

### L-352. Ask the program what is switched on, not only its command line
- **Date** 2026-12-30 · **Milestone** M13 · **Ticket** #834 · **Recorded by** lead
- **What happened** The packed app refused `--no-sandbox`, and ran without its sandbox all the same: once for an environment variable that Electron turns into that switch, once for a space before the switch, which Chromium drops.
- **Lesson** A list of refused words reads the words its own way. Ask the program behind it for the result.
- **Action** #836.

### L-351. Slow the other side down, and run everything that way
- **Date** 2026-12-30 · **Milestone** M13 · **Ticket** #826 · **Recorded by** lead
- **What happened** A browser test looked for the keyboard one frame before the app gave it back, and failed once on GitHub. Reading the test showed a likely cause, not a proven one.
- **Lesson** Hold back the one thing a test may not be waiting for. The old failure must come on the same line. Then run every test with it held back, to find the others.
- **Action** With that frame 400 ms late, one of 2,425 browser tests failed, and it now waits (#826).

### L-350. A comparison needs a run that fails
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #823 · **Recorded by** lead
- **What happened** A test hung once in about a hundred rounds. My first loop to prove the repair ran 420 starts without a hang, and as many without the repair, also without a hang: it had left out the step that comes before the hang.
- **Lesson** Run the old code in the same loop, at the same time. Only a loop in which the old code fails says something about the new.
- **Action** Both ran side by side: 2 of 234 starts hung before, 0 of 244 after (#823).

### L-349. Two measurements that are compared are taken in turns
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #820 · **Recorded by** lead
- **What happened** A test compared the time for a long line with the time for a short one, to be right on any computer. It measured five long ones and then five short ones. A Mac that was slow only for the first part failed it with a ratio of 12.5 instead of about four.
- **Lesson** Take the two in turns and use the best of each: otherwise the test compares two moments of the computer.
- **Action** Done in `packages/adapters/test/context.test.ts` (#820).

### L-348. A limit belongs in the one place that everything goes through
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #779 · **Recorded by** lead
- **What happened** The app was to load a lost city again at most three times within a minute. I counted in each of the ways that lead to a load. Three reviews in a row found one more way without the count.
- **Lesson** After the second hole in the same rule, stop closing holes: move the rule to the one function that all ways go through (as L-261 says of rules in general).
- **Action** The count is in `loadOnce` (#779).

### L-347. When one test runs out of time, look at how close the passing ones run
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #813 · **Recorded by** lead
- **What happened** `main` failed after #805 on two of three Intel Mac shares, an hour after the same code had passed there. Four tests needed 26.5 s of 30 s, or 52 s of 60 s, on a good day. Their longer limit had been given to Windows only, when Windows was the slowest machine. Five more ran almost as close.
- **Lesson** A limit is there to end a test that hangs. Give it three times the longest time seen on the slowest machine, on every system, and look at the times of the passing tests when a new kind of machine joins.
- **Action** Done for every test that ran close (#813).

### L-346. A wait that runs out has to say which processes still live
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #779 · **Recorded by** lead
- **What happened** Twice in some hundred runs the desktop app stood at "Starting Taskville" for good. The page "gave no answer", which I read as a page that hangs, and looked for a wait without a limit. A longer repeat that also printed each window's process showed that there was none: it had died, and the app had never asked to be told.
- **Lesson** An app of several processes has to handle the death of each. A test's report on a wait that ran out names the processes that still live, not only what the window last showed.
- **Action** The app opens the window again when its process dies, tested by killing it at each moment that matters (#779).

### L-345. A stand-in cannot say what the real program does with its path
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #718 · **Recorded by** lead
- **What happened** On Ubuntu the packed app asked for two `sudo` commands, and then still did not start where its folder's path had a space: Chromium takes the path of its sandbox helper apart at spaces. The start script's tests had used such folders all along, with a stand-in for the app. The proof on GitHub's Ubuntu found it once it worked in such a folder.
- **Lesson** Try the real program in a folder with a space and letters outside ASCII, on every system it is for. And let a proof give the program's own last words, not only "timed out".
- **Action** The start script says to move the folder, and the proof shows that sentence (#718).

### L-344. Do not read a command to run out of text that was printed for a person
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #809 · **Recorded by** lead
- **What happened** The app was to show one line of what `taskville init` had printed as the line to run. That text also holds names from a folder that may come from anybody, and one of them could look like such a line.
- **Lesson** Make the line where it is shown, from the same function, and look only whether it was printed.
- **Action** `claudeStart` makes it for both (#809).

### L-343. Say what is recorded, not which thing it probably belongs to
- **Date** 2026-12-29 · **Milestone** M11 · **Ticket** #790 · **Recorded by** lead
- **What happened** After an answer the request card named what came of it, by looking for the call that the request was about. In three rounds of review it could each time be made to name another command.
- **Lesson** Where nothing ties two records together, no rule of thumb is good enough for a sentence about them. Take the guess out and say only what is known.
- **Action** The card says that the agent has finished a step, its turn or its session since, and nothing about the command (#790).

### L-342. Two places that work out the same choice drift apart
- **Date** 2026-12-29 · **Milestone** M11 · **Ticket** #790 · **Recorded by** lead
- **What happened** The panel chose which request to show, and the city worked out again which card to mark. With a note being typed, or Codex requests set aside, they marked and showed different ones.
- **Lesson** Let the one that decides say what it decided, and let the others ask it.
- **Action** `shownRequest` holds it for both (#790).

### L-341. Mending a folder by its path opens a gap, refusing it does not
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #773 · **Recorded by** lead
- **What happened** On a Mac, Taskville took a wrong access list off its folder by itself. Between the look and the repair somebody else could put another folder in its place, and each review found a new way.
- **Lesson** Where a check fails on something that others may reach, say so with the command that mends it, and stop. Repair only what this very run has made.
- **Action** Nothing changes an access list any more (#773).

### L-340. A changed rule breaks the tests that this computer cannot run
- **Date** 2026-12-29 · **Milestone** M11 · **Ticket** #788, #789 · **Recorded by** lead
- **What happened** Four branches passed everything here. The first run of all of them together on GitHub failed five tests: one needs a screen for the tray, three run differently on Windows, one depends on timing.
- **Lesson** Before a branch is called ready, list the tests that are skipped here and touch the changed rule, and read them against the new one.
- **Action** The five are corrected in #798. The tray's test now says that the number stays over a restart.

### L-339. `rmSync` can return without an error and without having removed
- **Date** 2026-12-29 · **Milestone** M12 · **Ticket** #793 · **Recorded by** lead
- **What happened** Two processes tidied up the same folder at the same time. Node's `rmSync` with `force` found a file gone that it was about to remove, and returned as if it were done: 89 of 150 folders stayed, empty (Node 26.8.2). The first repair of this ticket had missed it.
- **Lesson** Where another process may remove the same folder, look whether it is gone and go on until it is. Repeat a rare failure many times and look at what is left, before the cause is named.
- **Action** `removeFolder` in the rehearsal, with a test of two processes (#798).

### L-338. After a wait, ask again whether it is still the same folder
- **Date** 2026-12-29 · **Milestone** M12 · **Ticket** #759 · **Recorded by** builder, lead
- **What happened** `watch on --keep` on Windows asks the task scheduler several questions, and each takes a while. The home was compared too seldom, so another folder put in its place meanwhile could lose a file, or have its task started.
- **Lesson** A check holds only for its moment. Compare again after every wait, and right before the step that cannot be taken back.
- **Action** The folder is compared after every answer of the scheduler, before every removal and before the start (#759).

### L-337. An expiry says that a hold ended, not that a need did
- **Date** 2026-12-29 · **Milestone** M11 · **Ticket** #789 · **Recorded by** tester, builder
- **What happened** After a restart of the engine an open request was called expired and vanished, while the agent still waited in its terminal.
- **Lesson** Two things had one word. Name what ended, the engine's hold, and keep what did not, the agent's need, in words that say how sure it is.
- **Action** Such a request is kept as "Possibly needs you" and is answered in the terminal (#789).

### L-336. A limit raised for a slow machine has to be raised for the clean-up too
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #797 · **Recorded by** lead
- **What happened** Tests had more time on GitHub's Windows machines, the hooks around them did not, and runs failed in the clean-up. A bound of 10 ms failed as well: Windows counts CPU time in steps of 15.6 ms.
- **Lesson** Raise the limit for a test and for its hooks together, and allow at least one step of the clock that measures.
- **Action** Hooks get 60 s, and the CPU test allows one step more on Windows (#797).

### L-335. A helpful hint is no reason to start a program in a folder nobody approved
- **Date** 2026-12-29 · **Milestone** M11 · **Ticket** #788 · **Recorded by** lead
- **What happened** To name a better next step, a command asked Git about the folder it was called in. Git goes where the files of a repository point, on Windows also to another computer, where it signs in.
- **Lesson** Ask Git only about folders that a person has named to Taskville. For any other, say "if this folder is a Git repository".
- **Action** `import` asks Git about the roots of projects only (#788).

### L-334. A command line to paste has to be tried in every shell it may land in
- **Date** 2026-12-29 · **Milestone** M11 · **Ticket** #788 · **Recorded by** lead
- **What happened** On Windows a printed command quoted a folder's name for PowerShell only. In the Command Prompt a name with `&` in it ended the command and started another.
- **Lesson** Print a command only for names that both shells leave alone, and otherwise describe the step.
- **Action** A test pastes the printed words into both real shells on Windows (#788).

### L-333. A search under a wrong name finds nothing, and the test is content
- **Date** 2026-12-29 · **Milestone** M12 · **Ticket** #759 · **Recorded by** builder
- **What happened** A test on Windows proved that the rig key stays private by looking for it in `rig-key`. The file is called `watch-key`, so the test checked nothing.
- **Lesson** Before a test says that something is not there, let it find the thing where it is, and see it fail with the protection removed.
- **Action** The test looks for the key under its own name, and was seen failing (#759).

### L-332. A look at a refused path can already be a call to another computer
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #717 · **Recorded by** builder, lead
- **What happened** On Windows a home on a share was refused, and the code then asked "is this path mine" to word the refusal. That question alone opens a connection to the server the path names, with the account's credentials.
- **Lesson** What is refused must not be looked at again, not even to say why. Judge the words of the path first, and word the refusal from them.
- **Action** The app says the refusal without touching the path (#795).

### L-331. A stand-in kinder than the real program passes a fix that does nothing
- **Date** 2026-12-29 · **Milestone** M12 · **Ticket** #735 · **Recorded by** builder, lead
- **What happened** The tests' service manager kept a link that the real `systemctl disable` removes, wherever it points. A fix was written against the stand-in and would have changed nothing on a real system.
- **Lesson** Try the real program on the case first, write down what it does, and make the stand-in do that.
- **Action** The stand-in follows what a real systemd was seen to do (#785).

### L-330. A fresh tester with other habits finds what the reviews did not
- **Date** 2026-12-29 · **Milestone** M11 · **Ticket** #787 to #790 · **Recorded by** lead
- **What happened** The installer's code had been through many reviews of links, owners and access lists. A tester who had never seen it put a large number and a leftover marker into a settings file: the number came back rounded, and uninstall deleted the file.
- **Lesson** Reviews look where the last review looked. Before something is called finished, give it to somebody new, with the rule "report only what you saw twice".
- **Action** Two testers in the last stage, one for the interface and one for the commands; their 24 findings became #787 to #790.

### L-329. A test that waits a fixed time judges the slowest machine's drawing
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #780 · **Recorded by** lead
- **What happened** In the small window the first request takes room from the city, and the drawing gets its new size some frames later. A layout test waited 50 ms and then judged; on a slow runner it saw the new card over the old drawing.
- **Lesson** Wait for the state that is to be judged, in every look, and not for a time after the event that starts it.
- **Action** `Layout.browser.test.tsx` waits until the drawing is as high as its room (#785).

### L-328. Two green pull requests can make a red main
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #717, #718 · **Recorded by** lead
- **What happened** One pull request added checks on Windows, another a test that expects a Unix mode. Each was green against a main without the other, and main failed after both.
- **Lesson** After a pull request that adds a check is merged, whatever was merged beside it has not been checked. When a new check goes in, take main into it once more just before the merge.
- **Action** The test asks for a mode only where folders have one (#785).

### L-327. Measure the box before the drawing in it
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #780 · **Recorded by** lead
- **What happened** The city was a strip in the small window, and the ticket blamed the camera. The camera fitted the city to its box exactly; the page kept 148 of 360 pixels for requests that nobody had made.
- **Lesson** When something is drawn too small, measure the room it was given first.
- **Action** While nobody asks, the city takes that room (`data-nobody-asks`).

### L-326. A fix in a module that nothing imports passes its own tests
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #716 · **Recorded by** builder
- **What happened** The change to the page's title was first made in a module that nothing imported. That module's own tests were green.
- **Lesson** Follow what is on the screen back to its source before changing anything, and test it where it is shown.
- **Action** none, awareness only.

### L-325. Two branches can each be green and break each other without a conflict
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #738 · **Recorded by** lead
- **What happened** The connect screen's tests made the engine slow by replacing `fetch`. Another branch stopped using `fetch` for the engine. Git merged both without a word, and two tests then waited for something that no longer happened.
- **Lesson** After merging main, run the tests of what main brought that uses what the branch changed, and not only the branch's own.
- **Action** The tests slow the connection itself, through Node's `http.client.*` channels (#777).

### L-324. Before loosening a filter, count who is helped and what gets through
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #754 · **Recorded by** lead
- **What happened** Long folder names on Windows are sometimes taken for secrets. The fix was built and tested before anybody counted. 18 of 23 real names already passed, and the change also let `C:\work\<secret>` through.
- **Lesson** For a rule that keeps secrets in, measure both sides on examples first. The count can be the whole ticket.
- **Action** Closed as not planned, with the numbers on the ticket.

### L-323. An Electron utility process does not end with its script
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #718 · **Recorded by** lead
- **What happened** The app runs `taskville start` in a utility process. After a failed start the script was at its end and the process stayed. `kill()` there is only a SIGTERM, which the command takes as "stop cleanly".
- **Lesson** Whoever starts a command that way reads its output for the last line and then ends the process hard.
- **Action** Done in the app (#755).

### L-322. Closed fuses say nothing to a plain Node that the app starts
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #718 · **Recorded by** lead
- **What happened** Electron's fuses keep `NODE_OPTIONS` and `--inspect` out of the app itself. The built app also brings its own Node for the engine's commands and hooks, and that one reads both.
- **Lesson** List every program that a package starts, and decide for each what of the environment it may see.
- **Action** The built app cleans the environment before it starts anything (`m13/builds`).

### L-321. A test that looks once can look a moment too early
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #715 · **Recorded by** lead
- **What happened** Three tests of the app failed only on GitHub's slower machines. Each looked once at something that ends a moment later: a window after its click, a process after its last answer, a log after its line.
- **Lesson** Wait for the state and name it. Try a new test of a program ten times on a slow machine before it is merged.
- **Action** Done in the app's tests (#776, `m13/tray`).

### L-320. A wait that swallows errors has to say what it saw
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #779 · **Recorded by** lead
- **What happened** A test waited 30 seconds for the city and then said only "timed out". Every error on the way had been dropped, so the one failure could not be explained.
- **Lesson** When a wait gives up, it prints the last error and the state of what it waited for.
- **Action** `appUntil` in `apps/desktop/e2e/harness.ts` says what the app was doing.

### L-319. A temporary folder behind a link is a cheap test on every system
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #717 · **Recorded by** lead
- **What happened** On a Mac the temporary folder lies behind a link: `/var` points to `/private/var`. The first full run there failed 13 tests that compared a path with its real path.
- **Lesson** The same shows on Linux in seconds: point `TMPDIR` at a link and run the suite once.
- **Action** Done for the command line's tests (#740), with `realTempDir` in their helpers.

### L-318. A test of speed asks how the time grows, not how long it takes
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #769 · **Recorded by** lead
- **What happened** A speed test had been moved from wall time to processor time (#629) and still failed on a slow GitHub machine: 519 ms where 500 were allowed.
- **Lesson** What such a test is for is a time that grows with the square of the length. Compare two lengths, each the least of a few runs.
- **Action** Done in the prompt filter's test (M13.14).

### L-317. A test driver can start a program in a way no person does
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #717 · **Recorded by** lead
- **What happened** Playwright starts Electron on Linux with `--no-sandbox`. So nearly every test of the app passed on Ubuntu 24.04, where the app does not start for a person: that system lets no ordinary program make Chromium's sandbox. Only the three tests that start Electron themselves failed.
- **Lesson** For each system, start the program once exactly as a person does, without the test driver.
- **Action** The test builds (#718) are proven that way too, and say in one sentence what Ubuntu needs.

### L-316. A proof has to end with the thing it speaks for
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #765 · **Recorded by** lead
- **What happened** A stopping engine freed its port and answered on old connections for another half a second, with its proof. A stranger on the port could pass that on and got a hook's token in 6 of 15 stops.
- **Lesson** Look at the order in which a program lets go of its record, its port and its open connections, and end the proof before the first of them is anybody's.
- **Action** Nothing is answered on an old connection once the server closes (#766).

### L-315. On Windows a process number says nothing about whose process it is
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #713 · **Recorded by** lead
- **What happened** The hook took a process that it may signal for the owner's engine. On Linux and macOS another account's process always answers EPERM. On Windows the process's own access list decides, and its owner can open it to everyone. Another account could have received the hook's tokens and answered "allow". A review that asked what the rule rests on found it before the merge.
- **Lesson** When a safety rule moves to another system, look up what it rests on there. A rule that proves who somebody is needs a secret, not a number.
- **Action** The Windows hook asks the engine for its proof (#714) before it sends anything.

### L-314. A folder's group may be nobody but its owner
- **Date** 2026-12-29 · **Milestone** M12 · **Ticket** #735 · **Recorded by** lead
- **What happened** What starts by itself after a restart must not be replaceable by another account, so `--keep` refused every folder its group may write to. Ubuntu gives each account a group of its own and makes new folders writable for it. The rule refused a normal checkout, and nobody else could have written there.
- **Lesson** Try a safety rule on an ordinary home, not only on one made for the test. A refusal that everybody meets teaches people to switch it off.
- **Action** #735 accepts a group that has no other member, as OpenSSH does on Ubuntu.

### L-313. A layout rule needs to be told what matters in a text
- **Date** 2026-12-29 · **Milestone** M11 · **Ticket** #745 · **Recorded by** lead
- **What happened** A card shortened a long name but tried to spare the part that tells two agents apart. It guessed that part from the last space in the name. Nine reviews in a row found names for which the row cut the wrong part.
- **Lesson** Where a rule has to spare one part of a text, pass that part along with the text. Then write down the order in which everything in the row gives way, before writing the styles.
- **Action** #756: the card gets the folder as its own value.

### L-312. A side effect that a report names has to be thought through
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #714 · **Recorded by** lead
- **What happened** A report said that commands fall back to the default port where the engine's record is refused. The lead read it and went on. The review then showed what that means: the token goes to whoever listens on that port.
- **Lesson** For each "falls back to" in a report, ask what is sent there and who may be listening.
- **Action** #755 stops such a command; #738 covers every other one.

### L-311. A test that fails only on GitHub may need its neighbours, not a slower machine
- **Date** 2026-12-29 · **Milestone** M11 · **Ticket** #752 · **Recorded by** lead
- **What happened** One browser test failed in 11 of 30 runs on GitHub and in none of 27 here, even on busy cores. The browser test files of one run share the browser's storage, and another file had remembered a filter there. The page caught the error and showed a general sentence, so the cause stayed out of sight.
- **Lesson** Run the whole group of files, not the one that fails. Print a swallowed error before guessing at it.
- **Action** #753: each file has its own storage. 30 of 30 runs then passed.

### L-310. A branch "merges cleanly" only after somebody has merged it
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #712 · **Recorded by** lead
- **What happened** A report said that `main` merges cleanly into the Windows branches. Another ticket had been merged since. The merge had conflicts in the command, the key file and three tests, where both sides had added a rule of safety.
- **Lesson** Try the merge just before the review, not when the report is written. Who wrote the rules settles the conflict, so that neither rule is lost.
- **Action** None, awareness only.

### L-309. To know who listens, ask for a proof, not for more signs
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #714 · **Recorded by** lead
- **What happened** The desktop app decided from the recorded port, the process and its start time whether the engine it had found was its own. Each review found another moment in which a stranger on that port would have been given the app's session.
- **Lesson** After the second gap of the same kind, change the question. The engine now answers a random challenge with a key from a file that only its owner can read, and nothing is sent before that.
- **Action** #714; every command follows in #738.

### L-308. A control that edits source text goes stale without a sound
- **Date** 2026-12-29 · **Milestone** M12 · **Ticket** #733 · **Recorded by** lead
- **What happened** The rehearsal's leak control breaks a line of the publisher on purpose, to show that a leak would be found. M12.08 rewrote that line. The control stopped working, and no check on GitHub ran it.
- **Lesson** A check that proves another check belongs in CI with it.
- **Action** Repaired in #749; a `watch` job runs the rehearsal in #740.

### L-307. A flaky app test may be too short for the first drawing
- **Date** 2026-12-29 · **Milestone** M11 · **Ticket** #742 · **Recorded by** lead
- **What happened** A lighting test failed on GitHub on a branch that touched no light. On two busy cores `main` failed the same way in 2 of 10 runs: the city's first drawing took longer than Playwright's 5 seconds.
- **Lesson** Run `main` under the same load before looking for the fault in the branch. Runs side by side in one checkout share the pairing codes and fail for that reason alone.
- **Action** 20 seconds for each wait of the app tests, #748; 16 of 16 passed.

### L-306. A limit that ends hung tests must not time slow ones
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #717 · **Recorded by** lead
- **What happened** Three GitHub runs failed on three different unit tests, each at 5 seconds, Vitest's default. None hung: they walk every way through the town, and GitHub's machine takes two to three times as long as ours.
- **Lesson** Read the slowest passing tests of a run, not only the failing one. Where several sit close to the limit, raise the limit for all of them.
- **Action** 20 seconds for every unit test, #746.

### L-305. Look for a machine's fault in every workflow that uses the machine
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #717 · **Recorded by** lead
- **What happened** The checks got a Node that only their own account can change (#741). The release check runs in another file and still used the runner's open folder, so `taskville init` rightly refused there. The first repair copied only Node and would have lost npm, which the harness takes from beside it.
- **Lesson** After repairing one workflow, search the others for the same step. Try a changed step with the environment that the next step really gets.
- **Action** #746.

### L-304. Two copies of a page policy hide what one of them blocks
- **Date** 2026-12-29 · **Milestone** M12 · **Ticket** #734 · **Recorded by** lead
- **What happened** The rehearsal served the watch page with one content policy and the hosted front with another. The browser test ran only against the rehearsal, so a block by the hosted policy could not show.
- **Lesson** Keep a security policy in one place, and let the test serve it from there.
- **Action** One policy file for both, in #744.

### L-303. Keep nothing for a server that nobody vouches for
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #714 · **Recorded by** lead
- **What happened** The app kept a list of addresses to distrust. Three reviews in a row found a way for another program to get a session before its address was on that list.
- **Lesson** A list of what to distrust is always one case behind. Let a store open only for what is vouched for now, and refuse everything else.
- **Action** The app's sessions are being rebuilt that way on `m13/app` (#714).

### L-302. Read a person's file strictly, and back up its bytes
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #713 · **Recorded by** lead
- **What happened** The hook installer read settings as text. A file in another encoding would have been read with replacement characters, and the backup would have been made from that text, not from the file.
- **Lesson** Decode with an error on the first wrong byte, stop there, and copy a backup as raw bytes.
- **Action** Being fixed on `m13/windows-hooks` (#713).

### L-301. A test that fails once in ten slow runs can be right
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #717 · **Recorded by** lead
- **What happened** A keyboard test failed now and then on GitHub's machine. The cause was real: the agent list took the keyboard back one frame after it opened, also from someone who had already moved on.
- **Lesson** Before calling a test flaky, ask what a slow person would see. Make it fail on purpose by waiting for real frames.
- **Action** Fixed in #743.

### L-300. A key belongs to the address it was given for
- **Date** 2026-12-29 · **Milestone** M12 · **Ticket** #733 · **Recorded by** lead
- **What happened** The publisher kept a rig's key and pass, and sent them to whatever address the next start named. A mistyped address would have received both, and the question before sending spoke only of the state. A security review proved it with two relays.
- **Lesson** Store a secret together with the address it is for, and compare before connecting. A sentence in a question is no guard, because a flag can skip the question.
- **Action** Being fixed on `m12/tls` (#733).

### L-299. Count a shared allowance for everyone who draws on it
- **Date** 2026-12-29 · **Milestone** M12 · **Ticket** #734 · **Recorded by** lead
- **What happened** The pace of one rig fitted the free daily allowance well. Three busy rigs together could have used up all of it, and other sites of the same account draw on it too.
- **Lesson** When a limit is counted per account, multiply by everything that uses it, on its busiest day, before choosing a pace.
- **Action** A rig sends a change at most every 4 seconds instead of 2.

### L-298. On a new kind of machine, run the suite several times at once
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #717 · **Recorded by** lead
- **What happened** The browser suite had never run on GitHub's machines, which draw the city without a graphics card. Each run showed one more fragile test, and each fix cost another full run.
- **Lesson** Run the whole suite several times side by side on a throwaway branch, collect all the failures, and fix them together. One of them hid a habit worth dropping: a row was found by its full name, which holds a running clock.
- **Action** Tests find the row anew at each click (`clickRow`), on `m13/ci-node`.

### L-297. A virtual Mac sleeps longer than it is told
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #717 · **Recorded by** lead
- **What happened** Four time limits failed on GitHub's Macs only. Measured there, a nap of 5 ms took up to 25 ms and a database wait of 250 ms took 530 to 670 ms.
- **Lesson** Measure a new system's clock before calling a failure there a fault, and widen a limit for that system only, with the measurement beside it.
- **Action** Four limits are wider on macOS; on Linux they stay as they were.

### L-296. The machine that runs the checks is not your machine
- **Date** 2026-12-29 · **Milestone** M13 · **Ticket** #717 · **Recorded by** lead
- **What happened** When GitHub's checks ran again, the hook tests failed because the runner keeps Node in a folder that every account may write to, which our hooks refuse. The refusal was right.
- **Lesson** Give the checks a machine that meets the product's rules. Do not soften the rule so that the checks pass.
- **Action** The checks use a private copy of Node.

### L-295. A new rule of the city is looked for in every suite that takes pictures
- **Date** 2026-12-28 · **Milestone** M11 · **Ticket** #704 · **Recorded by** lead
- **What happened** #682 lets a badly placed card move once after two seconds, and two browser tests had to learn it. A crew scenario compares pictures too. It passed once by luck, and `main` then failed it in 3 of 4 runs. The three merges after it ran no browser at all, so the next ticket met the failure.
- **Lesson** Before calling a failure somebody else's, run the same test on `main` without the change, several times. When a rule about movement changes, look for every test that compares two moments, in all suites, and run each several times.
- **Action** The scenario waits until the cards rest (#730).

### L-294. An app may load only what is vouched for
- **Date** 2026-12-28 · **Milestone** M13 · **Ticket** #714 · **Recorded by** lead
- **What happened** The desktop app looked for the engine at its usual port and opened whatever answered there. Any other program on the computer could have had that port, and with it a window that looks like Taskville. A review found it.
- **Lesson** An answer on a known port proves nothing. Load a page only from an engine that the app started itself or that the user named, and test it with a stranger on the port.
- **Action** Fixed on `m13/app` (#714), with that test.

### L-293. Where work is capped, the order of the tries decides
- **Date** 2026-12-28 · **Milestone** M11 · **Ticket** #704 · **Recorded by** lead
- **What happened** Placing 25 cards took a third of a second, so the search got a limit. The first version tried the gentlest rearrangements first, as small crowds do, and never came to the ones that seat the most: 16 cards where 22 fit. The pause between two searches also counted from their start, so a slow one was followed by the next at once until React gave up.
- **Lesson** Limit work by counting steps, not time, so that every computer shows the same. Put first what matters most. Count a pause from the end of the work. Start a simulated crowd from a history of places, since an empty view hides the gap.
- **Action** `apps/web/test/overlays/host/miniatureLayout.test.ts`, "with a big crowd" (#730).

### L-292. A path somebody else wrote is judged before it is looked up
- **Date** 2026-12-28 · **Milestone** M13 · **Ticket** #712 · **Recorded by** lead
- **What happened** On Windows, asking the file system about `\\server\share` signs in to that server. The engine did so with folders that a hook, a transcript or a request named, before it compared them with the projects' folders.
- **Lesson** Judge such a path by its text first. Hold every place that looks with one table of paths, so that a new place is one more row.
- **Action** `apps/engine/test/named-paths.test.ts` (#726).

### L-291. A preview is whole only when a test compares everything at the question
- **Date** 2026-12-28 · **Milestone** M13 · **Ticket** #715 · **Recorded by** lead
- **What happened** `init` added the project before it asked, and `install` left the backup out of what it showed. Every test looked at the end, none at the moment of the question. Then two reviews found that what was shown could change while a person read it.
- **Lesson** Where a program asks before it writes, compare every byte at the question and after a no, and look again at what was shown right before writing.
- **Action** `apps/cli/test/connect.test.ts` (#727).

### L-290. Rest is a rule of the city, not a number in a test
- **Date** 2026-12-28 · **Milestone** M11 · **Ticket** #682 · **Recorded by** lead
- **What happened** The full browser run failed in two tests. One waited two seconds for the cards to stand still, and a new rule lets a badly placed card move once after about three. The other took its first picture when 9 of 12 projects were there. Neither was a fault of the page, and only a busy machine showed them.
- **Lesson** A test that compares before and after waits for the state it names: everybody is there, nothing moved for longer than any rule of the city waits. Before calling such a failure a flake, watch the page without the step under test.
- **Action** Both tests wait for that state (#722).

### L-289. A server that must end ends its connections itself
- **Date** 2026-12-28 · **Milestone** M13 · **Ticket** #720 · **Recorded by** lead
- **What happened** Ctrl-C did not end the engine while a city was open. Node closes connections that are idle when a server closes, but the page opened its stream again on one it still had, and the server waited for it for good. No test had closed a server with a client that comes back.
- **Lesson** Give open answers a short time, then close every connection. Test the end of a program with a client that reconnects.
- **Action** #723.

### L-288. Measure again after the fixes of a review
- **Date** 2026-12-28 · **Milestone** M11 · **Ticket** #682 · **Recorded by** lead
- **What happened** A replay of recorded crowds promised far more than the running page gave. Later a fix from a review, right by itself, undid half the gain, and only a new measurement showed it.
- **Lesson** Measure the running page several times, and measure again after the last fix. The numbers in the report are of the commit that merges.
- **Action** The report's numbers are from the last code change.

### L-287. Who hands somebody over takes back what they said
- **Date** 2026-12-28 · **Milestone** M11 · **Ticket** #705 · **Recorded by** lead
- **What happened** One part of the city moves a helper until the crew layer draws it. The helper stayed "walking" for good in the first part's words, so names and cards made room for somebody who stood elsewhere.
- **Lesson** When one part hands a thing to another, it takes back everything it said about it, and a test looks at what is still said after the handover.
- **Action** #721.

### L-286. What empties has to be tried empty
- **Date** 2026-12-28 · **Milestone** M12 · **Ticket** #688 · **Recorded by** lead
- **What happened** When a viewer's sign-in ended, the watch page took everybody off, and "+35 waiting" stood on it for good. A test counted the cards and found none. The city had never been emptied before: the local page always has a project.
- **Lesson** Where a page must show nothing, look at all of its text, not only at what was thought of. Start the emptied part anew rather than clearing it piece by piece.
- **Action** The drawn city starts anew when it empties, and the tests read the whole page (#706).

### L-285. Try a crowd ten times the one in the pictures
- **Date** 2026-12-28 · **Milestone** M11 · **Ticket** #704 · **Recorded by** lead
- **What happened** Every picture, test and measurement of the cards had at most 14 agents. With 25 the page stops for a moment while it places them, with 50 for much longer. Nobody had tried until a security review asked what one computer could do to the page.
- **Lesson** For anything whose work grows with the number of agents, measure ten times the usual number once, and set a bound.
- **Action** #704.

### L-284. A check made once guards only the start
- **Date** 2026-12-28 · **Milestone** M12 · **Ticket** #687 · **Recorded by** lead
- **What happened** The command that shares asked the engine once, at the start, whether its page shows the sharing. An engine replaced by an older one while it ran took the mark away, and the states went on.
- **Lesson** What must be true for as long as something runs is asked for as long as it runs, about this very run, and a late answer counts as a no.
- **Action** The engine is asked every second and after each new connection; a yes holds for 2.5 seconds (#702).

### L-283. A required field is a claim
- **Date** 2026-12-28 · **Milestone** M12 · **Ticket** #684 · **Recorded by** lead
- **What happened** A second source for the page had to fill in fields it knows nothing about: since when somebody waits, what kind of request it is, whether the engine is there. Each filled-in value was read somewhere and shown as a fact, such as "Needs you for 0s".
- **Lesson** For every field a type demands from a source that may not know it, find who reads it and what they would say. Give "not known" a value of its own.
- **Action** A table of the false claims and a test for each (#700); the rest is in #688.

### L-282. A bound for all together lets one shut out the rest
- **Date** 2026-12-28 · **Milestone** M12 · **Ticket** #686 · **Recorded by** lead
- **What happened** The relay had a limit on connections and a limit on each computer's rate. One computer's key could still take every connection with requests it never finished, because nothing counted how many of its own were open.
- **Lesson** For every bound that all share, ask what one of them can take of it.
- **Action** Two requests at once per computer, with a test (#695).

### L-281. Bytes that arrive are no sign of life
- **Date** 2026-12-28 · **Milestone** M12 · **Ticket** #685 · **Recorded by** lead
- **What happened** The publisher would have gone on sending the last state of an engine that hangs with its connection open. Watching for heartbeats alone would have missed one hanging answer behind them.
- **Lesson** Count what was taken in, not what came, and send nothing while a part is being read again.
- **Action** 45 seconds without anything taken in end the stream (#696).

### L-280. The status of a check is only as good as its list
- **Date** 2026-12-27 · **Milestone** M11 · **Ticket** #588 · **Recorded by** lead
- **What happened** The smoke test in a real browser had been red on `main` since #676. The lead's full check ran the app and crews scenarios but never the root web configuration, so later merges were called green over it.
- **Lesson** Compare the list of what a check runs with the list of all test configurations in the repository, and again whenever one is added.
- **Action** The full check now runs `tests/e2e/web/playwright.config.ts` as well, and the repair of the test is in #588.

### L-279. A tool for the end is tried at the end, when it is too late
- **Date** 2026-12-27 · **Milestone** M11 · **Ticket** #692 · **Recorded by** lead
- **What happened** `pnpm retro` asks for the project board, which this sign-in may not read, and read fifty commits at once, which GitHub refused. Both came out only when the milestone was nearly done.
- **Lesson** Try the tools of the last step at the start of a milestone, with the access that will be used.
- **Action** #692: the retrospective works without the board, says so, and reads one commit after another.

### L-278. The third odd case means the rule is wrong
- **Date** 2026-12-27 · **Milestone** M11 · **Ticket** #677 · **Recorded by** lead
- **What happened** Four reviews in a row found another mixture of names, words and buttons for which the header's row was too short, and each time a number was corrected. A sweep over 25 ordinary states then showed 14 of them broken, one with a single project not loaded.
- **Lesson** After the second correction of the same rule, stop correcting: try all the ordinary states at once, and all that can come together in one, and measure what the rule was guessing.
- **Action** The row now measures itself before it is painted, and the 25 states are tests. So is everything it can hold at once, at five text sizes, which at once found an overlap that no review had named.

### L-277. A report with blanks changes what the check checked
- **Date** 2026-12-27 · **Milestone** M11 · **Ticket** #676 · **Recorded by** lead
- **What happened** A full check was started while the task report still had empty places for the numbers. Filling them in afterwards would have made another commit than the checked one, so the check was stopped and started again.
- **Lesson** Finish every file of a change before its final check. What is only known afterwards belongs in the pull request.
- **Action** Task reports now name the pull request for the final numbers, and the status change adds them after the merge.

### L-276. What must never be traded away does not belong in a sum
- **Date** 2026-12-27 · **Milestone** M11 · **Ticket** #676 · **Recorded by** lead
- **What happened** The cards chose their places by a weighted sum. Each review found a crowd in which many small gains outweighed a person's request, and each new weight moved the fault somewhere else.
- **Lesson** Compare what matters most first, in a strict order, and let the small things decide only between equals.
- **Action** The layout compares requests, waiting time, others, comfort and cost in that order.

### L-275. A limit in pixels is a limit for one screen
- **Date** 2026-12-27 · **Milestone** M11 · **Ticket** #676 · **Recorded by** lead
- **What happened** The distances at which a card counts as near its robot were set at 1440 x 900. At 2560 x 1440 the city is larger and they were not, so a card stood under the wrong robot. Every picture had been judged at one size.
- **Lesson** Tie a distance on the screen to the size of what it is measured against, and test it at the smallest and the largest screen.
- **Action** The distances grow with the city, and a recorded page at 2560 x 1440 is one of the tests.

### L-274. "Exit 0" was the exit of the last command
- **Date** 2026-12-27 · **Milestone** M11 · **Ticket** #670 · **Recorded by** lead
- **What happened** A full check was reported as finished with exit 0. It had never run: the merge commit it should check could not be made, and the last command, a search in the log, succeeded. The log's own lines showed it.
- **Lesson** Believe a check by what it says it did, the commit, the counts and its own exit line, and not by the exit of the command around it.
- **Action** The lead reads the revision line and every count before a result goes into a pull request. The merge script already refuses a step without a recorded pass of the same content.

### L-273. Ask the tool, once and small
- **Date** 2026-12-27 · **Milestone** M11 · **Ticket** #619 · **Recorded by** lead
- **What happened** Whether a tool can have two permission requests open at once stood as a limit through two tickets. The recorded sessions never did two things side by side, so they could not say. One short real session of each tool settled it in a few minutes, and the fault was real.
- **Lesson** When a rule rests on what another tool does, and no recording shows it, ask the owner for one small real session with the exact question written down first.
- **Action** The table of what each tool did is in `docs/tasks/M11.28.md`.

### L-272. The fault of a card can be in a sign
- **Date** 2026-12-27 · **Milestone** M11 · **Ticket** #669 · **Recorded by** lead
- **What happened** In one theme a request's card stood far from its robot. Two changes to how cards look for a place did not help. The page's own numbers showed why: a sign is placed first, missed its place by 0.6 px, and stood where the card belonged.
- **Lesson** Before changing how something finds its place, record what it was given in the running page and replay that. Look at what was placed before it.
- **Action** Signs shift up to 12 px along their roof. The page test wears steampunk too, and puts a turned city back before it judges the default view.

### L-271. "The event just before" is not evidence
- **Date** 2026-12-27 · **Milestone** M11 · **Ticket** #664 · **Recorded by** lead
- **What happened** The last change named a file by pairing an activity with the call told just before it. A guess from another source would then have been shown as a fact, with the wrong file.
- **Lesson** Pair two events only by something their source wrote on both, and check that the same agent and session wrote it. Without that, show the vaguer line and its "Possibly".
- **Action** `markedCall` in `RecentLine.tsx` pairs by the hook's ID, source, agent, session and order, with a test for each.

### L-270. A place left over from a walk is a place nobody chose
- **Date** 2026-12-27 · **Milestone** M11 · **Ticket** #650 · **Recorded by** lead
- **What happened** Two pictures of one moment showed a helper in two places, once almost hidden. Nothing had chosen its place: it kept what the walk had left it, and the walk depends on the frame rate.
- **Lesson** An end state should come from the state, and the way there may depend on the frames. A test that compares walks at several frame rates with "nobody saw it walk" finds this at once.
- **Action** `spots.frames.test.ts` compares 370 stops for families of one to three at four frame rates.

### L-269. When each review finds another mixture, remove what can be wrong
- **Date** 2026-12-27 · **Milestone** M11 · **Ticket** #657 · **Recorded by** lead
- **What happened** A mask had to say where a secret begins in a name with invisible characters. Five reviews in a row found one more name for which it said the wrong place.
- **Lesson** Each fix added a case. The better rule dropped the question: show nothing of such a name when it may hold a secret, and check exactly the text that is shown. For the sixth example, checking every short gap against a reading of its own took minutes, showed the one cause (a backslash in front), and proved a wrong first fix wrong.
- **Action** After the second finding of one kind, look for the rule that makes the kind impossible, and try every small case by program before asking a reviewer for the next one.

### L-268. Compare a changed mask with the old one on random text
- **Date** 2026-12-27 · **Milestone** M11 · **Ticket** #654, #657 · **Recorded by** lead
- **What happened** Keeping a folder's double spaces looked harmless and opened a gap in the mask twice. Then four versions of a better mask passed every example and still showed more than the old one on some random text.
- **Lesson** Examples test what the author thought of. A mask fails on what nobody thought of.
- **Action** For a change to a mask, run old and new on random texts of names, separators and secrets, and read every case where the new one shows more. To show text more exactly than its mask does, first prove that nothing else differs.

### L-267. A test that plays the real client finds what the parts do not
- **Date** 2026-12-27 · **Milestone** M11 · **Ticket** #588 · **Recorded by** lead
- **What happened** Thousands of tests of the parts and many reviews had passed. The first test that played a whole minute on the built client, by eye and by keyboard, found five faults: a folder never shown, focus lost on Escape, a button too faint, a helper walking without a word and an asker that walked on.
- **Lesson** Each part kept its own contract. What nobody had written down as a test was the row of the design that joins them.
- **Action** Write the test of the whole minute from the design's table before the last visual ticket, not after it.

### L-266. A state that only the pointer makes needs its own check
- **Date** 2026-12-27 · **Milestone** M11 · **Ticket** #621 · **Recorded by** lead
- **What happened** The new project colors were too faint on the agent list's hovered row in two themes. The contrast test passed many times and failed once, in a full run where the pointer happened to rest on such a row.
- **Lesson** A failure that comes once can be a real fault that the test meets by chance. Work out which state gives the measured number before calling it flaky.
- **Action** The contrast test now looks at the hovered state for every project in every theme.

### L-265. A summary beside an approval says everything or nothing
- **Date** 2026-12-27 · **Milestone** M11 · **Ticket** #649 · **Recorded by** lead
- **What happened** The first version read a patch by the headers it knew and skipped the other lines. The review showed patches whose deletion it skipped as well, so the card would have said "Write new.py" above a request that also deletes a file.
- **Lesson** Skipping what a parser does not know is right for a log and wrong beside an Allow button. Accept only lines the format allows at that place, and call the rest unknown.
- **Action** `patchInput` in `apps/web/src/data/describe.ts` works that way, with a test for each kind of patch it refuses.

### L-264. Before taking a cue away, look for the rule that asked for it
- **Date** 2026-12-27 · **Milestone** M11 · **Ticket** #621 · **Recorded by** lead
- **What happened** The lead had the teammates' scarves removed for the look, because the study has none. They were the only sign of a team that ARCHITECTURE 2.9 requires. A review found it, and the sign came back in words.
- **Lesson** The study shows how things look, not everything they must say. What seems like decoration may carry a rule.
- **Action** Search ARCHITECTURE.md and the specification for a cue's name before removing it.

### L-263. A test that fails now and then may be right
- **Date** 2026-12-26 · **Milestone** M11 · **Ticket** #614 · **Recorded by** lead
- **What happened** A scroll test failed once on a busy machine and was filed as too slow. Slowing the browser up to 50 times never made it fail. The log of the failed run listed the rows on screen, and they were those of the bottom. The page had put a reader back who had scrolled up.
- **Lesson** Slowness is a guess until slowing the machine makes the test fail. The picture or the log of the failed run says more than a rerun.
- **Action** Before giving a flaky test more time, make it fail on purpose and compare that with what the failed run left behind.

### L-262. Review the whole branch once more before the merge
- **Date** 2026-12-26 · **Milestone** M11 · **Ticket** #587 · **Recorded by** lead
- **What happened** The whole branch was reviewed once when its four stages were done. After that only each round of fixes was reviewed. A second review of the whole branch, before the merge, found nine more. One left a recording on screen after the window was unpaired.
- **Lesson** Reviews of parts do not add up to a review of the whole, and rounds of fixes change the whole.
- **Action** A branch that went through several rounds gets one more review from its base to its head before the last full check.

### L-261. After a third patch to one rule, change what it goes by
- **Date** 2026-12-26 · **Milestone** M11 · **Ticket** #586 · **Recorded by** lead
- **What happened** Six reviews in a row found another case where the keyboard went to the wrong place after a request closed. Each fix remembered one more thing: the pressed row, the ID it had by then, a mark of its own. The state already listed which requests had become one.
- **Lesson** When a rule needs its third patch, stop adding to what it remembers. Look for a fact the state already holds, and read that at the moment it is needed.
- **Action** Each card names its requests by project and ID with those merged into them. The next review found one unrelated case, and the one after passed.

### L-260. Check what main becomes, not only each branch
- **Date** 2026-12-26 · **Milestone** M11 · **Ticket** #615 · **Recorded by** lead
- **What happened** Every branch had passed on its own. Checking the merged state of each step found a formatting error from a conflict, and two tests of #578 that the stricter filter of #576 had changed.
- **Lesson** When several branches merge in a row, simulate the merges and check each state before the first one.
- **Action** The checks ran on the simulated states, and each merge compared main with the state it was checked as.

### L-259. Compare a filter with its earlier versions on generated text
- **Date** 2026-12-26 · **Milestone** M11 · **Ticket** #576 · **Recorded by** lead
- **What happened** Fixes for new spellings of a password name twice let an old spelling through again. The reviewer found both, the tests did not.
- **Lesson** After each change to a filter, run the old and the new version on the same generated texts and list what was hidden and shows now.
- **Action** `context.test.ts` tries 25 names in every casing with every joiner. The last change was compared with six versions on 665,280 texts.

### L-258. Measure what an exception is worth before patching it
- **Date** 2026-12-26 · **Milestone** M11 · **Ticket** #576 · **Recorded by** lead
- **What happened** Reviews kept finding codes and links beside harmless names such as "password reset", which the filter let through on purpose. Counting showed that this exception saved none of 235 plans and 2 of 17,391 lines.
- **Lesson** When an exception needs its second patch, count what it saves. If that is next to nothing, remove it.
- **Action** Removed in #576.

### L-257. Look at the picture, not only at the boxes
- **Date** 2026-12-26 · **Milestone** M11 · **Ticket** #583, #615 · **Recorded by** lead
- **What happened** Tests that compared screen boxes passed while people stood in front of each other, because a raised hand and a boot reach outside the box that looks roomy.
- **Lesson** Plan spacing from the drawn pixels, and look at a capture of a busy moment before calling a layout done.
- **Action** The placement tests measure the drawn outline. #588 compares the running city with the approved pictures.

### L-256. Measure contrast at the edge, on the drawn picture
- **Date** 2026-12-24 · **Milestone** M11 · **Ticket** #582 · **Recorded by** lead
- **What happened** A contrast test looked 14 px into the helmet and passed on the pale face, while Courier's dark visor ended the edge in a dark street in up to 42 percent of the rows. A review questioned the test twice before the band was narrowed.
- **Lesson** Test only the pixels the rule is about. When a review repeats a doubt about a test, tighten the test and look at the numbers before answering.
- **Action** The test in [#611](https://github.com/jfvorwald/taskville/pull/611) reads the outer 7 px, and the visor got a pale rim.

### L-255. Give a test of a pace its own clock
- **Date** 2026-12-24 · **Milestone** M11 · **Ticket** #609 · **Recorded by** lead
- **What happened** The idle test counted renders in 60 frames of the real display. Beside other browser files those 60 frames took five seconds, so the test failed while the pacer was right. Counting per second instead could not see a missing limit on a slow machine.
- **Lesson** Drive a pace test with a clock it owns, and check once that it fails without the limit.
- **Action** Done in [#610](https://github.com/jfvorwald/taskville/pull/610).

### L-254. List what is harmless, not every way to leak a password
- **Date** 2026-12-24 · **Milestone** M11 · **Ticket** #577 · **Recorded by** lead
- **What happened** Six review rounds each found another way to write a password that a list of known forms missed. Dropping the line unless its wording is known to be harmless ended most of that, and a generated test of 60,000 lines found no leak.
- **Lesson** When text may hold a secret and showing it is optional, leave it out by default. Test with generated input from the start, since examples only cover the forms someone thought of.
- **Action** The filter in #595 works this way. #601 owns the shared masker, which must still show commands.

### L-253. Start times cannot tell an old run from a new one
- **Date** 2026-12-24 · **Milestone** M11 · **Ticket** #574 · **Recorded by** lead
- **What happened** A rule that ignored a turn result or tool call from before its session's start was wrong in both directions. Hooks can arrive out of order, and a turn result does not say which session it belongs to.
- **Lesson** Record which run an event belongs to when it arrives. Do not work it out later from timestamps.
- **Action** The rule was removed in #607. #575 adds the session to each turn result.

### L-252. Repeated edge cases call for a simpler rule, not another patch
- **Date** 2026-12-24 · **Milestone** M11 · **Tickets** #573, #577 · **Recorded by** lead
- **What happened** Two tickets went through many fix and review rounds, and each round found another case of the same problem. The notice reducer grew by about 900 lines. The shared masker grew from 969 to 1,711 lines and still let password fragments through.
- **Lesson** After two fixes for the same kind of finding, stop and compare a simpler rule on generated input. For #577 that comparison took one prototype and showed 9,455 leaks against 0.
- **Action** The owner chose the simpler design for #577 and a follow-up for #573 in [#600](https://github.com/jfvorwald/taskville/issues/600).

### L-251. A previously empty glob can hide a new module
- **Date** 2026-12-23 · **Milestone** M11 · **Ticket** #572 · **Recorded by** lead
- **What happened** Vitest reused the empty result of a glob after the implementation file appeared. The same 116 tests passed when the file-system module cache was off.
- **Lesson** Import a required module directly. Repeat the normal command without cache overrides before recording a pass.
- **Action** The test writer changed only the import and how the real function is called in 2c2c7ee7. [#593](https://github.com/jfvorwald/taskville/pull/593) records the original failure and passing reruns.

### L-250. An empty check list needs a separate verification record
- **Date** 2026-12-23 · **Milestone** M11 · **Ticket** #570 · **Recorded by** lead
- **What happened** The CI workflow matched all PRs. The repository had Actions disabled, so no run was queued on the final commit. A linked runner caught a 34 px scroll shift in one browser test. The isolated case and a fresh run of all 1,170 tests passed with the original 4 px tolerance.
- **Lesson** Confirm that checks actually ran on the recorded revision. Distinguish a focused retry from the full job, and keep the initial result.
- **Action** [#592](https://github.com/jfvorwald/taskville/pull/592) records all three workflow equivalents on deefd8a4, their execution environment and both retries.

### L-249: A displayed deadline cannot release a hook
- **Date** 2026-12-23 · **Milestone** M11 · **Ticket** #570 · **Recorded by** lead
- **What happened** Post-commit review found that a forward jump of the wall clock could put a turn boundary after the displayed deadline before the real hold timer fired.
- **Lesson** Keep the monotonic timer and the actual hook state authoritative. A supervised event cannot release a still-held decision.
- **Action** #590 tests the clock jump and the observed boundary after release.

### L-248: A hook event named UserPromptSubmit can contain a helper notification
- **Date** 2026-12-23 · **Milestone** M11 · **Ticket** #570 · **Recorded by** lead
- **What happened** The independent design review found task notifications on the prompt hook in the existing nested and parallel helper recordings.
- **Lesson** Check the producer and payload before labeling a line as something the user requested. A helper returning cannot replace the last human instruction.
- **Action** #577 filters before spooling and #578 checks the mapped and replayed results.

### L-247: Verify the reader at the point where data leaves the engine
- **Date** 2026-12-23 · **Milestone** M11 · **Ticket** #570 · **Recorded by** lead
- **What happened** The first plan filtered command output. The review panel found that an authenticated reader could still request the underlying HTTP data. An earlier check had skipped the entire branch because all its commit subjects matched the documentation exclusion.
- **Lesson** Test the raw snapshot, catch-up and live stream, and timeline page for each reader. Check the review job IDs and verdicts, since an excluded review can also exit successfully.
- **Action** #578 owns credential-specific serialization and replay checks. The [design report](tasks/M11.03.md) records the panel results.

### L-246: Protect an excerpt before a failed post can put raw text on disk
- **Date** 2026-12-23 · **Milestone** M11 · **Ticket** #570 · **Recorded by** lead
- **What happened** The mappers discard the prompt, but the shims can still write an entire raw hook to the outage spool. Masking at the event store alone misses this path.
- **Lesson** Inspect input handling before the first file, including temporary files and a retry after a lost response.
- **Action** #577 owns both shims and #578 owns the second check on ingest.

### L-245: Keep the city and HTML labels on the same projection
- **Date** 2026-12-23 · **Milestone** M11 · **Ticket** #565 · **Recorded by** lead
- **What happened** A small-window study applied the camera fit to the canvas and then applied the scale again to its parent. The people appeared in the corner of an empty street.
- **Lesson** Bind the canvas CSS extent and its overlay to the same logical coordinates. Device pixels only determine the drawing buffer.
- **Action** [Two viewport studies](https://github.com/jfvorwald/taskville/blob/8599f772383ce75f1ff498c33cdc388162096686/docs/ui/m11/workbench/main.js) and [the frame checks](https://github.com/jfvorwald/taskville/blob/8599f772383ce75f1ff498c33cdc388162096686/docs/ui/m11/checks/capture.mjs).

### L-244: A copied permission event cannot restore the held input
- **Date** 2026-12-23 · **Milestone** M11 · **Ticket** #565 · **Recorded by** lead
- **What happened** Replaying an open request into a second engine restores its record without the in-memory command the answer card needs.
- **Lesson** Pair the browser and subscribe to that project first. Send a synthetic raw request through the same engine's bridge and leave it connected until after the capture.
- **Action** [Isolated replay](https://github.com/jfvorwald/taskville/blob/8599f772383ce75f1ff498c33cdc388162096686/docs/ui/m11/checks/today/replay.ts).

### L-243: A single activity word can erase uncertainty
- **Date** 2026-12-23 · **Milestone** M11 · **Ticket** #564 · **Recorded by** lead
- **What happened** The watch example passed on a test classification while dropping the flag that marked it as a guess.
- **Lesson** When the allowed fields cannot express uncertainty, use Unknown. Do not promote an inference to a fact.
- **Action** #569 added a regression test and corrected the watch projection.

### L-242: CPU percent is not a stable measure of work on Apple Silicon
- **Date:** 2026-11-10 · **Milestone:** backlog · **Ticket:** #268, #561 · **Recorded by:** lead
- **What happened:** Idle CPU read 6.8 to 8.7% in the W1.01 profile and 14 to 18% a day later for the same work. The debugger showed retired instructions were flat; the profile ran on a loaded machine whose hot P-cores ran the work at about 3 GHz instead of about 2 GHz on E-cores.
- **Lesson:** Compare builds by retired instructions per second; report CPU % with the machine state (quiet or loaded) it was taken in.
- **Action:** measure.ts prints instructions/s and effective GHz (#562); decision #560.

### L-241: Browser timing tests need bounds relative to frames delivered and to when the loop started
- **Date:** 2026-11-10 · **Milestone:** backlog · **Ticket:** #548 · **Recorded by:** lead
- **What happened:** Idle pacer tests passed on an M1 and failed in CI, where ~80 WebGL files share SwiftShader: R3F mounted the pacer up to 1.5 s after `render()`, and frames arrived with 67 to 850 ms gaps.
- **Lesson:** Start settle waits from the loop's first render, and bound render counts by frames actually delivered, not wall-clock rates. Reproduce CI with the whole directory in parallel, not the file alone.
- **Action:** RenderPacer browser tests (#557).

### L-240: A timer that sleeps between frames must aim at the pacer's deadline
- **Date:** 2026-11-10 · **Milestone:** backlog · **Ticket:** #548 · **Recorded by:** lead
- **What happened:** The first idle sleep ran 50 ms from when the callback ran and dropped idle to 18.9 fps; aiming from the rAF time still missed frames on a 75 Hz display (roborev 7895).
- **Lesson:** Wake at the frame pacer's carried deadline minus its tolerance and a small margin, and poll per frame when a wake lands early.
- **Action:** `FramePacer.nextDeadline()` (#557).

### L-239: Guard hooks route harness and golden work to the test-writer or the lead
- **Date:** 2026-11-10 · **Milestone:** backlog · **Ticket:** #368, #561 · **Recorded by:** lead
- **What happened:** The implementer guard blocked golden regeneration (`vitest -u`) and any edit to tests/e2e/web/measure.ts, a measurement script under tests/.
- **Lesson:** Brief golden regeneration to the lead (review the diff) and anything under tests/ to the test-writer, even when it asserts nothing.
- **Action:** none, awareness only.

### L-238: A shared contract file lets dependent tickets start in parallel
- **Date:** 2026-11-08 · **Milestone:** M8 · **Ticket:** #463 · **Recorded by:** lead
- **What happened:** The lead pushed a design note and an `Importer` interface (3f20bb8) before any code; the Git importer, the transcript importer and the archive foundation branched from that commit and merged without conflicts.
- **Lesson:** When several tickets need a component none of them owns, write the interface and the design first, push it, and branch everyone from it.
- **Action:** docs/superpowers/specs/2026-11-08-imports-design.md; apps/engine/src/importers/types.ts.

### L-237: Red tests can be wrong in ways only green reveals
- **Date:** 2026-11-08 · **Milestone:** M8 · **Ticket:** #92, #463, #475 · **Recorded by:** lead
- **What happened:** Implementers found red tests that could never pass: a label used unescaped in a RegExp, `toHaveTextContent` used as a substring match (it is exact in this vitest), a controlled slider read without polling, tool events missing a required `agentId`, a row locator that matched the empty-list row.
- **Lesson:** Test-writers should run each new assertion against a hand-made passing fixture before handing over, and prefer web-first or polling matchers for anything async.
- **Action:** none, awareness only.

### L-236: Imported evidence must be scoped away from live evidence
- **Date:** 2026-11-08 · **Milestone:** M8 · **Ticket:** #463 · **Recorded by:** lead
- **What happened:** Review found import evidence written eagerly into the shared per-project store, where it could evict live bodies, shadow a live tool call id, or survive a failed import; later a crafted evidence id could reach the archive scope through the live route.
- **Lesson:** Keep imported data in its own scope end to end (storage key, budget, read route) and validate every component of an id that selects a scope.
- **Action:** #466, #484; follow-up #485.

### L-235: `mkdir` is only a lock where `mkdir` is atomic
- **Date:** 2026-11-08 · **Milestone:** M7 · **Ticket:** #472 · **Recorded by:** lead (M7.32, debugger)
- **What happened:** CI's ubuntu-26.04 ships uutils coreutils 0.8.0, whose `mkdir` can exit 0 for a directory that already exists, so two hook shims held the spool lock at once and corrupted the spool; it showed up as a flaky test 11 times over a week.
- **Lesson:** Confirm lock ownership with an exclusive create (`set -C` file, `O_EXCL`), and when a flake recurs after a fix, collect every CI failure message before patching.
- **Action:** #490.

### L-234: A test that starts failing with no related change may be a real race
- **Date:** 2026-11-08 · **Milestone:** M9 · **Ticket:** #459 · **Recorded by:** lead (M9.10)
- **What happened:** The LiveEvidenceWindow navigation test failed in the wave, alone, and then in CI on a docs-only PR, though nothing nearby had changed. Clock pinning ruled out a date dependency; a write trap on `scrollTop` showed the follow effect pinning over the reader's scroll whenever a render landed before the scroll event.
- **Lesson:** Treat a second consecutive failure as a product bug until proven otherwise, and instrument the shared state (here scroll writes) before blaming time or load.
- **Action:** #462.

### L-233: Fixing a stamping bug can break the tests that were written around it
- **Date:** 2026-11-08 · **Milestone:** M9 · **Ticket:** #453 · **Recorded by:** lead (M9.09)
- **What happened:** The breaks e2e backdated a sped-up demo to work around ahead-of-time stamps (L-230). Once the demo stamped at wall time, every event arrived already stale and the needs-you bubble window had passed. The spec now runs at speed 2 with deadlines measured from the producer start, and takes about 5.5 minutes.
- **Lesson:** When a ticket fixes a known quirk, grep for tests that compensate for it and plan their update in the same ticket. Measure e2e deadlines from a fixed start, not from the previous step.
- **Action:** #458; wave flake on the chatter count filed as #460.

### L-232: A seeded fuzz found what hand-written navigator cases missed
- **Date:** 2026-11-08 · **Milestone:** M9 · **Ticket:** #453 · **Recorded by:** lead (M9.09)
- **What happened:** The code review said the plaza fix covered only slot goals. About 120 hand-built home and spot variants all passed, but the existing seeded fuzz with short random steps found two failing seeds in 1,500. The general rule (a resting agent told to stay never stops on a held node) fixed both without a second reservation source.
- **Lesson:** For movement invariants, search seeds in the existing fuzz before hand-building scenarios, and fix the rule rather than the goal kind.
- **Action:** seeds 3590 and 44475 pinned in `navigator.break.test.ts` (#458).

### L-231: A port-trust check in shell must compare canonical origins
- **Date:** 2026-11-08 · **Milestone:** M7 · **Ticket:** #434 · **Recorded by:** lead (M7.30)
- **What happened:** The shim's new live-engine check compared `TASKVILLE_URL` with `engine.json` byte for byte. Hooks installed with `localhost` would have spooled forever against an engine that records `127.0.0.1` (roborev 7378). The security review also noted that Claude Code caches OTel helper output, so a per-call check cannot cover headers already handed out.
- **Lesson:** Canonicalize hosts before comparing, and document which guarantees depend on the caller re-running the check.
- **Action:** #456; `apps/cli/docs/hooks-security.md`.

### L-230: A sped-up demo stamps events ahead of wall time
- **Date:** 2026-11-07 · **Milestone:** M9 · **Ticket:** #443 · **Recorded by:** lead (M9.07)
- **What happened:** `taskville demo --speed N` timestamps events N times ahead of the wall clock, so wall-clock features (break delays, 4 s bubbles) started late or were missed in e2e.
- **Lesson:** Test wall-clock behavior with an in-process producer whose start time is set in the past, or at speed 1.
- **Action:** breaks.spec.ts does this; demo fix in #453.

### L-229: When one bug class keeps coming back, hand it to the debugger after the second patch
- **Date:** 2026-11-07 · **Milestone:** M9 · **Ticket:** #451 · **Recorded by:** lead
- **What happened:** Two agents sharing a plaza node came back in four roborev rounds (7314, 7331, 7349, 7351), each patched locally. The debugger found four claim mechanisms that every chooser checked differently and replaced them with one reservation source and a reconcile pass.
- **Lesson:** Treat a recurring class as one finding surviving its fixes: stop patching after the second round and root-cause it, as the review rules already say.
- **Action:** Fixed in #452 (plazaClaim, heldByOther, reconcile) with seeded invariant tests.

### L-228: Give long background runs an explicit timeout, or detach them
- **Date:** 2026-11-07 · **Milestone:** M7 · **Ticket:** #87 · **Recorded by:** lead
- **What happened:** Claude Code background shells stop at 30 minutes by default and at most 2 hours. The cache keepalive was stopped at the default, an earlier wave run hit the limit, and the live engine started for the owner is bounded by it.
- **Lesson:** Pass the longest timeout a run needs, run push-tier suites sequentially with a per-suite summary so a stop leaves partial results, and start anything meant to outlive the session outside the agent's shell.
- **Action:** M7.06 push tier ran this way in about 8 minutes (docs/tasks/M7.06.md).

### L-227: Confirm a hosted deploy with the owner before building it
- **Date:** 2026-11-07 · **Milestone:** M7 · **Ticket:** #86 · **Recorded by:** lead
- **What happened:** The roadmap named private staging, the spike recommended a Cloudflare Worker, and decision #415 accepted it by default, but when the first deploy needed an Access token the owner asked why Taskville was being deployed and held it (#432).
- **Lesson:** For a local-first product, a hosted environment is a scope choice. Ask for it explicitly, with its purpose and the cheaper local alternative, before building it, not when credentials are needed.
- **Action:** Decision #432; G7 summary asks whether to resume or drop hosted staging.

### L-226: `--home` picks the token, not the engine
- **Date:** 2026-11-07 · **Milestone:** M7 · **Ticket:** #85 · **Recorded by:** lead (roborev 7251, 7252)
- **What happened:** The runbook's restore checks and `unpair` omitted `--home`, and even with it, `--url` and `TASKVILLE_URL` win over the home's `engine.json` (`apps/cli/src/context.ts`), so a check could hit another engine.
- **Lesson:** Any procedure that names a non-default home must pass `--home` on every command and clear `TASKVILLE_URL`, and a rollback must call the old binary by path.
- **Action:** Fixed in docs/RUNBOOK.md (PR #429).

### L-225: Pin the platform in tests whose fixtures drop a platform binary
- **Date:** 2026-11-07 · **Milestone:** M7 · **Ticket:** #428 · **Recorded by:** lead (roborev 7242)
- **What happened:** After the lockfile guard learned the current platform, a fixture missing the linux-x64 binary passed on the Mac and would have failed on the Ubuntu runner.
- **Lesson:** When code depends on the host platform, take it as a parameter and pin it in every test; verify by forcing the default to the CI platform locally.
- **Action:** Done in PR #433.

### L-224: A bundler flattens the tree, so never derive a path from a module's own depth
- **Date:** 2026-11-07 · **Milestone:** M7 · **Ticket:** #421, #83 · **Recorded by:** Claude (lead)
- **What happened:** M7.26 set the release directory as `new URL("../../", import.meta.url)` in `commands/serve.ts`. Correct in a checkout, but rolldown puts every module in `bin/taskville.js`, so every installed release would have reported itself as a dev build, silently. roborev passed it; the code reviewer, told to check the bundled layout, caught it.
- **Lesson:** Resolve package paths from one module that sits at a fixed depth (`src/package-root.ts`), make the release build fail closed on any other `import.meta.url`, and test the installed package, not only the source layout.
- **Action:** #423 (package-root), #424 (bundle guard, installed `/health` test), #430 (clean-machine install check).

### L-223: Give the code reviewer the cross-ticket question roborev cannot see
- **Date:** 2026-11-07 · **Milestone:** M7 · **Ticket:** #421, #84 · **Recorded by:** Claude (lead)
- **What happened:** roborev passed M7.26 and found three mediums on M7.03; the specialist reviewers found the bundle path bug (M7.26), a missing builtin `unsorted` project that would freeze the staging page, and a per-request CPU cost three times the Workers Free limit (M7.03). Each came from a brief that named a concrete question beyond the diff.
- **Lesson:** Brief the code and security reviewers with the integration questions the diff alone cannot answer (other branch, deploy target limits, what the unchanged client expects).
- **Action:** none, awareness only.

### L-222: Cap review rounds on defense-in-depth checks and move the rest to a ticket
- **Date:** 2026-11-07 · **Milestone:** M7 · **Ticket:** #425 · **Recorded by:** Claude (lead)
- **What happened:** The release lockfile guard drew new mediums in every roborev round (keys, then integrity and importers, then omissions, then platform match). The real control is a fresh frozen install on a clean runner.
- **Lesson:** When each round finds a narrower bypass in a secondary check, merge the improvement at the cap and ticket the residue with the primary control named.
- **Action:** #426 merged; residue in #428.

### L-221: A workflow with only workflow_dispatch cannot run on its own PR
- **Date:** 2026-11-07 · **Milestone:** M7 · **Ticket:** #427 · **Recorded by:** Claude (lead)
- **What happened:** The new release workflow could not be dispatched before merge; its first real run would have been on main. A paths-limited `pull_request` trigger gave it a run on the PR, which failed at once on a duplicate lockfile match that local checks missed.
- **Lesson:** Give new workflows a paths-limited pull_request trigger so they run before merge.
- **Action:** #430.

### L-220: Watch the product with the session that builds it
- **Date:** 2026-11-06 · **Milestone:** M7 · **Ticket:** #412, #413 · **Recorded by:** Claude (lead)
- **What happened:** The owner watched the lead session work for minutes while the town showed it idle and named after the directory. Only classified tools set activity, so unclassified Bash calls and new prompts left a session idle; every main session was called "taskville".
- **Lesson:** Dogfood the live view during real work, not only with the demo; the demo exercises the mapped paths and hides the unmapped ones.
- **Action:** #416 and #417.

### L-219: A friendlier label can break the honesty rule
- **Date:** 2026-11-06 · **Milestone:** M7 · **Ticket:** #412 · **Recorded by:** Claude (lead)
- **What happened:** M7.23 relabelled activity `unknown` as "Working". roborev rated it High: the constitution keeps unknown source states visible as unknown, and an existing test said so ("never as Working"); the red phase rewrote that test.
- **Lesson:** When a red phase edits an existing assertion, treat it as a design change and check it against the constitution before green.
- **Action:** label change reverted in #416.

### L-218: A security tradeoff the lead accepts can still be wrong; let the reviewer overrule it
- **Date:** 2026-11-06 · **Milestone:** M7 · **Ticket:** #400 · **Recorded by:** Claude (lead)
- **What happened:** The lead accepted putting the one-time pairing code on the opener's argv (decision #408, default accepted). roborev 7127 rated it High: another local user can read the process list and exchange the code first for a persistent session. The fix (osascript stdin on macOS, 0600 redirect page elsewhere) was small.
- **Lesson:** Before accepting a credential-exposure tradeoff as a default, look for a channel that avoids it (stdin, a 0600 file); a cheap alternative usually exists.
- **Action:** #409; decision #408 closed.

### L-217: Normalizing argv before dispatch has to respect subcommands and last-wins order
- **Date:** 2026-11-06 · **Milestone:** M7 · **Ticket:** #399 · **Recorded by:** Claude (lead)
- **What happened:** M7.18 moved leading global options after the command name, which collided with subcommands (`--json project list`), then appended them at the end, which reversed precedence for repeated options. Two roborev rounds.
- **Lesson:** When reordering argv, insert leading globals before the first option of the remaining arguments, and test commands with subcommands, positional targets and repeated options.
- **Action:** #406.

### L-216: Pin the clock for one-shot animations in browser tests
- **Date:** 2026-11-06 · **Milestone:** M7 · **Ticket:** #402 · **Recorded by:** Claude (lead)
- **What happened:** A CrewHighlight test failed every time on the owner's Mac and passed in CI. A 450 ms one-shot hop was missed because SwiftShader draws on a loaded CPU came more than 450 ms apart.
- **Lesson:** Do not poll wall-clock one-shot animations with waitFor; pin `performance.now` (or whatever clock the code reads) per draw. Reproduce "fails only locally" with CPU hogs (`yes` processes).
- **Action:** #407.

### L-215: Call the domain's rule instead of copying it
- **Date:** 2026-11-04 · **Milestone:** M6 · **Ticket:** #79 · **Recorded by:** CTO (Opus 5.5)
- **What happened:** M6.07's crewRuns re-derived registration rules; each review found a new mismatch (guesses overwriting recorded links, dropped finishes) until it folded registrations through the domain's exported applyRegistration.
- **Lesson:** When the web needs a domain rule, export the domain function (export-only change) and call it; a copy drifts.
- **Action:** PR #358.

### L-214: Cap parallel full checks by machine load
- **Date:** 2026-11-04 · **Milestone:** M5 · **Ticket:** many · **Recorded by:** CTO (Opus 5.5)
- **What happened:** Seven workers plus roborev each ran `pnpm check`; load reached 150 and timing tests failed on most tickets, each needing a rerun and a judgement.
- **Lesson:** Above load average 20 workers skip `pnpm check` and CI decides; the lead runs the wave on an idle machine.
- **Action:** Worker briefs from 2026-11-04.

### L-213: A recurring CI failure in untouched code is a bug until proven a flake
- **Date:** 2026-11-04 · **Milestone:** M5 · **Ticket:** #365 · **Recorded by:** CTO (Opus 5.5)
- **What happened:** The shim spool concurrency test failed in CI on two PRs that touched only engine and web code; the debugger found a real stale-lock race that could corrupt hook events.
- **Lesson:** The second unexplained CI failure in unrelated code gets a debugger, not a rerun.
- **Action:** PR #371.

### L-212: A capture-phase handler inherits the rules of what it pre-empts
- **Date:** 2026-11-04 · **Milestone:** M6 · **Ticket:** #311 · **Recorded by:** CTO (Opus 5.5)
- **What happened:** Moving history's Escape to the capture phase with stopPropagation took Escape away from dialogs, which the city's own handler had respected.
- **Lesson:** When a handler moves earlier and stops events, test every rule the later handlers enforced (dialogs, text fields).
- **Action:** PR #354.

### L-211: A subset fold needs an equivalence test against the full fold
- **Date:** 2026-11-04 · **Milestone:** M5 · **Ticket:** #281 · **Recorded by:** CTO (Opus 5.5)
- **What happened:** Folding only an agent's indexed events diverged from the full fold through retention and late session entry; row-count bounds could not see it.
- **Lesson:** Any optimisation that folds part of a log ships with a test comparing its output to the full fold on fixtures built to hit every global rule.
- **Action:** PR #375 held pending decision #376.

### L-210: Grep every consumer before changing a wire format
- **Date:** 2026-11-04 · **Milestone:** M5 · **Ticket:** #285 · **Recorded by:** CTO (Opus 5.5)
- **What happened:** The lead chose idless feed frames for M5.15 and wrote that the web was unaffected; both web consumers dropped idless frames.
- **Lesson:** Before deciding a frame or payload scheme, grep every reader of that field in every app.
- **Action:** PR #351 round 2.

### L-209: A fetch budget for virtualized lists is per window, not per stream
- **Date:** 2026-11-03 · **Milestone:** M5 · **Ticket:** #341 · **Recorded by:** CTO (Opus 5.5)
- **What happened:** A per-group cap let five visible privacy search groups request 160 bodies against a 128-body cache; the fix, a lifetime ledger, then starved every new group at a live tail after about 64 calls.
- **Lesson:** Bound what the current window wants so it fits the cache, and let evicted bodies be fetched again; test a tail-following stream, not only a static view.
- **Action:** M5.24 round 5 (PR #343).

### L-208: Unknown counts get their own words
- **Date:** 2026-11-03 · **Milestone:** M5 · **Ticket:** #341 · **Recorded by:** CTO (Opus 5.5)
- **What happened:** "and N more" counted each unloaded search call as one filename, stating an unknown as fact (roborev high 6694).
- **Lesson:** Count only known items; report what was not loaded as a count of the thing you know (searches), in a separate line, and test both sides.
- **Action:** PR #343 round 3.

### L-207: Check where a payload is already masked before adding a redaction pass
- **Date:** 2026-11-03 · **Milestone:** M5 · **Ticket:** #342 · **Recorded by:** CTO (Opus 5.5)
- **What happened:** The M5.25 ticket asked the reducer to redact `resultSummary`, but ingest already masks every `agent.finished` field (`normalize.ts`), and the domain package cannot depend on adapters.
- **Lesson:** Before specifying redaction for a derived field, trace the source field through ingest; also grep fixtures for it, since a new field changes pinned goldens and needs a REDUCER_VERSION bump in the ticket's Owns.
- **Action:** Scope comment on #342; goldens and version bump in PR #346.

### L-206: Timing pins measure the wait, not the work around it
- **Date:** 2026-11-03 · **Milestone:** M6 · **Ticket:** #332 · **Recorded by:** CTO (Opus 5.5)
- **What happened:** A 150 ms bound on a seek that folds 1,250 events failed at 1,771 ms in a loaded `pnpm check`, though the lock wait it guarded was 30 ms.
- **Lesson:** Assert lock wait as locked minus an unlocked baseline in the same process, and confirm with a mutation that the bound still catches the regression.
- **Action:** PR #345 (`lockCost` helper, Math.min mutation check).

### L-205: Privacy as a deny-list leaks whatever it does not name
- **Date:** 2026-11-02 · **Milestone:** M5 · **Ticket:** #71 · **Recorded by:** CTO (Opus 5.5)
- **What happened:** Hide code first gated Edit and Write, then MultiEdit and NotebookEdit; each review round found another content-bearing path (Files tab, Bash stdout, Grep output, unknown tools, a crafted file_path).
- **Lesson:** A privacy control is one early branch that renders only known-safe fields, with a test that feeds unknown tool names and hostile inputs.
- **Action:** PR #331 round 4 made privacy deny-by-default; the remaining path channel is #338.

### L-204: Frame effects lose to frame callbacks registered later
- **Date:** 2026-11-02 · **Milestone:** M5 · **Ticket:** #66 · **Recorded by:** CTO (Opus 5.5)
- **What happened:** CrewHighlight's hover lift and dimming were erased every frame by SubagentCrew and AgentBlock callbacks that registered after it (any agent that spawns after load). Hand-made test groups hid it.
- **Lesson:** Effects layered over another system's per-frame writes apply at draw time, and their tests mount the real owning system after the effect.
- **Action:** PR #329 wraps the renderer's render; CrewHighlight.order tests pin both orders. Wrapper hardening is #337.

### L-203: Review findings need a test-writer round when the implementer cannot write tests
- **Date:** 2026-11-02 · **Milestone:** M5 · **Ticket:** #66, #67, #71 · **Recorded by:** CTO (Opus 5.5)
- **What happened:** The implementer's protect-tests hook (now enforced through Agent-tool workers) blocked test-first fixes for roborev findings, so each finding cost a test-writer round and a green round.
- **Lesson:** Batch every finding from a panel into one red round, and route to the test-writer immediately instead of letting the implementer stall.
- **Action:** Lead briefs after a failed panel name all findings for the test-writer at once.

### L-202: An open decision ticket outranks an old memory, until the owner answers
- **Date:** 2026-11-02 · **Milestone:** M5 · **Ticket:** #295 · **Recorded by:** CTO (Opus 5.5)
- **What happened:** A saved standing order said to admin-merge reviewed PRs, while #295 and L-198 recorded that the run-B lead declined. The lead asked the owner, who chose admin merge; nine reviewed PRs merged the same day.
- **Lesson:** When a saved permission conflicts with an open decision, ask once with the evidence and record the answer on the ticket.
- **Action:** #295 closed with the owner's answer; the merge memory notes the reconfirmation.

### L-201: Recorded UI success does not establish producer support
- **Date:** 2026-11-01 · **Milestone:** M6 · **Ticket:** #78 · **Recorded by:** CTO (Sol)
- **What happened:** A valid synthetic activity carried a task ID, while current Claude Code activity mapping does not. The UI worked for that fixture but remained unavailable for the primary source.
- **Lesson:** Check producer-to-domain provenance before claiming acceptance; missing relationships must stay unknown rather than guessed.
- **Action:** #325 D3 and #78 hold full acceptance. PR326 preserves the explicit-task path and missing-creation handling; adapter scope has not been expanded silently.

### L-200: Commit presentation baselines with successful state changes
- **Date:** 2026-11-01 · **Milestone:** M6 · **Ticket:** #74 · **Recorded by:** CTO (Sol)
- **What happened:** A failed seek seeded effect history from an undisplayed target; an older seek completion could also clear a newer seek's suppression.
- **Lesson:** Keep the displayed baseline until the read succeeds and fence each seek independently. Exercise actual renderer output on failed and overlapping reads.
- **Action:** PR327 source97fe8a8 adds both regressions, atomic baseline publication and per-seek tokens; panel6576 and independent reviews PASS. Main integration awaits #295.

### L-199: Ambient controls must account for changing host height
- **Date:** 2026-11-01 · **Milestone:** M6 · **Ticket:** #77 · **Recorded by:** CTO (Sol)
- **What happened:** An isolated Back to live test missed the existing header. A fixed offset cleared the default header but failed after global project chips wrapped.
- **Lesson:** Test the real host with changing content, including actual click reachability; position dependent controls from the rendered host bounds.
- **Action:** PR324 adds full SceneRoot default/wrapped-header and single-audio-connection coverage. Source dacc4a1, panel6549 and specialist reviews pass; main integration awaits #295.

### L-198: Current owner instructions govern restricted merges
- **Date:** 2026-11-01 · **Milestone:** M5 · **Ticket:** #295 · **Recorded by:** CTO (Sol)
- **What happened:** L-194 records an earlier assistant's claim about a standing admin-bypass order. The current owner authorization explicitly says to record enforced merge restrictions and continue independent work.
- **Lesson:** An older assistant-authored claim does not override the current owner instruction. Record normal merge refusals and use only currently authorized paths. This supplements L-194 for the present run.
- **Action:** #295 remains open for blocked main merges. PR322 used a normal merge into M5.02; no protection/configuration changes or admin bypass.

### L-197: Review approval follows the exact source tree
- **Date:** 2026-11-01 · **Milestone:** M5 · **Ticket:** #314 · **Recorded by:** CTO (Sol)
- **What happened:** Independent source reviews passed while a later required panel still found a collapsed-completion lifecycle gap. Older-head CI notifications also arrived after source corrections.
- **Lesson:** Preserve every concrete finding until code and regressions resolve it. Associate approvals and CI with exact commits, and recheck substantive follow-ups.
- **Action:** PR322 records source fcc7638, panel6532, bounded specialist rechecks and exact final-head CI. Broader browser timing failure and isolated retry remain reported.

### L-196: Accessible rows must follow represented lifecycle
- **Date:** 2026-11-01 · **Milestone:** M5 · **Ticket:** #314 · **Recorded by:** CTO (Sol)
- **What happened:** A finished bot stayed represented by a crew marker while premature anchor removal dropped its keyboard row. Cached attention also left closed requests labeled Needs you.
- **Lesson:** Retain the actual agent's marker and accessible row until its tracked return/fade ends, while deriving status from current attention.
- **Action:** Fixed and regression-tested in PR322, merged into parent M5.02. Issue#314 remains open pending main integration.

### L-195: Under a heavily loaded machine, browser suites flake in bulk
- **Date:** 2026-11-01 · **Milestone:** M4 · **Ticket:** #75 · **Recorded by:** lead (CTO session, M4.RT)
- **What happened:** The M4 wave run had 10 browser failures across 8 files; every file passed alone. Engine memory, watcher and state tests also timed out at 5 s twice each during ticket checks.
- **Lesson:** Run the wave suite when workers are idle; a third timeout of the same test gets a fix or quarantine ticket.
- **Action:** Recorded in the M4 retro.

### L-194: A merge policy rule is not a blocker when the owner has named the path
- **Date:** 2026-11-01 · **Milestone:** M4 · **Ticket:** #295 · **Recorded by:** lead (CTO session, M4.RT)
- **What happened:** While Claude was rate limited, a Codex session treated ruleset 26292102 as a blocker and held 10 ready PRs; the owner's standing order is to merge with gh pr merge --admin through that ruleset's admin bypass.
- **Lesson:** Check the owner's standing orders (memory) before opening a decision ticket about merging.
- **Action:** Resolved on #295; 10 PRs merged at 15:05 EST.

### L-193: biome format rewrites \u escapes into invisible literal characters
- **Date:** 2026-11-01 · **Milestone:** M4 · **Ticket:** #309 · **Recorded by:** lead (CTO session, M4.RT)
- **What happened:** Formatting test files with \u escapes for invisible characters turned them into literal characters; another hand edit then broke line length and CI.
- **Lesson:** Run biome format, then restore escapes, then run biome check on the file before committing.
- **Action:** Awareness; seen in M4.07 and M4.17.

### L-192: CI's pnpm minimumReleaseAge rejects same-day dependency releases
- **Date:** 2026-11-01 · **Milestone:** M5 · **Ticket:** #64 · **Recorded by:** lead (CTO session, M4.RT)
- **What happened:** @tanstack/react-virtual 3.14.25 (published the same day) failed --frozen-lockfile in CI.
- **Lesson:** Pin to a release older than the policy window; never add exclusions to pass CI.
- **Action:** Pinned 3.14.24 in M5.06.

### L-191: A live permission e2e writes user config through the folder-trust dialog
- **Date:** 2026-11-01 · **Milestone:** M4 · **Ticket:** #289 · **Recorded by:** lead (CTO session, M4.RT)
- **What happened:** An interactive claude session in a new folder writes a trust entry into ~/.claude.json.
- **Lesson:** Treat live Claude Code e2e runs as user-config changes; build a replay e2e first.
- **Action:** Decision #289; replay e2e merged in #308.

### L-190: Two failed fix rounds on the same timing bug means the debugger, not a third guess
- **Date:** 2026-11-01 · **Milestone:** M4 · **Ticket:** #55 · **Recorded by:** lead (CTO session, M4.RT)
- **What happened:** M4.09's cue-versus-suspend bug survived two implementer rounds; the Opus debugger replaced two park paths with one deadline in one round.
- **Lesson:** Hand timing and virtualization bugs to the debugger after the second failed round.
- **Action:** Applied in M4.09 and M5.06.

### L-189: roborev keeps finding new valid issues each round; stop with pins, not more rounds
- **Date:** 2026-11-01 · **Milestone:** M4 · **Ticket:** #52 · **Recorded by:** lead (CTO session, M4.RT)
- **What happened:** M4.03 saw new findings on 7 panel rounds; M4.09 and M5.06 behaved the same.
- **Lesson:** After one review and one confirm round, defer remaining non-critical findings to follow-up tickets with a red-test contract.
- **Action:** Follow-ups #285, #286, #293, #313, #314, #311, #312.

### L-188: Rebuttals that contradict the architecture's literal text go to the lead
- **Date:** 2026-11-01 · **Milestone:** M4 · **Ticket:** #52 · **Recorded by:** lead (CTO session, M4.RT)
- **What happened:** An implementer's rebuttal on M4.03 (session.open needs only a recorded request) survived one roborev round and returned as high.
- **Lesson:** Implementers escalate disputes with ARCHITECTURE.md to the CTO instead of answering them with roborev respond.
- **Action:** Applied from M4.03 on.

### L-187: Copy-paste text is an execution surface
- **Date:** 2026-11-01 · **Milestone:** M4 · **Ticket:** #309 · **Recorded by:** lead (CTO session, M4.RT)
- **What happened:** The action card's Open session copy-only text carried a recorded cwd into a terminal paste; a cwd with ';' ran a second command.
- **Lesson:** Single-quote every value in text meant for a shell paste; keep display marking and copy stripping as separate character sets.
- **Action:** Fixed in M4.17 (#310).

### L-186: Re-surface owner decisions deferred 'until M4' when M4 lands
- **Date:** 2026-11-01 · **Milestone:** M4 · **Ticket:** #198 · **Recorded by:** lead (CTO session, M4.RT)
- **What happened:** M4.11's cross-ticket review found that #198's latent same-user session path became live once browser sessions got the command scope; per-ticket reviews had not flagged it.
- **Lesson:** At a milestone's security review, list every open decision whose default was 'safe until this milestone' and re-ask.
- **Action:** Flagged at the top of the G4 summary; note on #198.

### L-185: The orchestrator can perturb local-port tests
- **Date:** 2026-11-01 · **Milestone:** M4 · **Ticket:** #272 · **Recorded by:** lead (CTO session, M4.RT)
- **What happened:** The shim test flake was T3 Code probing every new local listening port with GET / about every 3 s; the stand-in servers counted those probes.
- **Lesson:** Count only the client under test (e.g. curl requests) in local-port harnesses.
- **Action:** Fixed in M4.12 (#276).

### L-184: T3 delegate_task children do not load the owner's agent definitions
- **Date:** 2026-11-01 · **Milestone:** M4 · **Ticket:** #231 · **Recorded by:** lead (CTO session, M4.RT)
- **What happened:** The first M4 workers ran through T3 delegate_task; they had no role definitions or hooks. The owner asked to fix it.
- **Lesson:** Use the native Agent tool with subagent_type and worktree isolation; verify a hook (e.g. protect-tests) is active.
- **Action:** Switched on 2026-11-01; recorded in the run B record.

### L-183: Every roborev fix made in a green phase needs a test-writer pin afterwards
- **Date:** 2026-11-01 · **Milestone:** M4 · **Ticket:** #62 · **Recorded by:** lead (CTO session, M4.RT)
- **What happened:** Implementers cannot write tests (protect-tests hook), so roborev fixes landed untested on almost every M4 to M6 ticket; reviews then blocked on them, and several pins found real bugs (e.g. M6.03's lost 'Sent, unconfirmed').
- **Lesson:** Budget a pin round after every green phase that fixed findings; list 'untested fix commits' in each report.
- **Action:** Applied as standard practice from M4.08 on.

### L-182: A ticket's fake adapter can hide the shipped default's semantics
- **Date:** 2026-11-01 · **Milestone:** M4 · **Ticket:** #49 · **Recorded by:** lead (CTO session, M4.RT)
- **What happened:** M4.08's red tests injected a fake execFile, so the real default (await exit vs launch) was never exercised; the code review caught it after the implementer rebutted roborev with 'the tests pin it'.
- **Lesson:** Pin real adapters against harmless real programs, not only fakes.
- **Action:** Pinned in M4.08 (#273).

### L-181: A brew upgrade of claude-code deletes the binary path that teammate spawns use
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** none · **Recorded by:** lead (CTO session)
- **What happened:** After a brew upgrade, four M3 workers died at launch (status 127) while the Agent tool reported success.
- **Lesson:** Restart the lead after a Claude upgrade (`claude --continue`), and check pane liveness after each spawn.
- **Action:** memory note (restart-lead-after-claude-upgrade).

### L-180: The auto-mode classifier blocks gh pr merge --admin without an owner instruction
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** none · **Recorded by:** lead (CTO session)
- **What happened:** The classifier blocked `gh pr merge --admin` and ruleset edits (26292100, 26292102), and merges stalled for about three hours.
- **Lesson:** Get an explicit owner standing order for merging reviewed, green PRs before the merge step.
- **Action:** Owner standing order to merge own reviewed PRs with --admin (2026-10-31).

### L-179: Chained merge-commit PRs on integration bases work without force pushes
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** none · **Recorded by:** lead (CTO session)
- **What happened:** Tickets were built on integration bases (87691b5, 81f7258, 6ea33b3) and merged as a chain. Cross-ticket conflicts were only mount lines, but other tickets' interface changes broke tests: LabelSprite props, OverlayRoot needing a SessionProvider, and the settings store listener against a stubbed window.
- **Lesson:** Expect interface changes from earlier chain steps to break later tests, and fix them inside the chain.
- **Action:** PRs #238 to #267.

### L-178: The e2e suite shared one engine, so pairing codes ran out and demo agents leaked
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** none · **Recorded by:** lead (CTO session)
- **What happened:** Single-use pairing codes ran out (`taskville serve` keeps only five) and demo agents leaked across specs. CI web-smoke failed from M3.06 onward.
- **Lesson:** Run one engine per spec file, and issue the running spec's codes last.
- **Action:** #255 (one engine per spec file).

### L-177: roborev pre_merge panels on each chain step found medium findings after ticket reviews passed
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** none · **Recorded by:** lead (CTO session)
- **What happened:** Panels on each chain step found 15 medium findings: a sync abort race, instanced meshes lost on theme switch, settings and theme wiring, and test robustness.
- **Lesson:** Run a pre_merge panel on each chain step; ticket-level review does not catch cross-ticket interactions.
- **Action:** #256, #257, #258, #237.

### L-176: The M3.13 celebrations pixel check never verified particles
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #45 · **Recorded by:** lead (CTO session)
- **What happened:** The screenshot landed after a 700 ms effect, and the tolerance matched scenery. A negative control found 229 false pixels.
- **Lesson:** Give each e2e pixel assertion a negative control, and do not assert on a timing-dependent frame.
- **Action:** Replaced by a deterministic burst.browser.test.tsx (M3.13 6d82536).

### L-175: A minifier keeps code behind a function-wrapped import.meta.env check
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #233 · **Recorded by:** lead (CTO session)
- **What happened:** A gate written as a function left test hooks in the production bundle. Only a literal comparison at the use site was dead-code eliminated.
- **Lesson:** Write `import.meta.env.VITE_TV_TEST_HOOKS === "1"` literally at each guard, and grep the built bundle to confirm.
- **Action:** #233 (M3.19).

### L-174: Browser test flakes came from software WebGL stalls, not rAF throttling
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #263 · **Recorded by:** lead (CTO session)
- **What happened:** SwiftShader, shared by parallel test pages, stalled for 4 to 4.5 s. The page stayed visible and rAF ran at 60 Hz until the stall.
- **Lesson:** Do not cap waits at `vi.waitFor`'s 1 s default or count fixed frames; wait on a condition with a generous bound.
- **Action:** #263.

### L-173: Reviewer and debugger agents cannot run tests or create files under their guards
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** none · **Recorded by:** lead (CTO session)
- **What happened:** The lead ran the checks and wrote the reports for the reviewer and debugger.
- **Lesson:** Brief reviewers with the lead's check results.
- **Action:** none, awareness only (practice: the lead supplies check results in each review brief).

### L-172: Worker handoffs over about 16,000 characters were truncated in delivery
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** none · **Recorded by:** lead (CTO session)
- **What happened:** Long handoffs were truncated in delivery several times.
- **Lesson:** When a handoff arrives cut off, ask for a short resend.
- **Action:** Briefs now cap handoff length (lead practice; no link).

### L-171: The close-worker script's ls-remote pattern also matches m3/<KEY> chain branches
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** none · **Recorded by:** lead (CTO session)
- **What happened:** Once chain branches existed, the `ls-remote --heads` pattern matched them and the script refused to run.
- **Lesson:** Check the script's match pattern before relying on it with chain branches.
- **Action:** none, awareness only (owner's script).

### L-170: Static file serving must be tested on a real socket
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #26 · **Recorded by:** M3.01 report (agent not named)
- **What happened:** hono `serveStatic` followed symlinks out of the web directory and served dotfiles. `app.request("/../x")` normalizes `..` before the app sees it, so the traversal test passed vacuously.
- **Lesson:** Test traversal with a real-socket request and a raw request line. Check the resolved path against hidden files too, since a public-looking symlink can point to a hidden file.
- **Action:** PR #229 (own static handler in apps/engine/src/http/static.ts).

### L-169: Mount catch-all static handlers with app.use, not app.get("*")
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #26 · **Recorded by:** M3.01 report (agent not named)
- **What happened:** `app.get("*")` added a route-table entry that the CLI route-table test pins.
- **Lesson:** Use `app.use` so the static handler stays out of the pinned route table.
- **Action:** PR #229.

### L-168: Do not clear a pairing code before the exchange can be retried
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #26 · **Recorded by:** M3.01 report (agent not named)
- **What happened:** The code was cleared from the address bar before the exchange, so a network failure could not be retried. A link pasted into the same tab fires only `hashchange`.
- **Lesson:** On failure, ask for a new link rather than offering a retry that cannot work, and listen for `hashchange`.
- **Action:** PR #229.

### L-167: An async check that can delete state must delete only what it checked
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #26 · **Recorded by:** M3.01 report (agent not named)
- **What happened:** A 401 check on a stored session could delete a newer session. The second panel found it after a fix added a second way to start an attempt.
- **Lesson:** Delete only the state the check read, and drop the result of a superseded attempt.
- **Action:** PR #229.

### L-166: Vite types CSS Module lookups as index signatures
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #26 · **Recorded by:** M3.01 report (agent not named)
- **What happened:** With `noUncheckedIndexedAccess`, CSS Module class lookups become `string | undefined`.
- **Lesson:** Turn that one flag off for the web package rather than guarding each lookup.
- **Action:** none, awareness only.

### L-165: Vitest Browser Mode needs the Chromium revision that matches the installed Playwright
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #26 · **Recorded by:** M3.01 report (agent not named)
- **What happened:** The first browser run after an install failed one test with a React context error and passed on the next run. The cause was not found.
- **Lesson:** After a Playwright bump, run `pnpm exec playwright install chromium`, and record any one-off browser failure with its text.
- **Action:** none, awareness only.

### L-164: A web workspace package must declare a dependency before it can import it
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #30 · **Recorded by:** M3.02 report (agent not named)
- **What happened:** `apps/web/package.json` lacked `@taskville/domain` and `@taskville/protocol`, so `src/data/domain.ts` used relative paths.
- **Lesson:** Keep one import seam file, so adding the dependency is a one-file change.
- **Action:** none, awareness only (wiring left for the lead).

### L-163: A fake engine that replays real reducer state can assert no gap or duplicate by hash
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #30 · **Recorded by:** M3.02 report (agent not named)
- **What happened:** The data-layer test replayed a real event log through a fake engine and compared state hashes.
- **Lesson:** Assert gap-free, duplicate-free sync against replayed reducer state, not hand-built expectations.
- **Action:** none, awareness only.

### L-162: Keep geometry in pure .ts modules so node tests can cover it
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #31 · **Recorded by:** M3.03 report (agent not named)
- **What happened:** Projection, collision and registry logic lived in pure modules, testable in node without a browser. The React layer stayed thin.
- **Lesson:** Put logic in pure modules, and leave browser tests for the React layer.
- **Action:** none, awareness only.

### L-161: elementFromPoint assertions need element identity, not textContent
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #31 · **Recorded by:** M3.03 report (agent not named)
- **What happened:** A wrapper that contains the text matched a textContent assertion.
- **Lesson:** Assert the element returned by `document.elementFromPoint` by identity.
- **Action:** none, awareness only.

### L-160: Biome's noComponentHookFactories flags fixtures built inside test helpers
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #31 · **Recorded by:** M3.03 report (agent not named)
- **What happened:** Biome flagged fixture components built inside test helper functions.
- **Lesson:** Use a targeted `biome-ignore` with a reason.
- **Action:** none, awareness only.

### L-159: Playwright alone serves a stale dist
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #32 · **Recorded by:** M3.04 report (agent not named)
- **What happened:** The scaffold e2e script builds before it tests, but `playwright test` on its own serves the old dist, so the screenshot did not change.
- **Lesson:** Rebuild after a visual change before running e2e.
- **Action:** none, awareness only.

### L-158: The fixed e2e port collides between parallel workers
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #32 · **Recorded by:** M3.04 report (agent not named)
- **What happened:** Port 4817 in the scaffold Playwright config is shared by every worker running e2e.
- **Lesson:** Set `E2E_PORT` to a free port for each run.
- **Action:** none, awareness only.

### L-157: Dark albedos render near-black under ACES tone mapping
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #32 · **Recorded by:** M3.04 report (agent not named)
- **What happened:** With default ACES tone mapping and ambient light 1, albedos near #2b3340 rendered almost black.
- **Lesson:** Use mid-grey albedos for ground that must read against a dark scene.
- **Action:** none, awareness only.

### L-156: drei Html labels lose the first label under StrictMode
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #33 · **Recorded by:** M3.05 report (agent not named)
- **What happened:** drei `Html` labels lost their first label when React runs effects twice, and the app uses StrictMode.
- **Lesson:** Use a canvas-texture sprite per agent instead; it needs no DOM.
- **Action:** none, awareness only.

### L-155: page.screenshot in a vitest browser test captures the whole page
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #33 · **Recorded by:** M3.05 report (agent not named)
- **What happened:** `page.screenshot` saves relative to the test file and captures the whole page.
- **Lesson:** Screenshot a `data-testid` element instead.
- **Action:** none, awareness only.

### L-154: A navigator that owns no clock is testable with a fake clock
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #36 · **Recorded by:** M3.06 report (agent not named)
- **What happened:** `tick(nowMs)` with fixed substeps let every rule run in node, including a frame-by-frame determinism check.
- **Lesson:** Give simulation logic an explicit clock input.
- **Action:** none, awareness only.

### L-153: Mutual-yield rules need a tie-break that also makes room
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #36 · **Recorded by:** M3.06 report (agent not named)
- **What happened:** "The smaller id goes" let the winner walk through the loser.
- **Lesson:** Back the loser off along its own street.
- **Action:** none, awareness only.

### L-152: Agents spawned at one point walk in lockstep and cannot be separated
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #36, #257 · **Recorded by:** M3.06 report (agent not named)
- **What happened:** Agents spawned at one point in one sync shared a path, and no "ahead" check could separate them (M3.06). A subagent with no destination never walks, so spawn placement alone kept siblings apart (M3.24).
- **Lesson:** Use distinct spawn points.
- **Action:** none, awareness only.

### L-151: Run the CLI in process from a Playwright spec
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #36 · **Recorded by:** M3.06 report (agent not named)
- **What happened:** Calling the CLI's `run([...], io)` in process drove the real demo producer against the e2e engine.
- **Lesson:** Use in-process `run()` for e2e setup, once the harness shares its home.
- **Action:** none, awareness only.

### L-150: Theme tokens need a color rule, not just key names
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #37 · **Recorded by:** M3.07 report (agent not named)
- **What happened:** The 3D side (three.js `Color`) and CSS needed the same values.
- **Lesson:** Test that every theme color is `#rrggbb`.
- **Action:** none, awareness only.

### L-149: Theme modules must not import core/index.ts
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #37 · **Recorded by:** M3.07 report (agent not named)
- **What happened:** The registry imports the themes, so the reverse import would be a cycle.
- **Lesson:** Import from `core/contract.ts` in theme modules.
- **Action:** none, awareness only.

### L-148: The accent height rule caps a chimney at about 2.9 m
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #41 · **Recorded by:** M3.08 report (agent not named)
- **What happened:** The rule (building height + 3 m) caps a chimney at about 2.9 m above the roof.
- **Lesson:** A taller stack needs a contract change, not a theme tweak.
- **Action:** none, awareness only.

### L-147: Theme screenshots need a theme hook; swapping the default is the workaround
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #41, #43, #235 · **Recorded by:** M3.08 report (agent not named)
- **What happened:** Nothing let a screenshot run pick a theme (M3.08), so per-theme screenshots needed a temporary default swap (M3.10). After the theme moved to the settings store, reordering `THEMES` stopped selecting a theme, and four screenshots came out byte-identical (M3.21).
- **Lesson:** For a screenshot run, swap `DEFAULT_SETTINGS.theme`. A `?theme=` hook or an exposed controller would make per-theme screenshots reproducible.
- **Action:** none, awareness only.

### L-146: Check each theme once in the real render
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #42 · **Recorded by:** M3.09 report (agent not named)
- **What happened:** A near-white token still reads grey under the shared lights.
- **Lesson:** Check each theme once in the real render, not by palette alone.
- **Action:** none, awareness only.

### L-145: sips -c silently ignores --cropOffset
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #42 · **Recorded by:** M3.09 report (agent not named)
- **What happened:** `sips -c` with `--cropOffset` left the full image.
- **Lesson:** Crop with a Playwright `clip` screenshot of the file.
- **Action:** none, awareness only.

### L-144: git commit -a skips untracked files
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #43 · **Recorded by:** M3.10 report (agent not named)
- **What happened:** A new theme folder was left out of a commit that already registered it.
- **Lesson:** Run `git status` before every commit.
- **Action:** none, awareness only.

### L-143: Raycaster needs matrixWorld current in unit tests
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #38 · **Recorded by:** M3.11 report (agent not named)
- **What happened:** Without `updateMatrixWorld(true)`, every object tests at the origin, so a pick can pass by coincidence.
- **Lesson:** Call `updateMatrixWorld(true)` in unit-test scenes.
- **Action:** none, awareness only.

### L-142: Read a point's screen position from the running scene
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #38 · **Recorded by:** M3.11 report (agent not named)
- **What happened:** A test recomputed a screen position from camera math that disagreed with the drawn camera, so it passed against the wrong camera.
- **Lesson:** Ask the scene for the anchor projection instead of recomputing it in the test.
- **Action:** none, awareness only.

### L-141: Fade a building by cloning its material, not changing the shared one
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #38 · **Recorded by:** M3.11 report (agent not named)
- **What happened:** Buildings share per-tone materials. Instanced windows cannot be faded per building.
- **Lesson:** Clone per building on first fade and swap. Scale a building's instances to zero instead of fading instanced windows.
- **Action:** none, awareness only.

### L-140: On macOS, sed -i needs an empty suffix argument
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #38 · **Recorded by:** M3.11 report (agent not named)
- **What happened:** Without the empty suffix, the next path was read as the sed script.
- **Lesson:** Use `sed -i ''`.
- **Action:** none, awareness only.

### L-139: First paint of the WebGL canvas can exceed Playwright's 5 s default under load
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #38 · **Recorded by:** M3.11 report (agent not named)
- **What happened:** Other workers loading the machine pushed first paint past the default.
- **Lesson:** Give the first `toBeVisible` on the canvas a longer timeout.
- **Action:** none, awareness only.

### L-138: A fixed-clock browser makes time-of-day visuals reproducible
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #44 · **Recorded by:** M3.12 report (agent not named)
- **What happened:** `page.clock.setFixedTime` with `timezoneId` fixed the time of day in e2e, with no app test hook.
- **Lesson:** Use the fixed clock for time-of-day visuals.
- **Action:** none, awareness only.

### L-137: A lighting ticket should own where its lights are declared
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #44 · **Recorded by:** M3.12 report (agent not named)
- **What happened:** Ambient and sun lights declared in `SceneRoot` and `CityScene` could not be driven from the lighting folder.
- **Lesson:** Give the lighting ticket ownership of the light declarations.
- **Action:** none, awareness only.

### L-136: Charge a rate limit for what was shown, not what was wanted
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #45 · **Recorded by:** M3.13 report (agent not named)
- **What happened:** The trigger rules are pure, but the renderer knows whether something could be drawn. An undrawn celebration started the 2 s window.
- **Lesson:** The renderer reports back through a callback, and the rate limit is charged only when it draws.
- **Action:** none, awareness only.

### L-135: Filter old facts before any state tracking
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #45 · **Recorded by:** M3.13 report (agent not named)
- **What happened:** Imported and late events could arm or clear a shimmer.
- **Lesson:** Filter them at the top of the rules, before state tracking.
- **Action:** none, awareness only.

### L-134: A component library can drop an ARIA attribute silently
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #46 · **Recorded by:** M3.14 report (agent not named)
- **What happened:** A library component dropped an ARIA attribute passed to it.
- **Lesson:** Assert the attribute on the rendered DOM, and prefer the library's own selection state.
- **Action:** none, awareness only.

### L-133: React Aria inputs are visually clipped inside their label
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #39 · **Recorded by:** M3.15 report (agent not named)
- **What happened:** Radio and switch inputs render clipped inside their `<label>`.
- **Lesson:** In component tests, click the label text, then assert on the role.
- **Action:** none, awareness only.

### L-132: Do not give a React Aria group both aria-label and a Label child
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #39 · **Recorded by:** M3.15 report (agent not named)
- **What happened:** The name doubled ("Day and night Day and night"), and `getByRole` by name missed it. A Switch label with a note also ran the note into the name.
- **Lesson:** Use `aria-label` for the name and `aria-describedby` for the note.
- **Action:** none, awareness only.

### L-131: Clear the queued flag when a walker leaves a line
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #232 · **Recorded by:** M3.18 report (agent not named)
- **What happened:** A walker skipped at the head of a line kept a stale `queued` flag, and later "still in line" tests trusted it.
- **Lesson:** Clear the flag at the point of removal.
- **Action:** none, awareness only.

### L-130: Share a value between sibling components through a small module store
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #234 · **Recorded by:** M3.20 report (agent not named)
- **What happened:** `DayNightLighting` is a sibling of `ThemedCity` and could not reach materials created inside `CityScene`. A module store in `materials.ts` carries the emissive level.
- **Lesson:** Keep the dependency one-way: lighting imports buildings, never the reverse, since themes imports buildings.
- **Action:** none, awareness only.

### L-129: The palette flip at nightness 0.5 is a visible step
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #234 · **Recorded by:** M3.20 report (agent not named)
- **What happened:** The emissive level is continuous, but the theme palette flips day to night at nightness 0.5, so the glow color steps (cyberpunk lamp #5fe3ff to #9af5ff).
- **Lesson:** Blend day and night palettes by nightness if the step matters. M3.20 did not fix it.
- **Action:** none, awareness only (the report files no follow-up ticket).

### L-128: E2E_SCREENSHOT is resolved against apps/web
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #235 · **Recorded by:** M3.21 report (agent not named)
- **What happened:** A relative `E2E_SCREENSHOT` path resolves against `apps/web`, not the repo root.
- **Lesson:** Pass an absolute path.
- **Action:** none, awareness only.

### L-127: A prop default that falls back hides missing wiring
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #237 · **Recorded by:** M3.22 report (agent not named)
- **What happened:** Both components worked in isolation. Only a test on the mount point (`CityRoot`) caught that the settings value never arrived.
- **Lesson:** Test wiring at the mount point.
- **Action:** #237.

### L-126: toHaveTextContent cannot match a regex in vitest-browser 5.0.5
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #256 · **Recorded by:** M3.23 report (agent not named)
- **What happened:** `toHaveTextContent` compares `String(t)` for equality, so a regex argument can never pass and fails typecheck.
- **Lesson:** Use `toMatchTextContent` for regex matches.
- **Action:** none, awareness only.

### L-125: Check the abort signal after every await in the sync loop
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #256 · **Recorded by:** M3.23 report (agent not named)
- **What happened:** The sync loop did not check `signal.aborted` after awaits, which left an abort race.
- **Lesson:** Check the signal after every await, and cancel the SSE reader on abort.
- **Action:** #256.

### L-124: Instanced meshes rebuild when their geometry or material changes
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #257 · **Recorded by:** M3.24 report (agent not named)
- **What happened:** React Three Fiber rebuilds an instanced mesh when either constructor argument changes, so per-instance data written in an effect keyed on the data alone was lost on a theme switch.
- **Lesson:** Write per-instance data in a ref callback, which runs with the new mesh.
- **Action:** #257.

### L-123: Raycasting ignores visible
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #257 · **Recorded by:** M3.24 report (agent not named)
- **What happened:** Hidden objects still got picked.
- **Lesson:** Picking has to check the object and its ancestors for visibility itself.
- **Action:** #257.

### L-122: Gate hover repicks on pointer presence and not dragging
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #257 · **Recorded by:** M3.24 report (agent not named)
- **What happened:** A camera change from a drag, or with the pointer outside the canvas, repicked hover on every move.
- **Lesson:** Repick only while the pointer is inside the canvas and not dragging.
- **Action:** #257.

### L-121: A panel in a clipped, absolutely sized slot needs its own scroll container
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #258 · **Recorded by:** M3.25 report (agent not named)
- **What happened:** The expanded settings panel ran past the clipped sidebar slot at short viewports.
- **Lesson:** Set max-height 100% and min-height 0 down the flex chain.
- **Action:** #258.

### L-120: A store that skips unchanged values cannot drive a system that can diverge
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #258 · **Recorded by:** M3.25 report (agent not named)
- **What happened:** The theme picker showed the stored theme, not the one in use, and re-choosing the stored theme did nothing.
- **Lesson:** Apply the choice to the controller directly, and store it as well.
- **Action:** #258.

### L-119: Drive frames by hand in animation tests
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #263 · **Recorded by:** M3.26 report (agent not named)
- **What happened:** The work-loop test waited on wall time. Driving 20 ms frames with `advance()` made it deterministic.
- **Lesson:** Use `frameloop="never"` and `advance()` for animation over time. Otherwise wait on a condition (root exists, a frame was drawn) with a generous bound.
- **Action:** #263.

### L-118: Unrelated tests time out when parallel workers load the machine
- **Date:** 2026-10-31 · **Milestone:** M3 · **Ticket:** #26, #30, #31, #234, #257 · **Recorded by:** M3.01 report (agent not named)
- **What happened:** Tests unrelated to each ticket hit 5 s timeouts under parallel workers (load average reached 61 in M3.01) and passed when re-run alone. Each was logged as a load flake.
- **Lesson:** Re-run a load timeout once, alone, and log it as a flake. A second failure is a finding.
- **Action:** none, awareness only.

### L-117: A usage-limit cutoff mid-wave leaves state that only live GitHub can reconcile
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** none · **Recorded by:** lead (M2.RT)
- **What happened:** The first M2 lead session hit its usage limit with M2.10 committed but unreported, M2.19 assigned but never started, M2.18's correction unpushed, and STATUS behind seventeen merges. Recovery and this resume reconciled from GitHub, refs and worktrees before assigning anything.
- **Lesson:** Read the live usage display before assigning, set a stop time in every brief, and have each worker push a checkpoint and hand off before the cutoff, so an interruption leaves pushed branches, not local state.
- **Action:** Stop times and handoff block in the resume worker brief; usage policy approved by the owner (RECOVERY-2026-10-31).

### L-116: Generic workers inherit the lead's model unless every assignment names one
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** none · **Recorded by:** lead (M2.RT)
- **What happened:** The first M2 wave spawned general-purpose teammates with no model setting, so they ran on the lead's Opus, and the temporary brief hard-coded Opus attribution.
- **Lesson:** State provider, model, effort and the reason on every assignment, and attribute commits to the model that wrote them.
- **Action:** Applied in this resume (Sonnet medium or high for tickets, Haiku low for the lessons copy).

### L-115: Redactor reviews do not converge on hand-parsed command lines
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #211 · **Recorded by:** lead (M2.RT)
- **What happened:** M2.22's command-line password rules drew high findings in four rounds (5357, 5377, 5388/5399, 5415/5412), each a new crafted shape, as M1.20 and M1.18 F3 did (L-40). The lead verified the last four also leak on main, merged the strict improvement, and routed the class to a decision.
- **Lesson:** When a finding class survives two fix attempts, stop, check whether the remaining findings are regressions or pre-existing gaps, and escalate the strategy instead of patching shapes.
- **Action:** Decision #223; gaps tracked in #222.

### L-114: A worker ran seven review panels on one ticket
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #212 · **Recorded by:** lead (M2.RT)
- **What happened:** M2.23 ran pre-merge panels 5360 to 5409, each finding a new symlink or ancestor edge case, before a pass. The brief said re-review once; the hook kept prompting fix sessions.
- **Lesson:** The review-round cap must be in the worker brief as a hard stop with a report to the lead, and the roborev Stop hook prompts do not override it.
- **Action:** Proposed in docs/retros/M2.md (change 3).

### L-113: Measurements taken while other workers run are not measurements
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #166 · **Recorded by:** lead (M2.RT)
- **What happened:** M2.18's 28.7% rerun overlapped M2.16's soak and was invalid; the clean replacement read 39.7% with tests and reviews still running. The wave's perf batch and latency runs were taken after every worker had stopped.
- **Lesson:** Run perf only with the machine reserved, log what else ran, and treat a number taken under contention as invalid rather than as a lower bound.
- **Action:** Correction posted on #206 and #166; wave perf run with no workers active.

### L-112: Tightening a timing assertion makes a shared-machine e2e load-sensitive (flake F-2)
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #34 · **Recorded by:** lead (M2.RT)
- **What happened:** After the one-second visibility check began counting shim time, two replay runs failed 1 and then 3 checks at load average 8 to 12; alone it passed 7/7, and the wave run on main passed 7/7. Failure text was not captured.
- **Lesson:** Capture failure text on the first failing run, and keep timing e2e runs off a machine that is running other suites.
- **Action:** Logged as flake F-2; watch the one-second budget.

### L-111: A stateless mapper can only join lead and teammate by what both hooks carry
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #209 · **Recorded by:** lead (M2.RT)
- **What happened:** Team names are `session-<first 8 hex of the lead session>`, so M2.20 scopes team-less tasks the same way. roborev rated the 32-bit collision high; the worker answered with evidence and the lead accepted it, since team IDs already share the limit.
- **Lesson:** Record accepted trade-offs on review findings in the gate summary so the owner sees them.
- **Action:** Listed in the G2 summary.

### L-110: A loop whose awaits never do I/O does not yield, so bound its work per tick
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #35 · **Recorded by:** M2.11 teammate
- **What happened:** The M2 security review found a loop after `listen` whose awaits never did I/O, so it never gave the event loop a turn.
- **Lesson:** After `listen`, bound the work each tick does; an await on a value that is already resolved does not hand control back.
- **Action:** none, awareness only

### L-109: The installer and shim create the Taskville home without the engine's owner and mode checks
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #35 · **Recorded by:** M2.11 teammate
- **What happened:** The installer and the shim created the same home as the engine but skipped its owner and mode checks (review finding F3).
- **Lesson:** Any code path that creates the engine's home must run the same owner and mode checks, not a copy of the create step.
- **Action:** Made in #220 (M2.23)

### L-108: Redacting by the last word of a name misses compound and abbreviated env names
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #35 · **Recorded by:** M2.11 teammate
- **What happened:** Names such as `PGPASSWORD`, `MYSQL_PWD`, `*_PASS` and `mysql -p<pw>` reached the event log and `evidence.db` unmasked (review finding F2).
- **Lesson:** Match sensitive names on the whole name, including compound and abbreviated forms, and test them with real examples.
- **Action:** Made in #219 (M2.22)

### L-107: Blocking one git config key leaves the others open
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #35 · **Recorded by:** M2.11 teammate
- **What happened:** Blocking `core.fsmonitor` alone left a partial-clone lazy fetch that still ran `remote.<r>.uploadpack` from a read-only `for-each-ref` (review finding F1).
- **Lesson:** Prefer environment kill switches and a hostile test repository built for the purpose over blocking individual config keys.
- **Action:** Made in #218 (M2.21)

### L-106: A window limit on a scan is a bypass when the text is attacker-shaped
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #211 · **Recorded by:** M2.22 teammate
- **What happened:** A bounded window on a redaction scan let attacker-shaped text get past masking.
- **Lesson:** Either scan to the real boundary or mask more, never less.
- **Action:** Made in #219 (M2.22)

### L-105: Do not parse another tool's option grammar when a coarse rule over-masks safely
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #211 · **Recorded by:** M2.22 teammate
- **What happened:** A bounded word-walk over `docker` global options leaked at the limit, was quadratic on a crafted word, and took three review rounds to get right.
- **Lesson:** When a coarse rule can over-mask safely, use it. A segment that contains `login` is linear and cannot be outrun.
- **Action:** none, awareness only

### L-104: Each rule that reads a value needs its own idempotency check
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #211 · **Recorded by:** M2.22 teammate
- **What happened:** A sealed number left `"value":[REDACTED:...]`, and the loose value end cut at the `]` inside the marker, which broke idempotency.
- **Lesson:** Test every rule that reads a value for idempotency, and do not let a loose value end cut through a redaction marker.
- **Action:** none, awareness only

### L-103: A pair rule must cover both property orders, line breaks and values of any size, at a cost that does not depend on order
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #211 · **Recorded by:** M2.22 teammate
- **What happened:** Masking a name and value pair had to handle either order, line breaks, and values of any size.
- **Lesson:** Scan forward from a name (an unclosed value masks to the end, paid once). Scan back only to a value that closes exactly at the comma, with a budget and over-masking as the fallback.
- **Action:** none, awareness only

### L-102: A password flag has to be tied to its command's own option parsing
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #211 · **Recorded by:** M2.22 teammate
- **What happened:** `-p` is a port in `ssh`, `psql` and `docker run`, so a flag rule that ignores the command masks the wrong thing. `sshpass` runs another command whose own `-p` must stay readable.
- **Lesson:** Parse the options of the command the flag belongs to, up to that command, so that `ssh -p 2222` stays readable.
- **Action:** Made in #219 (M2.22)

### L-101: Mirror a refuse-only check instead of importing a function that mutates
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #212 · **Recorded by:** M2.23 teammate
- **What happened:** The engine's `ensurePrivateDir` mkdirs and chmods and throws `HomeError`, so the installer's rule, which must only refuse, could not import it.
- **Lesson:** Export the check with an injectable stat, and mirror it where the rule must only refuse.
- **Action:** Made in #220 (M2.23)

### L-100: The shim must vet the Taskville home before it creates the spool or reads the token
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #212 · **Recorded by:** M2.23 teammate
- **What happened:** A home check that runs after the spool is created inside the home, or after the token is read from it, protects nothing.
- **Lesson:** Run the home check first in every path that writes into or reads from the home.
- **Action:** Made in #220 (M2.23)

### L-99: Walk path ancestors from `/`, resolving symlinks, and start at the nearest existing ancestor
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #212 · **Recorded by:** M2.23 teammate
- **What happened:** `realpath` hides writable directories that held a symlink, lexical folding of `..` skips links, `/` itself needs the same check, and a symlink's owner matters even inside a sticky directory. The home may also not exist yet at install time, and macOS `/var` is a symlink to `/private/var`.
- **Lesson:** Walk the components from `/` and check each one, starting at the nearest existing ancestor.
- **Action:** Made in #220 (M2.23)

### L-98: Clean up spawned engines on failure paths as well as success
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #34 · **Recorded by:** M2.10 teammate
- **What happened:** A leftover engine from a failed end-to-end run kept `node --test` from exiting.
- **Lesson:** Make teardown stop the engine even when the run fails.
- **Action:** none, awareness only

### L-97: A tighter timing assertion on a loaded machine makes an end-to-end test load-sensitive
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #34 · **Recorded by:** M2.10 teammate
- **What happened:** Tightening a timing assertion on a shared, loaded machine made the end-to-end run load-sensitive.
- **Lesson:** Capture the failure text on the first failing run, so a load flake can be told apart from a real failure.
- **Action:** none, awareness only

### L-96: Model and session attribution must describe the agent that actually made each change
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #34 · **Recorded by:** M2.10 teammate
- **What happened:** The end-to-end run showed that model and session attribution had to describe the agent that made each change, not a single session.
- **Lesson:** Attribute each change to the agent that actually made it.
- **Action:** none, awareness only

### L-95: A process exit of 0 with a TODO is not an acceptance pass
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #34 · **Recorded by:** M2.10 teammate
- **What happened:** The real Claude Code session run exited with status 0 while a TODO was still open.
- **Lesson:** Judge acceptance from the checks themselves, not from the process exit code.
- **Action:** none, awareness only

### L-94: Terminal async hooks can be dropped when a short-lived Claude process exits
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #34 · **Recorded by:** M2.10 teammate
- **What happened:** Async hooks that fire at the very end of a short-lived Claude Code process were not always delivered.
- **Lesson:** Record synchronously when the last hooks matter.
- **Action:** none, awareness only

### L-93: A command with no engine-free seam can be tested against a canned HTTP server
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #207 · **Recorded by:** M2.19 teammate
- **What happened:** The `requests` command had no engine-free seam for its test.
- **Lesson:** Serve canned snapshots from a small `node:http` server and run the real command against it; no engine or fixtures needed.
- **Action:** none, awareness only

### L-92: `pnpm --filter ... test -- <file>` ignores the file filter
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #210 · **Recorded by:** M2.21 teammate
- **What happened:** `pnpm --filter @taskville/engine test -- <file>` ran all 35 test files.
- **Lesson:** Run one file with `npx vitest run --project @taskville/engine <path>`.
- **Action:** none, awareness only

### L-91: A sed mutation can leave a dangling `-c` and make a test pass for the wrong reason
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #210 · **Recorded by:** M2.21 teammate
- **What happened:** A sed mutation left a dangling `-c`, so git failed and a marker-file test passed without testing the guard.
- **Lesson:** After a mutation, check that the run still gets real git output, such as the rest of the test file passing.
- **Action:** none, awareness only

### L-90: A blanket `protocol.allow=never` is overridden by the repository's own config
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #210 · **Recorded by:** M2.21 teammate
- **What happened:** The repository's own `protocol.<name>.allow=always` overrode the blanket setting, and the `ext::` case ran. Only a mutation run showed it.
- **Lesson:** Override per transport with `-c`, and add an environment kill switch, because a hostile repository config can beat a blanket line.
- **Action:** Made in #218 (M2.21)

### L-89: A recovery snapshot can lag GitHub and the board
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** none · **Recorded by:** lead
- **What happened:** A recovery snapshot lagged GitHub and the project board.
- **Lesson:** Reconcile from live state before assigning work.
- **Action:** none, awareness only

### L-88: Check the redaction rules before trusting a fixture relation
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #209 · **Recorded by:** M2.20 teammate
- **What happened:** The `session-<8 hex>` team name matched the lead's session ID. Redaction keeps IDs, so the match is real, and four recordings agree.
- **Lesson:** Before reading a relation in a fixture as real, check whether the redaction rules keep the values it depends on.
- **Action:** none, awareness only

### L-87: A stateless mapper must scope by a value that stays derivable later
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #209 · **Recorded by:** M2.20 teammate
- **What happened:** A lead cannot know it leads a team when its first task hook fires. `team_name` is derived from the lead's `session_id`. Existing task IDs change, so a task created before the upgrade and completed after it lands on a task that was never created.
- **Lesson:** Scope a stateless mapper by a value that can be derived later from the same stream.
- **Action:** none, awareness only

### L-86: Derive each retention protection from the reducer rule that will read the record
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #167 · **Recorded by:** M2.16 teammate
- **What happened:** Each protection (a live child's parent, a team lead, open requests, running calls) was found by asking which reducer rule would later look the record up.
- **Lesson:** Ask which reducer rule will read a record before deciding that it can be pruned.
- **Action:** none, awareness only

### L-85: Bounding state did not bound RSS on the calm run
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #167 · **Recorded by:** M2.16 teammate
- **What happened:** On the lively run RSS growth fell from +20 to +29% down to -26%, but the calm run stayed at +18% with state flat from hour 6.
- **Lesson:** Measure state size and RSS side by side, so that a bounded state is not read as a bounded RSS.
- **Action:** none, awareness only

### L-84: A metric's run-to-run spread larger than its threshold cannot be passed by fixing code
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #166 · **Recorded by:** M2.18 teammate
- **What happened:** SC-006 run-to-run spread (hour 1 alone ranged from 102.6 to 125.5 MiB) is larger than its 10% threshold. The valid after runs gave 14.0% and 39.7% on the same code. Projection state grew by 121 KiB against an RSS difference of 17.6 to 31.1 MiB, so #167 alone will not close it as measured.
- **Lesson:** Check the noise before reading a pass or a fail; a spread wider than the threshold cannot be fixed in code.
- **Action:** none, awareness only

### L-83: A perf baseline is valid only if the engines started before the first source edit
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #166 · **Recorded by:** M2.18 teammate
- **What happened:** The baseline was taken from a worktree that was being edited.
- **Lesson:** Check the engines' start timestamps against the first source edit, or measure from a clean checkout.
- **Action:** none, awareness only

### L-82: Engine-assigned event IDs break cross-database equivalence tests
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #166 · **Recorded by:** M2.18 teammate
- **What happened:** Two engines fed the same events produced different `stateHash` values, because engine-assigned event IDs are part of the state. The first version of the test failed on that, not on the cache.
- **Lesson:** Use deterministic `newEventId` values in equivalence tests across databases.
- **Action:** none, awareness only

### L-81: Two parallel tickets that both bump `REDUCER_VERSION` collide
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #143 · **Recorded by:** M2.15 teammate
- **What happened:** Two parallel tickets both bumped `REDUCER_VERSION`. The second to merge had to bump again after rebasing (3 to 4), and its red pins were dropped as already upstream.
- **Lesson:** Expect the second ticket to merge to need one more version bump after rebasing.
- **Action:** none, awareness only

### L-80: Check which payloads can carry a shape before documenting a hash migration
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #194 · **Recorded by:** M2.17 teammate
- **What happened:** A hash migration was about to be documented, but the strict schemas meant no stored event could change.
- **Lesson:** Before documenting a migration, check which payloads can actually carry the shape.
- **Action:** none, awareness only

### L-79: When a diff masks per line, mask the line before adding the `+`/`-` prefix
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #194 · **Recorded by:** M2.17 teammate
- **What happened:** Masking after the prefix was added made the prefix part of the token being checked. Quoted copies of the same secret also needed masking.
- **Lesson:** Mask the line first, then add the prefix, and mask quoted copies of the same secret too.
- **Action:** none, awareness only

### L-78: A rule for a sensitive key must say what happens to non-strings, nested values and nested keys
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #194 · **Recorded by:** M2.17 teammate
- **What happened:** The rule "mask the value of a sensitive key" did not say what to do with non-strings, with what sits below the key, or with keys below it. Keeping the structure leaked keys.
- **Lesson:** Seal the whole value. It is simpler and leaks nothing.
- **Action:** Made in #200 (M2.17)

### L-77: A rebase onto a ticket that edited the same function is new code
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #173 · **Recorded by:** M2.12 teammate
- **What happened:** Rebasing onto a ticket that edited the same function produced new code, and reviewing the result found a real issue.
- **Lesson:** Review the rebased result as new code, not as the old change carried forward.
- **Action:** none, awareness only

### L-76: Raw mode means owning shutdown
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #173 · **Recorded by:** M2.12 teammate
- **What happened:** Raw mode stops Ctrl-C from being a signal. Two of the three review findings were exit paths that did not restore the terminal.
- **Lesson:** Every exit path must restore the terminal.
- **Action:** none, awareness only

### L-75: A single-slot design turns a small feature into a change to a security module
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #173 · **Recorded by:** M2.12 teammate
- **What happened:** The "a new code replaces the previous one" design made "old codes keep working" a change to a security module.
- **Lesson:** Add an option whose default keeps the existing behavior, so no existing test has to move.
- **Action:** none, awareness only

### L-74: A projection rule keyed on an adapter's ID format should be an explicit field
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #183 · **Recorded by:** M2.13 teammate
- **What happened:** A projection rule keyed on the adapter's ID format worked, but it is a pragmatic seam.
- **Lesson:** Make it an explicit field that the adapter sets.
- **Action:** none, awareness only

### L-73: Recorded streams hold surprises that a unit test would not
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #183 · **Recorded by:** M2.13 teammate
- **What happened:** In the S-1 recording, the last hook of a session (exp6) is the last event of a session that never ends in the recording.
- **Lesson:** Check "nothing is running after the turn ends" per session, not once for the whole stream.
- **Action:** none, awareness only

### L-72: Read the review guidelines before narrowing a rule
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #183 · **Recorded by:** M2.13 teammate
- **What happened:** An invariant written in `.roborev.toml` decided a review, even though the decision ticket spoke only of telemetry requests. Relaxing bridge requests from "any agent" to "owner only" was still wrong.
- **Lesson:** Read the review guidelines for the rule before narrowing it.
- **Action:** none, awareness only

### L-71: `FileHandle.write` can write short
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #28 · **Recorded by:** M2.07 teammate
- **What happened:** A copy loop advanced by `bytesRead`, but `FileHandle.write` can write fewer bytes than it was given.
- **Lesson:** Advance a copy loop by `bytesWritten`.
- **Action:** Made in #191 (M2.07)

### L-70: A bounded run that rewrites the unread rest of a file is quadratic on a large backlog
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #28 · **Recorded by:** M2.07 teammate
- **What happened:** A bounded run that rewrote the unread rest of a file looked crash-safe, but turned a large backlog into quadratic I/O (roborev 5166).
- **Lesson:** Resume from a byte offset written after commit. It is both cheaper and simpler.
- **Action:** Made in #191 (M2.07)

### L-69: A CLI that edits user config should take HOME only from its injected environment
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #29 · **Recorded by:** M2.08 teammate
- **What happened:** The installer read HOME from the process environment, which is unsafe in tests.
- **Lesson:** Take HOME only from the injected environment; tests are then safe by construction, and a guard on the real file's mtime proves it.
- **Action:** none, awareness only

### L-68: "Uninstall restores the original" needs a definition and odd-formatting tests
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #29 · **Recorded by:** M2.08 teammate
- **What happened:** JSON round-trips are not byte-stable, so the installer cannot undo a hook install by a structural edit.
- **Lesson:** Define "restores the original" as byte-identical when the file is exactly what install wrote, undo through the backup, and test with deliberately odd formatting.
- **Action:** none, awareness only

### L-67: Hook commands run in the agent's environment, so pin every variable the shim reads
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #29 · **Recorded by:** M2.08 teammate
- **What happened:** Hook commands run in the agent's environment, not the installer's.
- **Lesson:** Pin every variable the shim reads instead of relying on defaults.
- **Action:** none, awareness only

### L-66: An installer's diff is an output channel for secrets
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #29 · **Recorded by:** M2.08 teammate
- **What happened:** Masking each line separately missed a value on a later line than its key, escaped spellings, and duplicate keys that `JSON.parse` collapses.
- **Lesson:** Mask by JSON context, and refuse what the parser would hide.
- **Action:** none, awareness only

### L-65: Dating a first-seen ref at its tip's commit time presents a guess as a fact
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #25 · **Recorded by:** M2.09 teammate
- **What happened:** Dating a first-seen ref at its tip's commit time made restart dedupe neat, but it presented an unobserved move as a recorded fact (a roborev high finding).
- **Lesson:** Restore state from the log rather than inventing a date for it.
- **Action:** none, awareness only

### L-64: Text that ingest may mask is not an identity
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #25 · **Recorded by:** M2.09 teammate
- **What happened:** Restoring branch tips from the stored `payload.ref` broke for a branch whose name looked like a token.
- **Lesson:** Restore state from unmasked ID fields such as `sourceEventId`, not from payload text.
- **Action:** none, awareness only

### L-63: A ref-name injection test with full names cannot fail
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #25 · **Recorded by:** M2.09 teammate
- **What happened:** A test using full names such as `refs/heads/--output=x` passed with both defenses removed, because a full ref name always starts with `refs/`.
- **Lesson:** Assert the shape of every argument list the watcher passes to git, instead.
- **Action:** none, awareness only

### L-62: Leaving out a field the other mapper never sets can merge two prompts into one state
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #23 · **Recorded by:** M2.04 teammate
- **What happened:** The reducer's request merge keys on tool name. The worker-prompt request leaves `toolName` out, so the lead's `permission_prompt` that follows merged into one red state.
- **Lesson:** Check what each mapper sets before relying on a merge key.
- **Action:** none, awareness only

### L-61: An emitted heuristic marker is only half the job
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #23 · **Recorded by:** M2.04 teammate
- **What happened:** The domain projection dropped the heuristic marker, so the guess would have shown as a fact. Review caught it.
- **Lesson:** Scope the domain and presentation changes into the ticket that adds the marker.
- **Action:** none, awareness only

### L-60: Two mappers that register the same agent must agree on `sourceAgentId`
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #23 · **Recorded by:** M2.04 teammate
- **What happened:** The reducer silently ignores a second `agent.registered` that claims an agent ID under a different `sourceAgentId`.
- **Lesson:** Agree on `sourceAgentId`, not only on the envelope `agentId`.
- **Action:** none, awareness only

### L-59: Evidence has to be bound to the recorded hook, not to its key
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #27 · **Recorded by:** M2.06 teammate
- **What happened:** Events omit bodies, so duplicate or partly conflicting retries could carry bodies that were never recorded.
- **Lesson:** Bind evidence to the recorded hook; "every event accepted" closes that class of problem.
- **Action:** none, awareness only

### L-58: `redactJson` masks only strings directly under a sensitive key
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #27 · **Recorded by:** M2.06 teammate
- **What happened:** Nested objects and numbers under `password` or `token` passed through `redactJson` unmasked. That is fixed for evidence. The same gap exists for event payloads at ingest; it was noted for the lead as its own ticket, because fixing it changes dedupe hashes.
- **Lesson:** Check nested values and non-string values under sensitive keys, not only direct string values.
- **Action:** Ingest gap fixed in #200 (M2.17, #194).

### L-57: Masking must run on the whole body before any cut
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #27 · **Recorded by:** M2.06 teammate
- **What happened:** A tempting pre-cut for speed would have split a private key block, leaving a half that is no longer recognizable.
- **Lesson:** Mask the whole body first and cut afterwards. The test for it is a key block longer than the cap.
- **Action:** none, awareness only

### L-56: Widening a lookbehind can make a lookahead quadratic
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #185 · **Recorded by:** M2.14 teammate
- **What happened:** The lookbehind was what kept the OpenAI digit lookahead linear. Widening it made the lookahead quadratic.
- **Lesson:** When the body is greedy over the same character class, check after the match (`accept`) rather than ahead of it.
- **Action:** none, awareness only

### L-55: Check what an unmasked case really is before fixing it
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #185 · **Recorded by:** M2.14 teammate
- **What happened:** The high-entropy rule already masked random tokens after `_`, so the reported gap was narrower than it looked. The failing cases had to use low-entropy bodies and words over 256 characters to show the real gap.
- **Lesson:** Reproduce the gap with the inputs that actually escape the existing rules before writing the fix.
- **Action:** none, awareness only

### L-54: `cmd &` in a non-interactive POSIX shell gets `/dev/null` as stdin
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #20 · **Recorded by:** M2.01 teammate
- **What happened:** A background drain of the script's stdin read `/dev/null` instead.
- **Lesson:** Duplicate the descriptor first (`exec 3<&0`), then run `cat <&3 &`.
- **Action:** none, awareness only

### L-53: Size a concurrency test so that the unlocked version demonstrably fails
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #20 · **Recorded by:** M2.01 teammate
- **What happened:** On macOS a single `cat >>` of 150 KB from 24 concurrent writers did not interleave, so the test passed with no lock at all. It took 900 KB payloads under dash to show the corruption.
- **Lesson:** Choose payload sizes for which the unlocked version demonstrably fails.
- **Action:** none, awareness only

### L-52: A denied permission fires no PostToolUse
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #22 · **Recorded by:** M2.03 teammate
- **What happened:** A hook deny or a terminal "No" fires no PostToolUse, so a running ToolCall with no Post is the normal path for every denial, not a rare race.
- **Lesson:** Treat a ToolCall with no Post as a normal outcome for denials.
- **Action:** none, awareness only

### L-51: Scanning every argument for `test` misreads option values
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #22 · **Recorded by:** M2.03 teammate
- **What happened:** Scanning every argument for `test` misread option values, such as `pnpm -C test build`.
- **Lesson:** Parse the command position, not every argument.
- **Action:** none, awareness only

### L-50: A field with a `masked` flag must reach the engine unmasked
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #22 · **Recorded by:** M2.03 teammate
- **What happened:** Masking a field before ingest hid the engine's masking metadata, so the flag said false for masked text. Cutting such a field could also split a secret or strip the context after it, such as the `@` after a URL password.
- **Lesson:** Send the field unmasked and let the engine mask it. Re-run the redactor on the cut text rather than reasoning about span edges.
- **Action:** none, awareness only

### L-49: Before pushing to an open PR, check that it is still open
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #21 · **Recorded by:** M2.02 teammate
- **What happened:** A PR was merged while follow-up commits were still being pushed to its branch.
- **Lesson:** Before pushing to an open PR's branch, check `gh pr view --json state`. After a merge, cut a new branch from `origin/main` and cherry-pick.
- **Action:** none, awareness only

### L-48: Commit before mutating a file
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #21 · **Recorded by:** M2.02 teammate
- **What happened:** A `sed` mutation on an uncommitted file, followed by `git checkout`, also discarded the real change when the `sed` pattern silently failed to match.
- **Lesson:** Commit before mutating, so that a restore cannot take the real change with it.
- **Action:** none, awareness only

### L-47: A comparison path outside the pipeline needs the pipeline's own guards
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #21 · **Recorded by:** M2.02 teammate
- **What happened:** Hashing new content under a reused key without `textProblem` turned a lone surrogate into a 500 (the same class as L-31).
- **Lesson:** Any comparison that bypasses the pipeline must run the pipeline's input guards too.
- **Action:** none, awareness only

### L-46: Hook payloads have no timestamp, so content hashes must not include engine-clock values
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #21 · **Recorded by:** M2.02 teammate
- **What happened:** `occurredAt` comes from the engine clock, so it landed in the content hash and turned every retry into a conflict. My first fix skipped the comparison, and review caught it as high.
- **Lesson:** Compare content with the transport fields put back, rather than skipping the comparison.
- **Action:** none, awareness only

### L-45: A placeholder mapper is worse than no route
- **Date:** 2026-10-31 · **Milestone:** M2 · **Ticket:** #21 · **Recorded by:** M2.02 teammate
- **What happened:** The shim treats a 200 as delivered. Wiring an incomplete source into `serve` would lose hooks that an unmounted route (a spooled 404) keeps.
- **Lesson:** Do not mount a source route with a placeholder mapper; leave the route unmounted until the real mapper lands.
- **Action:** none, awareness only

### L-44: A read-only review agent cannot post its review or reproduce findings
- **Date:** 2026-10-31 · **Milestone:** M1 · **Ticket:** #17 · **Recorded by:** lead (M1.RT)
- **What happened:** The security reviewer for #17 ran as a read-only agent type whose shell allowed only read-only git, so it could not run `gh issue comment`, the engine tests, or loopback probes. Its findings were code traces, its reply was truncated twice, and the lead posted the review. Each fix PR then reproduced its finding with a failing test first.
- **Lesson:** Decide before a review ticket starts who posts the result and who reproduces findings; a read-only reviewer needs a teammate that can run probes.
- **Action:** Proposed for M2 and M3 in docs/retros/M1.md (change 6).

### L-43: A memory criterion on RSS measures allocator noise at this scale
- **Date:** 2026-10-31 · **Milestone:** M1 · **Ticket:** #103 · **Recorded by:** storage teammate (M1.21)
- **What happened:** SC-006 (RSS growth under 10% from hour 1 to hour 8) missed twice: 14.1% then 26.6% on the same seeded input, while heap retained after GC stayed flat (16.6 to 16.7 MiB). The soak also showed projection state growing linearly (148 KiB calm, 474 KiB lively after 8 hours) because closed requests, terminal tasks and finished subagents are never pruned.
- **Lesson:** Define memory criteria on retained memory (heap after GC) or a long steady-state real-time run; run a realistic soak early, since it finds unbounded state that unit tests never do.
- **Action:** Follow-ups #166 (RSS miss) and #167 (unbounded state); decision #168 (what SC-006 measures).

### L-42: Run the quickstart by hand before the gate
- **Date:** 2026-10-31 · **Milestone:** M1 · **Ticket:** #19 · **Recorded by:** lead
- **What happened:** Running spec 001's quickstart on main found two stale expectations: the status header shows `2 trouble` (heuristic, because fixture timestamps are in the past) where the doc said `0 trouble`, and an unauthenticated POST with no Origin returns `403 forbidden_origin` where the doc said `401`. Everything else matched, including resume at N+1 with no gaps and stable offline hashes.
- **Lesson:** Goldens with injected clocks can hide what a person sees with the real clock; the lead runs the quickstart once per milestone before the gate.
- **Action:** quickstart.md corrected in the same lead PR.

### L-41: Settle regex-semantics review claims with one line of the target runtime
- **Date:** 2026-10-31 · **Milestone:** M1 · **Ticket:** #17 · **Recorded by:** hardening teammate (M1.18 F4, F6)
- **What happened:** roborev (job 4990, medium) claimed the session-ID regex accepts `"s\n"` because `$` matches before a trailing newline. That is PCRE behavior; in JavaScript `/^...$/.test("s\n")` is false, shown with `node -e` and a passing test row.
- **Lesson:** Check a reviewer's language-semantics claim on the actual runtime before fixing, and answer with the evidence. Default expiry clocks to a monotonic source (`performance.now()`) and keep them injectable.
- **Action:** Answered with `roborev respond`; PR #164.

### L-40: Mask to a robust boundary instead of parsing ever more precisely
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #17 · **Recorded by:** hardening teammate (M1.18 F3)
- **What happened:** Fixing two reported credential forms took six roborev rounds and 18 more shapes (12 high findings in total, each fixed test-first); one finding (a space-led quoted Digest value) needed two fixes. Numeric-pair and path exemptions each hid a real password and were removed. A skip-ahead guard added for linear time hid nested input.
- **Lesson:** Masking to a robust boundary (line end, end of the shell word) closes whole classes; every exemption is bypass surface; skip ahead only inside regions already masked; assert exact output when the secret can equal visible text (`admin:admin`).
- **Action:** Fixed in PR #158; strategy question in decision ticket #160.

### L-39: Every parsed number that drives a loop or a clock needs a finiteness check
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #18 · **Recorded by:** domain teammate (M1.16)
- **What happened:** A digits-only regex accepted hundreds of 9s, which parse to `Infinity`; review found it three times, one flag at a time (`--duration` medium in job 4957, then custom pace intervals high and `--speed` medium in job 4962). Separately, macOS has no `timeout`, so a red run that could hang was not run, and its empty output was briefly misread as a reproduced hang.
- **Lesson:** Check `Number.isFinite` and an upper bound wherever input becomes a duration, interval or loop count, in the library and not only the CLI; write red tests against parser return values when the failing behavior is a hang.
- **Action:** Fixed in the CLI in PR #156; library parsers bounded (30 days simulated, `MAX_DURATION_MS`) in PR #159.

### L-38: Engine-authored events built from user input skip ingest masking
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #16 · **Recorded by:** domain teammate (M1.14)
- **What happened:** `project.created` is written by the engine itself, so project names and roots from `project add` bypassed the ingest pipeline's masking and could carry secrets into the event log (roborev high, job 4918); a new project also had no projection (high, same job).
- **Lesson:** Any event the engine builds from user input needs its own validation and masking check; end-to-end goldens against the quickstart catch contract drift (here "active" vs `unknown` activity) that renderer unit tests miss.
- **Action:** Fixed in PR #153; cli.md's active rule clarified by the lead.

### L-37: CI tests the PR merged into current main
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #16 · **Recorded by:** domain teammate (M1.14)
- **What happened:** The first CI run on PR #153 failed typecheck on the merge ref because #152 merged meanwhile and made `bootEngine` require the pairing store; the branch's own `pnpm check` was green.
- **Lesson:** After main moves, merge it into the branch and re-check before trusting a green local run.
- **Action:** Fixed in PR #153; CI failure F-CI-1 recorded for the retro.

### L-36: A timeout for a stalled client must start at the cut-off, and check order is a safety property
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #17 · **Recorded by:** storage teammate (M1.18 fixes)
- **What happened:** A timeout started after the stream loop finishes never fires for a stalled client, because the loop itself is blocked writing to that client. In ingest, running the producer-policy check before the Unicode walk removed the only reachable path to unbounded nesting (F2).
- **Lesson:** Start timers at the event that should bound them; order validation so cheap policy checks reject before expensive walks, with a stack-overflow catch as the backstop.
- **Action:** Fixed in PR #152.

### L-35: Mutations that survive point at unreachable-in-normal-runs paths
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #15 · **Recorded by:** storage teammate (M1.13)
- **What happened:** Dropping duplicate frames, paging the backlog and the shutdown abort survived the done-when tests because those paths do not run in a normal stream. Separately, a post-commit roborev high (job 4899) found open requests were not expired at engine start.
- **Lesson:** After writing done-when tests, mutate each guard; a surviving mutation means a missing test that forces the rare path (republish an old batch, a 600-event backlog with nothing live).
- **Action:** Tests added and boot-time expiry implemented in PR #149.

### L-34: Hono stream close and writeSSE ordering can silently drop frames
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #15 · **Recorded by:** storage teammate (M1.13)
- **What happened:** Hono's `writeSSE` awaits before handing a frame to the writer, so `writeSSE` then an unawaited `close()` drops the frame (the error is swallowed); `close()` also sets a flag that makes a later client cancel skip `abort()`, so a cut-off stream stayed tracked until shutdown (roborev medium, job 4906).
- **Lesson:** Never close a stream while a write may still be blocked; use `stream.write(text)` when order matters, and let `streamSSE` close after the last write. Hono applies backpressure, which is what makes the bounded per-subscriber queue meaningful.
- **Action:** Fixed in PR #149.

### L-33: Same-session closure means a producer must hold the whole session
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #14 · **Recorded by:** domain teammate (M1.15)
- **What happened:** Requests close as `answered_elsewhere` on the next event from the same session, and subagents and in-process teammates share their parent's session (S-2), so they closed the demo's needs-you moment early. The review also found three identity gaps across repeated runs of one seed (core bots, transient agents and tasks, a run tag only to the second).
- **Lesson:** A producer that wants a request to stay open must quiet the whole session; decide repeated-run identity up front (stable core bots, per-run transient IDs, a millisecond run tag).
- **Action:** Done in PR #146; relates to decision #135 D2.

### L-32: Masking can make a field longer than its limit
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #13 · **Recorded by:** storage teammate (M1.12)
- **What happened:** A 6-character secret becomes a 20-plus character marker, so valid input could turn into an invalid stored envelope. Also, a credential-less POST without `Origin` is refused 403 by the Origin check before the 401 credential check, which broke a test expectation.
- **Lesson:** Cut every length-limited field again after masking. Tests for "no credential" must send an allowed `Origin`. Worker threads under Vitest can load `.ts` files, so real multi-connection SQLite concurrency tests are cheap.
- **Action:** Done in PR #145.

### L-31: Check producer text for lone surrogates before hashing it
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #13 · **Recorded by:** storage teammate (M1.12)
- **What happened:** JSON parsing and Zod accept lone surrogates, but canonical JSON refuses them, so one bad string crashed the content hash and failed the whole batch with a 500 (roborev medium, job 4872).
- **Lesson:** Validate well-formed UTF-16 per event before any hash, and reject only that event.
- **Action:** Fixed in PR #145 (abd0a38).

### L-30: Write the bounded-state contract before coding a bounded projection
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #9 · **Recorded by:** domain-hash teammate (M1.07)
- **What happened:** roborev raised the same bounded tool-call projection edge case three times (jobs 4828, 4831, 4838): a call dropped from the cap and then restarted is counted twice. Following the same-finding-twice rule, the third raise went to decision ticket #138 instead of a third fix.
- **Lesson:** Before coding bounded state, write down what is counted when and what is forgotten; it would have saved two review rounds.
- **Action:** Decision ticket #138 D1.

### L-29: Compare instants, not timestamp text, and never key reducer maps naively
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #9 · **Recorded by:** domain-hash teammate (M1.07)
- **What happened:** Under async hooks ingest order and occurrence order disagree, and protocol timestamps carry offsets and arbitrary fractional digits, so text comparison and `Date.parse` both mis-order. Producer IDs such as `constructor` or `__proto__` hit `Object.prototype` when read as `map[id]`.
- **Lesson:** Use the pure comparator in `reducer/entities/time.ts`; read maps with `Object.hasOwn` and write with computed spreads. The attention reducer still uses `Date.parse` for ordering.
- **Action:** Follow-up issue #143.

### L-28: Force-push is denied for teammates, and a quiet CI can mean a conflicted PR
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #9, #10 · **Recorded by:** lead
- **What happened:** Two teammates' `git push --force-with-lease` after a rebase was denied by the auto-mode permission check, so PR #139 kept a conflicted head and CI never ran on it. One teammate asked the lead three times to run the force-push instead; the lead declined (running it from another session would route around the permission decision) and had it record the old head with `git merge -s ours` and push normally. Both package.json files gaining the same dependency and `exports` entry made every rebase conflict.
- **Lesson:** After a PR exists, update by merging `origin/main` and pushing normally; check `mergeStateStatus` early, because CI does not run on a conflicted PR.
- **Action:** Teammate brief step 9 updated on 2026-10-30.

### L-27: Free-text review records are hard to measure honestly
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #94 · **Recorded by:** domain teammate (M1.19)
- **What happened:** The retro generator has to parse roborev outcomes out of task-report prose; every rule tightening came from a reviewer finding a phrasing that broke the previous rule, and M1.10 and M1.11 stay "not measured" because their reports omit severities. Per-day parallelism said 11 where at most 4 ran at once, because M1 so far fits in one UTC day.
- **Lesson:** Record review outcomes in a structured field, and count overlap at an instant, not presence in a bucket. Also: pnpm 12 rejects `pnpm -s`.
- **Action:** Proposed for the M1 retro: add a `**Review outcome:**` line to the docs/tasks/README.md format (the generator already reads it).

### L-26: Teammates must never edit the lead's main checkout
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #9 · **Recorded by:** lead
- **What happened:** After merging #141, `pnpm check` failed in the lead's main checkout on a typecheck error in `packages/domain/test/attention/requests.test.ts`. A clean checkout of the same commit passed: the file had an uncommitted 43-line edit made in the main checkout instead of a teammate worktree.
- **Lesson:** Verify merges in a clean checkout (or check `git status` first), and have teammates confirm their working directory before editing.
- **Action:** Patch saved and the owning teammate asked; the brief already says never to work in the main checkout.

### L-25: Merge rules that combine trusted and untrusted sources need a direction test
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #10 · **Recorded by:** domain-attn teammate (M1.08)
- **What happened:** Read literally, "the existing record is kept" on a merge would let a forged telemetry request that arrives before the bridge's supply the preview on an answerable card. roborev (job 4827, medium) also found that a succeeded `session.open` command counted as an answer.
- **Lesson:** When a trusted record (bridge) and an untrusted one (telemetry) merge, the trusted one wins regardless of order, with a test for each arrival order; only the specific answering command type counts as an answer.
- **Action:** Fixed in PR #137; decision ticket #135 D3.

### L-24: Never pick a record by map iteration order
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #10 · **Recorded by:** domain-attn teammate (M1.08)
- **What happened:** A projection restored from canonical JSON has sorted keys, and integer-like IDs ("3" before "20") reorder even in a live object, so "the first matching record" differed between live and restored state.
- **Lesson:** Choose by explicit fields (here `openedAt`, then ID) and pin it with a canonical-JSON round-trip test.
- **Action:** Done in PR #137.

### L-23: SQLite triggers alone need care to make a table insert-only
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #11 · **Recorded by:** storage teammate (M1.09)
- **What happened:** `INSERT OR REPLACE` deletes the conflicting row without firing DELETE triggers (unless `recursive_triggers` is on), and SQLite fired a later-created BEFORE INSERT trigger first, so ordered checks split across triggers misbehaved. SQLite creates `-wal` and `-shm` with the database file's mode bits.
- **Lesson:** Put ordered checks in one trigger body as `SELECT RAISE(...) WHERE ...`, block REPLACE explicitly, and create the database file 0600 before opening it.
- **Action:** Done in PR #134.

### L-22: Verify "use the new API names" against the pinned runtime
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #11 · **Recorded by:** storage teammate (M1.09)
- **What happened:** ARCHITECTURE.md, research.md, plan.md and data-model.md all say to use `Database` and `Statement` from `node:sqlite`, but the pinned Node 26.8.2 exports only `DatabaseSync` and `StatementSync`.
- **Lesson:** Check an API-name claim with `Object.keys(require("node:sqlite"))` on the pinned Node before building on it.
- **Action:** `storage/sqlite.ts` aliases the classes in one place; decision ticket #133 for the docs fix.

### L-21: A golden file needs something independent that reproduces it
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #12 · **Recorded by:** domain teammate (M1.17)
- **What happened:** Expected ingest results were hand-written per fixture line. On their own they would only restate the author's assumptions.
- **Lesson:** Check a golden file with an independent model (here a small reference ingest model over the protocol's parsers) and prove the comparison bites with a deliberate mutation. Design fixtures backwards from documented output when the docs already fix it.
- **Action:** Done in PR #130.

### L-20: An argv array is not enough to make a configurable launcher safe
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #8 · **Recorded by:** engine teammate (M1.11)
- **What happened:** A session opener validated only as an `execFile` argument array could still name `sh`, `env`, `osascript` or `python3` as the program, which turns an argument back into code. Separately, `mkdirSync({ mode: 0o700 })` is filtered by the umask and leaves an existing directory alone, and roborev (job 4776) found that tightening a symlinked home would chmod the link target.
- **Lesson:** Refuse shells, launchers and interpreters as the program and never let a placeholder pick it; tighten existing directories with an explicit `chmod` after an `lstat` that refuses symlinks.
- **Action:** Fixed in PR #128.

### L-19: Wall-time bounds in tests should separate linear from quadratic, not measure speed
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #24 · **Recorded by:** adapter teammate (M1.20)
- **What happened:** Flake F-1: adversarial redaction timing tests with a 250 ms bound took 260 and 285 ms with 21 test files running in parallel under `pnpm check`, and 18 to 19 ms alone. The real regression they exist to catch was a quadratic scan that took 55 s.
- **Lesson:** Set timing bounds in seconds (here 2,000 ms) so they catch complexity regressions, never machine load.
- **Action:** Bound raised in PR #127.

### L-18: Rebuilding objects from untrusted JSON must not assign `__proto__`
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #24 · **Recorded by:** adapter teammate (M1.20)
- **What happened:** Plain assignment of a parsed `__proto__` key changes the prototype of the rebuilt object, and the JSON walker lost property-name context inside arrays until it carried it down.
- **Lesson:** Use `Object.defineProperty` (or null-prototype objects) when rebuilding untrusted JSON, and carry the parent key through arrays.
- **Action:** Fixed in PR #127.

### L-17: A redactor's skip rules are bypass surface
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #24 · **Recorded by:** adapter teammate (M1.20)
- **What happened:** Every "this is a placeholder" exemption (`$` prefix, marker prefix, path-like runs) drew a roborev high finding until it was exact: 2 high and 1 medium in the first panel, 3 new highs in the re-review, and 2 highs in a post-commit review that were regressions from an earlier fix.
- **Lesson:** An exemption must match one complete reference or marker spanning the whole value. Land each fix with its failing test first, since fixes to a redactor regress easily.
- **Action:** Fixed in PR #127; the security review (#17) includes the redaction path at ingest.

### L-16: Grep Unicode tests for literal non-ASCII after writing them
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #6 · **Recorded by:** domain-hash teammate (M1.06)
- **What happened:** The agent file-write tool saved `\uXXXX` escapes as the literal characters, including invisible U+FFFF and U+2028. Tests still passed, so it was nearly missed; it was caught in a diff. Separately, TypeScript 7 only accepts `Uint8Array<ArrayBuffer>` for `crypto.subtle.digest`.
- **Lesson:** After writing tests with Unicode escapes, grep the file for non-ASCII bytes and rewrite escapes with a script if needed.
- **Action:** Fixed in PR #124.

### L-15: Zod refinements and field transforms do not survive schema export
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #5 · **Recorded by:** domain teammate (M1.05)
- **What happened:** Keeping a raw enum value as a sibling `sourceValue` needed an object-level transform (a field-level transform loses it), and per-type requirements in `superRefine` do not reach `z.toJSONSchema`, so the exported documents showed required IDs as optional (a roborev low finding).
- **Lesson:** Keep stored schemas transform-free (split input and stored payload maps) and add refinement-only requirements to exported JSON Schema by hand, with a test.
- **Action:** Done in PR #123.

### L-14: A synchronous open of an untrusted path can hang the test worker
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #7 · **Recorded by:** engine teammate (M1.10)
- **What happened:** `openSync` on a FIFO at the token path blocked the whole Vitest worker, so the per-test timeout never fired and the red run had to be killed by hand. roborev also flagged the FIFO hang in the code.
- **Lesson:** Open untrusted paths with `O_NONBLOCK` and `fstat` before reading; refuse anything that is not a regular file.
- **Action:** Fixed in PR #119 (d292fe9).

### L-13: Read the Host header, not the request URL, for the Host check
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #7 · **Recorded by:** engine teammate (M1.10)
- **What happened:** `@hono/node-server` fills the request URL from its own `hostname` option when a request has no Host header, so a URL-based check would pass a missing Host.
- **Lesson:** Check the raw Host header. Register security middleware with `app.use()` in `createApp` so routes added later inherit it (a test proves it). Never mint pairing codes over HTTP, even behind the CLI token, since agents can read that token.
- **Action:** Done in PR #119.

### L-12: Re-read the contracts after every rebase
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #7 · **Recorded by:** engine teammate (M1.10)
- **What happened:** M1.01 merged new route names, error codes, a 501 commands stub and persistent pairings while M1.10 was being built to the old contract, and the #7 issue still says "node:http router" in its first bullet.
- **Lesson:** Re-read the contract files after each rebase and before review, not only at the start; follow the revision 3 bullet over older wording in a ticket.
- **Action:** none, awareness only.

### L-11: Interactive spike sessions still touch user-level state
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #3, #4 · **Recorded by:** lead
- **What happened:** Running interactive Claude Code sessions in throwaway folders required accepting the folder trust dialog, which added one project entry per spike folder to `~/.claude.json`. One S-2 session ran with default setting sources, so the owner's user-level hooks and plugins fired once for a scratch session. Nothing under `~/.claude/` was edited.
- **Lesson:** "Project-scoped settings only" does not keep a spike out of user state. Spikes should pass `--setting-sources project,local` (or `--settings` alone) on every run, and the plan should say up front that trust-dialog entries will be added, so the owner can approve or clean them.
- **Action:** Reported to the owner at the end of the wave; entries left in place pending the owner's call. Future spike briefs will require explicit setting sources.

### L-10: Split-pane teammates are invisible to the permission bridge
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #4 · **Recorded by:** research-s2 teammate (M1.04)
- **What happened:** In split-pane mode a teammate's permission prompt fires no PermissionRequest hook; the lead only gets a `worker_permission_prompt` Notification. In-process teammates share the lead's `session_id` and are identified by `agent_id`. A roborev high finding caught an unlabelled heuristic parent link in the first draft.
- **Lesson:** Teammate attribution depends on display mode; anything inferred (parent links before `PostToolUse(Agent).tool_response.agentId`, names from notification text) must be labelled heuristic.
- **Action:** Decision ticket #120 for the owner at G1; fixed in PR #118.

### L-9: Spikes that drive Claude Code must set the permission mode and split tmux input
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #3 · **Recorded by:** research-s1 teammate (M1.03)
- **What happened:** An unflagged nested session started in auto mode (the owner's default), and long text plus Enter in one `tmux send-keys` sometimes left the prompt unsubmitted.
- **Lesson:** Pass `--permission-mode default` explicitly, and send text and `C-m` as separate `send-keys` calls.
- **Action:** none, awareness only.

### L-8: Reaching an open hook response does not prove a permission decision took effect
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #3 · **Recorded by:** research-s1 teammate (M1.03)
- **What happened:** The terminal prompt stays answerable while the PermissionRequest hook holds. A terminal Yes leaves the hook request open until timeout and a later hook answer is written successfully but ignored; a terminal No closes the connection within 15 ms and fires no other hook.
- **Lesson:** The bridge must treat city decisions as unconfirmed until telemetry confirms them, and read a closed connection as a terminal No. The focus-dependent short hold in ARCHITECTURE.md 8.1 is not needed.
- **Action:** Decision ticket #116 (hold window and terminal-answer rules) for the owner at G1.

### L-7: A docs alignment ticket that feeds code tickets makes contract decisions
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #1 · **Recorded by:** docs teammate (M1.01)
- **What happened:** Aligning spec 001 meant choosing engine-only event types, a reserved source prefix, and the project registry. roborev found two high findings (dedupe hash taken after truncation; masking scope too narrow) and one medium (request merge key missing the agent) that wording-level review would have missed.
- **Lesson:** Review a contract-alignment docs PR as a design change, and route any choice the architecture does not make to a decision ticket.
- **Action:** Fixed in PR #112; open choices in decision tickets #110 and #114.

### L-6: Vitest 5 configures projects in vitest.config.ts, not a workspace file
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #2 · **Recorded by:** infra teammate (M1.02)
- **What happened:** The plan named `vitest.workspace.ts`, which Vitest 5 no longer uses.
- **Lesson:** Configure test projects under `test.projects` in the root `vitest.config.ts`.
- **Action:** Done in PR #108.

### L-5: pnpm 12 swallows reporter flags meant for Vitest
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #2 · **Recorded by:** infra teammate (M1.02)
- **What happened:** pnpm 12 claims `--reporter`, and `pnpm test -- <flags>` forwards a literal `--` after which Vitest ignores flags.
- **Lesson:** Call `node_modules/.bin/vitest` directly when you need Vitest flags.
- **Action:** none, awareness only.

### L-4: Biome 2.6 formats Markdown, so scope it to code
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #2 · **Recorded by:** infra teammate (M1.02)
- **What happened:** An unscoped `biome check .` failed on the spec-kit skill files.
- **Lesson:** Keep `files.includes` limited to TS, JS and JSON, excluding `.claude/` and `.specify/`.
- **Action:** Done in PR #108 (`biome.json`).

### L-3: Check migrated Biome config by hand
- **Date:** 2026-10-30 · **Milestone:** M1 · **Ticket:** #2 · **Recorded by:** infra teammate (M1.02)
- **What happened:** `biome migrate --write` on Biome 2.6.4 rewrote `"recommended": true` to `"preset": "none"`, silently disabling every recommended lint rule.
- **Lesson:** After any config migration, diff the result and confirm the rules you expect are still on.
- **Action:** `"preset": "recommended"` set in PR #108.

### L-1: Check the tool's install root before running workflow commands
- **Date:** 2026-10-30 · **Milestone:** planning · **Ticket:** none · **Recorded by:** Claude (planning session)
- **What happened:** Spec Kit had been initialized one directory below the Git root, so its scripts treated `taskville/taskville` as the project root while the architecture placed code at the Git root.
- **Lesson:** Before running a tool's workflow commands, confirm where the tool was initialized and that it matches where the code will live.
- **Action:** `.specify/`, `.claude/skills/` and `specs/` were moved to the Git root on 2026-10-30.

### L-2: Run an independent review before calling a design final
- **Date:** 2026-10-30 · **Milestone:** planning · **Ticket:** none · **Recorded by:** Claude (planning session)
- **What happened:** An independent review of architecture revision 2 found three high-severity gaps: an agent could have approved its own permission prompt with the CLI token, the action card could have hidden part of the input being approved, and needs-you was per project only.
- **Lesson:** Have the security-sensitive parts of a design (anything that grants permission or runs commands) reviewed by someone who did not write them before tickets are cut.
- **Action:** Fixed in ARCHITECTURE.md sections 2.4, 2.8, 9.2 and 13; every milestone that touches auth or commands has a security review ticket.
