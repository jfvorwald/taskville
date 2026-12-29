# Desktop app (M13)

Brief: [stage 5](../../handoffs/M11-START.md). Look: the living miniature as merged in M11. Gate: [G11](https://github.com/jfvorwald/taskville/issues/568), which holds publishing only. Building goes on while the owner decides G10.

Install, open, and see your agents, with no terminal. The app is a thin window around the page the engine already serves, never a second copy of the interface.

## What is built

```text
app ---finds or starts---> engine (127.0.0.1) ---serves---> the page
 |                                                            ^
 +-- main window, small window: load that page, nothing else --+
 +-- tray: the count in the page's title ("(2) Taskville")
```

| Part | Rule |
| --- | --- |
| Finding the engine | the one recorded in the Taskville home, if it lives and answers `/health`, as `taskville start` does. Otherwise the app starts one |
| Pairing | an engine the app started prints its one-time link to the app alone, which loads it. An engine that was running already: the app asks once for the link its terminal prints. The pairing then lasts, as in a browser. No route hands out codes |
| Windows | they load the recorded engine's origin and nothing else. No Node, no file access and no bridge in the page. Other addresses go to the system's browser. The link is never in an argument, a log or a title |
| Rights | the app reads no token. The page answers requests as it does in a browser, with the exact input on screen. Tray and notifications only show the window |
| Tray | the count comes from the page's title, which counts every project. No own stream |
| A window that is put away | it is a hidden tab: nothing is drawn, the count goes on. When it holds a request is the rule that hidden tabs have today, checked in M13.06 and not changed here |
| Connecting a project | the app runs `taskville init` and `install`: first the preview, on screen in full, then the same command after a yes. It writes nothing itself |
| Ending | closing a window leaves the app in the tray, and it says so the first time. Quit ends the app, and the engine if the app started it |

## Which wrapper

Measured, not guessed (M13.01). The same build and fixture in Tauri 2, Electron 46 and Chrome, on every machine that can be reached: this Linux (WSL2, through its display bridge) and the Windows it runs on.

| Must reach | How it is measured |
| --- | --- |
| 55 fps while moving | frames the page draws, everyday moment, 1440 x 900 |
| idle CPU within 2 points of Chrome | all processes of the app, mean of several runs |
| under 400 MB | all processes, shared memory counted once |
| nothing drawn while minimized | frames the page draws |
| 20 launches without a blank window | a picture of each |

The lighter one that passes everywhere wins. If neither passes everything, the one that draws the city reliably on the most systems, and the owner is told what it misses. A blank window or a city that is not drawn rules one out on that system until it is fixed.

Two facts found while planning, 28 December 2026: Electron 46 is at beta 8 and carries Node 26.15.1, which this engine accepts (`>=26.8.2 <27`), so the app would need no second Node. Electron 45, the current release, carries Node 24 and does not. With Tauri the app has to bring a Node of its own, which counts as size.

WSL2 is evidence for neither Linux nor Windows when it comes to what is supported. It only takes part in the choice.

## Windows

Found by reading; each is proven on Windows before it is called fixed.

| What | Where |
| --- | --- |
| The check of the config file refuses every file: Windows has no modes, and Node reports them as open to all. The token file has the same rule | `apps/engine/src/config/config.ts`, token and key files |
| A project is found by its path with POSIX rules only: `C:\` paths match nothing | `apps/engine/src/sources/claude-code/resolve-project.ts`, Codex beside it |
| The hook shims are shell scripts that need `curl` and `kill -0`, and the installer checks owners and modes | `apps/cli/src/hooks`, `apps/cli/src/commands/install*.ts` |
| `pnpm bootstrap` runs `pnpm` without the extension Windows needs | `scripts/bootstrap` |

First a Windows window that watches an engine inside WSL2, then the engine and the hooks on Windows itself.

## Tickets

| ID | Title | After | Owns | Done when |
| --- | --- | --- | --- | --- |
| M13.01 | [Measure Tauri 2 and Electron 46](https://github.com/jfvorwald/taskville/issues/711) | - | `docs/tasks/M13.01.md` | The table above filled in for both, on both systems, with Chrome beside them. The engine started by Electron's own Node. Everything in a throwaway folder |
| M13.02 | [The engine and the command line on Windows](https://github.com/jfvorwald/taskville/issues/712) | decision D2 for the file check | `apps/engine/src/config/`, `resolve-project.ts` of both tools, `scripts/bootstrap/` | On Windows: bootstrap, start, pair, `project add` with a `C:\` path, an event routed to it |
| M13.03 | [Hooks on Windows](https://github.com/jfvorwald/taskville/issues/713) | 02 | `apps/cli/src/hooks/`, `apps/cli/src/commands/install*.ts` | Each installed hook runs under Claude Code's and Codex's real shell on Windows with recorded input; nothing is sent when the engine is down |
| M13.04 | [The app: find or start the engine, pair, show the city](https://github.com/jfvorwald/taskville/issues/714) | 01 | `apps/desktop/` | Opens on a paired city with no terminal, both ways of pairing. Navigation, permissions and new windows refused by test |
| M13.05 | [Connect a project in the app](https://github.com/jfvorwald/taskville/issues/715) | 04 | `apps/desktop/`, `taskville init` output | The whole change on screen before anything is written; a no writes nothing |
| M13.06 | [Small window, tray, notifications and opening at login](https://github.com/jfvorwald/taskville/issues/716) | 04 | `apps/desktop/` | On top at 480 x 360; the count is right after a restart of the engine; a notice shows the window and answers nothing; opening at login is off until chosen |
| M13.07 | [macOS and Windows in the checks](https://github.com/jfvorwald/taskville/issues/717) | 02, decision D1 | `.github/workflows/` | `pnpm check` and the app's start on both, on a pull request |
| M13.08 | [Test builds, the proof per system and the paper for G11](https://github.com/jfvorwald/taskville/issues/718) | 03, 05, 06 | `docs/tasks/`, build scripts | Unsigned builds. Start, pair, watch and answer on each reachable system. One command for each system that is not. Signing costs, what people see without it, licenses to pick from |
| M13.09 | [Ctrl-C ends the engine while a page is open](https://github.com/jfvorwald/taskville/issues/720) | - | `apps/engine/src/http/server.ts` | The engine ends within a second of Ctrl-C with a city open. Found by the app, which starts and stops engines |

## Rules

- A system is supported only after a real start, pair, watch and answer on it.
- Nothing is published, signed or bought. The builds stay on this computer and, if D1 allows it, in the runs of this repository.
- Nothing on the owner's computers outside the repository is changed: no installer is run, tools live in a throwaway folder, and the app is tried with a Taskville home of its own.
- An entry in `~/.claude.json` for the answer part still needs the owner's word (#289).

## Complexity tracking

| New | Why | Simpler, and why not |
| --- | --- | --- |
| `apps/desktop` and one wrapper | the brief: install, open, see your agents, with no terminal | an installed web page: it cannot start the engine, stay on top or sit in the tray |

## For the owner

[Decision](https://github.com/jfvorwald/taskville/issues/710): macOS and Windows runs on GitHub, the rule for private files on Windows, and the wording for the app. At G11: the license, signing and publishing.
