# Re-envision Taskville

You are Astra (`gpt-6.3-astra`), and you lead this. You run on my Mac, where my design skills and tools are.

"Jack Riggs" in my dictation is read here as my rigs, the computers I link in T3. I haven't confirmed that yet. Go with it, and ask me at the first stop.

## What I want

Re-envision Taskville's interface. Today it is hard to follow. The agents move around, and that's okay, but I can't tell what is going on. Make it easy to follow, then polish it until it is beautiful.

I want to watch it in three places:

1. My local browser.
2. A live session at JAQ Studios that I just open in my browser, showing the agents on all my rigs.
3. A desktop app that anyone using this repo can run on Linux, Windows or macOS.

Make mockups first, then stop so I can pick. Build after that.

## What good looks like

One glance, no clicks, across all my projects, and I know:

- whether anyone needs me, who, and for what
- who is working, and on what
- what just happened: a request, a finished or failed turn, a helper coming back, a commit, or an agent changing what it is doing. Small steps fold into one line, such as "Edited 4 files"

When an agent walks somewhere, I can tell why. I enjoy leaving it open on a second monitor all day.

`docs/ui/01-minimal-3d-city.png` is the look I accepted at the start, and the build never reached it. There, agents are about three times bigger next to the city, each has one short line of text beside it, and the light has depth. Match it or beat it.

## Why it is hard to follow now

Checked on main (2b612f9f):

- Labels show a name and one word, such as "Implementing". What the agent is really doing only shows after a click.
- My sessions all carry my username, so they look alike. Buildings have no names, so a walk tells me nothing.
- I see one project at a time. In the others, an agent is only a header button, and only when it needs me.
- Agents are about 23 px tall at 1440x900, and at night they nearly vanish into the ground.
- When it gets busy, labels drift far from their agents, with no line back.
- The joke in a request bubble is bigger than the request, and by day the purple break-time bar catches the eye before the agent who needs me.
- At 480x360 the controls cover each other.

## The trap: the demo is not real life

The demo shows handoffs, high-fives, task assignments and test results. No Claude Code or Codex session sends those today, so a design built on them would look empty with my real agents. Real sessions send:

- tool calls. Claude Code adds a one-line summary, the file for reads and edits, and how the call ended. For a shell command, that summary is usually the agent's own description, not the command. Codex sends only the command or the edited files, and that the call returned
- permission requests, when a turn ends or fails, and when a session starts or ends
- helpers (subagents), with a short closing summary from Claude Code only
- from Claude Code, when it uses them: task titles (never which agent is on which task), teams, and messages between agents

Taskville also reads commits and merges from Git, but not which agent made them. My prompts are not recorded today. Keep it that way unless I say otherwise.

Most work lands in the Workshop, the Archives and Dispatch. The other buildings are often empty, and that must look calm, not broken.

So before any design, build one shared set of made-up sessions (the fixture) in `fixtures/moments/`, and merge it first:

- Write it as raw hook messages and run them through the repo's own mappers and reducer, so nothing can appear that a real session couldn't send. Hooks alone don't say what a request is for and never report a commit, so for those two use the events that the permission bridge and the Git watcher write.
- Invent every name, including the username. Put two projects on one rig, with several sessions that share that username, a Codex session, helpers, guesses, unknowns, long paths, a failed turn and long quiet stretches. Add two more rigs, one of them offline, for the JAQ Studios picture only.
- Make three moments, counting helpers as agents. **Quiet:** 1 agent. **Everyday:** 6, and two need me, one in each project: one I can answer here, one where I can only open the session. **Busy:** 12, and three need me.
- Each starts as a full picture, then plays for 60 seconds. Everyday includes one clear walk: a tool call starts, the agent goes to its place, works, and a request interrupts it.
- Before anyone designs, pick the exact second of Everyday that gets scored, and write down the right answers for it. Both requests are open, two sessions with the same name in the same folder are doing different things at one building, and something else just changed.
- Leave the existing demo alone, because its tests depend on it.

## Keep

- **The city.** Small and 3D, with block-shaped agents on streets. Not a dashboard, a node graph or busy scenery. Shapes are made in code: no imported models, no post-processing.
- **Its character.** Four themes, local day and night, breaks and banter, history, sound and privacy mode. A break never looks like work and is never louder than a request.
- **Calm.** The camera moves only when I ask it to. No flashing or scrolling ticker, at most one pulse a second, and reduced motion respected.
- **Honesty.** Show what was recorded, say "possibly" for guesses, and leave "Unknown" visible when nothing is known.
  - Fine: "Fay wants to run pnpm build, 2 min", "Edited path.ts", "Possibly running tests", and an agent's own words in quotes: Running "Build the web client".
  - Not fine: "Almost done", "Fixing the login bug", or "Tests passed" without a recorded result.
  - A request shows the real command or file, never the agent's description of it. If Taskville only knows that permission is needed, say that. I always see the exact input before I can press Allow.
- **My username on my sessions.** Give each one a short, steady way to tell it apart at a glance, using as little of the folder, start time and title as it takes. Show the rest when I select it. Claude Code sends a title when I named the session, but Taskville doesn't record it yet.
- **Access.** Everything works by keyboard, and a readable list of every agent is at most one action away.
- **Safety.** In Taskville, only a paired window on the same machine can answer a permission prompt. Speech bubbles never show text an agent wrote. Elsewhere one line of it may show, with secrets masked, and privacy mode hides it.

Everything else is open. For each big choice, tell me what it makes the eye see first.

## Skills and plugins

Use every one I have that fits, not only these. Just before each stage, read the whole SKILL.md of each of its skills, and tell me at the next stop what each one made you change. If a stage 1 skill is missing, tell me instead of making mockups without it. When skills disagree, this prompt wins, then `jaq-design`.

| Stage | Skills |
| --- | --- |
| 1. Mockups | `jaq-design`, `frontend-design`, `threejs-game-director`, `threejs-aaa-graphics-builder`, `threejs-game-ui-designer`, and `unslop` before you show me |
| 2. Design | `superpowers:writing-plans`, `egm:egm-review` (Claude) |
| 3. Build | `superpowers:test-driven-development`, `threejs-gameplay-systems`, `threejs-aaa-vfx-builder`, `threejs-debug-profiler` |
| 4 and 5 | `security-review` (Claude), `context7` for current docs, and `computer-use` to look at the real desktop windows |
| 6. Finish | `game-playtest`, `webapp-testing`, `threejs-qa-release`, `code-review` (Claude), `simplify` (Claude), `superpowers:verification-before-completion` |

The ones marked (Claude) exist only in Claude, so have a Claude helper use them. Skip `superpowers:brainstorming` (this prompt is the brief), `taste-skill` (marketing sites) and `web-3d-asset-pipeline` (imported models).

## Who does what

You judged this build in earlier threads, and your advice shaped this prompt: make the city itself easier to read before adding more interface.

- You design mockups A and C. Claude Opus 5.6 designs B alone, at high effort through T3 `delegate_task`, from this prompt, the accepted picture and the fixture. It sees only what you send or commit. Neither of you sees the other's designs until all three are done.
- Claude Opus 5.6 also reviews the design document, and the finished build from screenshots before code.
- Where you disagree, show me both sides. If you can't reach it, tell me. Never quietly swap in another model.
- Claude Sonnet 5.6 or `gpt-6.2-sol` builds, at high effort. The max setting is only for you.
- Claude helpers started through T3 don't load my agent roles or hooks (L-184), so spell out each one's job and rules.

## Stages

### 0. Get ready

- Read CLAUDE.md first. It is written for Claude Code, but its rules apply to you as the team lead. Then read what it tells you to, `docs/ui/README.md` and the top of `docs/STATUS.md`.
- Save this prompt as `docs/handoffs/M11-START.md` on your first branch, minus anything private I add, and reread each stage there before you start it.
- Tell me which tools are missing and what that blocks.
- List my linked machines in T3, and read the threads that are setting them up.
- Build the fixture, then play it into a throwaway engine and capture today's app with the light set to day. Send the request I can answer through that engine's permission bridge while the app is open, because the app can't open a copied one.

### 1. Mockups, then STOP (gate G9)

Give this stage the most care. I'm choosing how I want to experience my agents' work.

Make three. Each is a moving 3D page in one HTML file that I can open on any machine, in the default theme. It shows both projects at once, and nothing about agents that isn't in the fixture. Choosing an agent and opening its request really work, but nothing in a mockup sends a real answer. History, settings, sound and the agent list have a place. Keep the mockups on a branch, outside `apps/` and `packages/`.

- **A. The living miniature** (you). Make the city itself easy to read. Every place has a shape I recognize and a purpose I can see. Agents are big enough to know and follow, and two agents doing different things at one building are easy to tell apart. Find a quiet way to show what just changed without a permanent log, and decide how much text the city needs.
- **B. The city and its logbook** (Claude Opus 5.6). Beside the city is a short, beautifully set column of plain sentences about what just happened, with requests pinned on top. Point at a sentence, and its agent and place light up. For a commit, where no agent is known, its project does. The city stays the star.
- **C. Your wildcard** (you). Still a 3D city, but it must change how I find out what is going on, not only how it looks. Surprise me.

Before I see a mockup, whoever made it puts it beside the accepted picture, writes down the three things that look worse, and fixes them. Then they do it once more.

Capture each one, and today's app:

- at 1440x900: everyday, quiet, busy, night, and one agent selected
- everyday at 2560x1440 (second monitor), 390x844 (phone) and 480x360 (a small window pinned on the desktop). The small window is its own design, not the big one squeezed
- for the mockups, the JAQ Studios view with all three rigs, showing only what the safe list in stage 4 allows

Score all four with the checks below. Then open your message in this thread with one picture: all four side by side, everyday. Below it, give me one page that switches between them at the same moment and actual size, links to the live pages, the scores, Claude's opinion and your recommendation. I may pick one or mix them. Don't change the app until I answer. While you wait, you may run the desktop test in stage 5.

Ask me these at the same time:

- whether "Jack Riggs" means my rigs
- whether Taskville may keep a short, masked first line of each of my prompts, on that machine only. It is the most direct answer to "on what". The default is no
- whether you may change ARCHITECTURE.md to match my pick, with a short list of what would change

### 2. Design document and tickets

Write the design in `docs/superpowers/specs/`, like the M9 and M10 ones: every size and state, what moves and why, the sentence rules, and the recorded field behind everything on screen. If something has no recorded source, leave it out or ask me. Then cut tickets with Owns paths.

### 3. Build the interface (M11)

- My pick is the target. After each visible change, put the app beside the mockup at the same moment and size, and fix whatever looks worse.
- The browser, the live view and the desktop app show one web client. A short list says what each may do: answer requests, read code, open sessions. Merge that first, then build in parallel.
- The browser's state keeps only each agent's latest finished call, and only for the project on screen. Read "just happened" from the engine's recent events, as History does.
- Cover all four themes, day and night, and every state: empty, loading, stale, engine off, one agent, a crowd, many projects.
- Watch it with real Claude Code and Codex sessions while you build, not only the fixture.
- When it's done, show me today's app, the mockup and the new app side by side, and keep going while I look.

These bugs make the city say wrong things. Give each its own ticket:

- If I take more than about 6 seconds to press Allow, the agent keeps saying it needs me until its command ends, because Claude Code's own notice opens a second request.
- A session I closed stays in the city as "Waiting" and still counts as active. So does every agent that is waiting or unknown.
- Guesses lose their "possibly" on labels and in the list.
- The "gone quiet" warning can't fire for Claude Code or main Codex sessions, because only Codex helpers are ever marked as connected.
- By Claude Code's docs, a plain Allow can't answer its own questions or plan approvals. Record one of each, see what arrives, and offer only what works.

### 4. The live view (M12), with a STOP in the middle (gate G10)

The engine answers only its own machine and can't be embedded in another page. Leave that alone: no tunnel, no iframe. Instead, a small program on each rig (the publisher) sends a short approved list of fields to a small private server (the relay). JAQ Studios shows them in the same client, watch-only and behind sign-in.

- I turn it on once per rig. After that it comes back by itself when the rig restarts, shows clearly that it is on, and stops with one command. Each rig has a key I can cancel, and a silent rig shows as offline.
- The safe list is one word for what each agent is doing, whether it is a session or a helper and whose, who needs me and since when, times, counts, and names I choose for rigs, projects and agents. Everything else is dropped, above all code, commands, prompts, paths, messages and credentials. No route exists for Allow, Deny or Open session.
- The known trap: the engine treats any open event or agent stream on a project as someone who can answer, and holds that project's permission prompts, by default for up to 90 seconds. A publisher must not count. Write that failing test first.
- Start from `deploy/staging/` (read-only, merged, never deployed) and `docs/spikes/S-3-staging.md`.
- If the threads setting up my rigs already give you a connection to them, use it, and don't change that setup from here.
- The JAQ Studios side goes in its own private repo, by that repo's rules. Open a PR there, and don't merge or deploy it before the two answers below.

First build only the local half, on one machine with the fixture. Then stop and show me. Before you build or deploy anything hosted, I decide:

- whether to lift the deployment hold in #432, who can open the page, and what it may cost a month
- which fields to send. The safe list can't say what anyone is working on, so also show me a fuller one with file names, task titles and one-line summaries, and what each could reveal
- the exact new wording for ARCHITECTURE.md section 13, the constitution and `docs/guide/privacy.md`, which promises that nothing leaves the machine

After my yes, deploy to staging, prove that a signed-out visitor is refused, and send me the link. A second yes puts that exact release live. For the live view, those two answers replace CLAUDE.md's deploy rule.

### 5. Desktop apps (M13), then STOP before publishing (gate G11)

This is a thin window around the page the engine already serves, never a second copy of the interface. Install, open, and see your agents, with no terminal.

- The app uses the engine that is running or starts one, connects a project the way the CLI does, and shows what will change before it writes anything.
- When it starts the engine, it takes the one-time pairing link straight from that process. When one is already running, it asks once for the link that engine's terminal prints. Never add a route that hands out pairing codes, or a token that can approve requests.
- Add a small window that stays on top, a tray or menu bar icon with the needs-me count, a notification when someone needs me, and opening at login as a choice.
- **Tauri or Electron: measure it.** You prefer Tauri 2, which is smaller, but on Linux its 3D can silently drop to slow drawing. A Claude review leans to Electron 46 (due 5 January 2027), the first whose built-in Node fits this engine. Run the same build and fixture in both, next to Chrome, in a throwaway folder that also holds any missing tools, such as Rust. To pass: 55 fps while moving, idle CPU within 2 points of Chrome averaged over several runs, under 400 MB for all processes, nothing drawn while minimized, and 20 launches without a blank window. The lighter one that passes on every machine you can reach wins. A blank window or a city that won't draw rules one out on that system until it is fixed. If neither passes everything, go with the one that draws the city reliably on the most systems, and tell me what it misses.
- **Windows.** There is no record of Taskville running natively on it. Expect at least four blockers: the token file's permission check, the hook installer, matching `C:\` paths to projects, and `pnpm bootstrap`. First do a Windows window watching an engine inside WSL2, then the engine and hooks on Windows itself.
- **Proof.** Add macOS and Windows to CI. A system is supported only after a real start, pair, watch and answer on it, and WSL2 counts as neither Linux nor Windows. For a machine you can't reach, give me one command to run there. The answer part adds an entry to `~/.claude.json`, which I held back in #289, so ask me first.
- **Before publishing.** Unsigned test builds are fine. At the stop, tell me what signing costs and what people see without it. The repo has no license yet, so ask me to pick one.

### 6. Finish

Run every check again and show me before and after at the same moments. Have a fresh Claude and a fresh Codex agent try to break it. Update the README, `docs/guide` and the screenshots.

## Checks

Five fresh viewers per design (agents, some Claude and some Codex) look at the scored second of Everyday, at 1440x900 by day and at actual size, and answer the glance questions. Then they see the city with no agents, and three frames of the walk. Two more say what they notice first when the picture is blurred past reading. They are critics, not people, so my own look decides. If a number hurts the design, say so and suggest a better one.

| Check | Must reach |
| --- | --- |
| Says who needs me, for what, and what I can do | right every time |
| Says who is doing what, and what just happened | 4 of 5 viewers |
| Finds where work happens, with no agents in the city | 4 of today's 6 work areas (Dispatch, Workshop, Test Lab, Review, Security, Archives), by 4 of 5 viewers. How the projects share them is up to you |
| Says why an agent is walking | 4 of 5 viewers |
| Stands out first when blurred | whoever needs me |
| Agents at 1440x900, everyday | about 70 px tall, never under 48, helpers never under 32 |
| An agent's outline against what is behind it | at least 3 to 1, day and night |
| Text | at least 14 px and 4.5 to 1 contrast, and about 24 px for main labels on the second monitor |
| Labels through the busy minute | never overlap, never cover someone who needs me, always clear whose they are |
| Getting to a request | one click or one key from anywhere |
| 480x360 window | nothing overlaps or is cut off |
| A change shows (real app) | within 1 second of reaching the browser, even while the agent is still walking |
| Speed with 6 agents (real app) | no worse than today: 60 fps moving, 20 at rest, compared the way #560 says |

## What you may do without asking

- Use milestones M11 to M13, and create gate issues G9 to G11 for the three stops. My "autoaccept everything" from November does not cover them. My answer in this thread passes a gate: copy it to the gate issue, minus anything private, and close the issue only if I say so.
- G10 holds up only the hosted half and G11 only the publishing, so start the next stage while I decide. These stops come before a milestone is finished, so they don't wait for its retrospective. Still write one when each milestone ends.
- Merge reviewed, green PRs with `gh pr merge --merge --admin`, as I said in #295.

Changes to scope, security (ARCHITECTURE.md sections 1, 4, 9 and 13) and the constitution always come to me first, with the exact words.

## Never

- Deploy, publish, buy or sign anything, or change settings outside this repo, without my OK.
- Put anything private in this public repo, its issues or its PRs: how JAQ Studios is hosted or signed in to, hostnames, account IDs, email addresses, or names, paths and pictures from my real sessions. Keep those in this thread.
- Say something works on a system where you didn't run it.

## When you report

At each stop, tell me in plain words: what I can open, what you recommend, what ran on which system, what didn't run, and the decisions you need from me, each with a default.
