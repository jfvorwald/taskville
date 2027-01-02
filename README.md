# Taskville

A little city where your agents get to work.

Taskville is a local 3D city that shows your Claude Code and Codex agents while they work. A glance tells you who needs you and for what, who is doing what on what, and what just happened. It is meant to sit on a second monitor or in a corner of one.

![The city with six robots in it. Two have raised an amber hand, each with an amber card: one asks to run "pnpm test -- canopy", one needs permission for something unknown. The other cards say what each robot is doing, such as which file it is editing.](docs/screenshots/city-cyberpunk.png)

It runs on your computer, for one person. A small engine records what the agents report, and the city in your browser shows it. Taskville watches agents and lets you answer their permission prompts. It does not start or schedule them.

**Status:** pre-release. There is no published installer and no hosted version. Milestones M1 to M6 and M8 to M11 are built. Private staging (M7) is held. A watch-only view of several computers (M12) and the desktop app (M13) are in progress. Linux, including WSL2, is where Taskville is used today. The tests also run on macOS and Windows.

## What you see

One city holds every project. Each project has a color, and the buttons at the top limit the city to one project. Buildings are kinds of work: Dispatch, Workshop, Test Lab, Review, Security and Archives. Each session is a robot, and each helper (subagent) is a smaller one.

Beside a robot, a card says who it is, in which project, and what it is doing: the file it reads or edits, or the command it runs. Where Taskville is guessing, the card says "possibly". The line at the foot says what happened last, such as a commit.

Sometimes a speech bubble says a short built-in line. It never shows text an agent wrote. Elsewhere, one masked line of a session's name, or of your prompt if you opt in, can show; privacy mode hides it.

### Who needs you

A robot that waits for you stops and raises an amber hand. Its card turns amber and shows a number, how long it has waited, and the command or file it asks about, taken from the request itself, not from the agent's account of it. The same number stands under the robot. The header counts them ("2 need you"), and so does the tab title. Sound and desktop notifications are there if you turn them on.

Click the card, or press its number, to read the request.

![A request opened beside the city: the working directory, the exact input of the command, a box for a note, and the buttons Allow once, Deny and Open session.](docs/screenshots/permission-card.png)

- **Allow once** and **Deny** answer a permission prompt that Taskville is holding. A note to the agent can go with Deny. There is no "always allow" and no bulk approval, and no key allows or denies.
- You see the exact input before you can press Allow. Values that look like secrets are masked, and you reveal them before you can allow.
- Only a paired window on the same computer can answer.
- Where Taskville cannot answer, the card says why. It offers **Open session** instead, or tells you to answer in the terminal.

See [pairing and answering prompts](docs/guide/pairing-and-prompts.md) for how long a prompt is held and how Claude Code and Codex differ.

### Who is doing what

Click the card of a robot that is not waiting for you to open its panel: who it is, where it works, its current file, and tabs for **Live** (its recent tool calls), **Files** (what it touched) and, for an agent with helpers or teammates, **Crew**.

![The panel of a working session: its project, folder and current file, and the Live tab with a finished edit and a running one.](docs/screenshots/agent-live.png)

The **Agents** button (or `L`) lists everyone, for the keyboard and screen readers.

![The list of agents beside the city, each with what it is doing and its project. The two that need you are first.](docs/screenshots/agent-list.png)

On a busy day the requests still stand out, each with its number.

![A busy city with twelve agents in two projects. Three amber cards numbered 1 to 3 stand out from the other cards.](docs/screenshots/busy-city.png)

### What happened before

**History** (or `H`) replays one project's recording. Drag the timeline, step from moment to moment, or play it. It is read-only, nothing in it can be answered, and **Back to live** says how many need you now. While a window shows History it holds no prompts.

![History: the city as it was at one recorded moment, with a request in it, a "Back to live · 2 need you" button and a timeline at the bottom.](docs/screenshots/history.png)

### Themes and settings

Four themes, by day and by night. The choice changes the look only.

| Cyberpunk | Steampunk |
| --- | --- |
| ![The city in the Cyberpunk theme by day, dark blue with lit cyan windows.](docs/screenshots/city-cyberpunk.png) | ![The city in the Steampunk theme by day, in brown, brass and cream.](docs/screenshots/theme-steampunk.png) |
| **Solarpunk** | **Frutiger Aero** |
| ![The city in the Solarpunk theme by day, with green roofs on a pale ground.](docs/screenshots/theme-solarpunk.png) | ![The city in the Frutiger Aero theme by day, in light blue with a pool in the middle.](docs/screenshots/theme-aero.png) |

![The city in the Cyberpunk theme at night, darker, with lamps and windows lit.](docs/screenshots/night-cyberpunk.png)

Settings holds the theme, day and night (by your clock, or always one), reduced motion, sound, desktop notifications, **Hide code in the city** for a shared screen, and whether single keys work as shortcuts.

![The settings panel open beside the city, listing theme, day and night, reduced motion, sound and the other switches.](docs/screenshots/settings.png)

### Small windows

In a small window the city shrinks and the requests come first. A window of 480 by 360 still shows two of them; a narrow window lists everyone below the city.

| 480 by 360 | 390 by 844 |
| --- | --- |
| ![A small window: a small city and two amber request cards below it.](docs/screenshots/small-window.png) | ![A narrow window: a small city, two amber request cards, then a card for each other agent.](docs/screenshots/narrow-window.png) |

## Try it

Requirements: Node 26.15.1 or a later 26, pnpm 12, and `curl` for the hooks.

```sh
pnpm bootstrap     # checks Node and pnpm, installs, builds the web client, offers a `taskville` command
taskville start    # runs the engine and opens the browser to pair

# In a Git repository you want to watch:
taskville init     # adds the repository as a project and offers the Claude Code hooks
```

Without the `taskville` command, write `pnpm --dir <checkout> taskville` instead, with the folder of your Taskville checkout. That works from any repository. For Codex, run `taskville install codex --scope project`. No real session handy? `taskville demo` plays invented agents. If something is off, `taskville doctor` checks each piece and says how to fix it.

The **[user guide](docs/guide/README.md)** covers [install](docs/guide/install.md), [pairing and answering prompts](docs/guide/pairing-and-prompts.md), [privacy](docs/guide/privacy.md), [agent teams](docs/guide/agent-teams.md) and [troubleshooting](docs/guide/troubleshooting.md).

### Desktop app

From a checkout, `pnpm desktop` opens the city in a window of its own. It uses the engine that is running or starts one, and pairs as a browser does. The first run downloads Electron; `pnpm install` does not. On Linux it needs `libnss3` and `libasound2t64`. After pulling new code, rebuild the web client (`pnpm --filter @taskville/web build`). Every rule: [the desktop app's contract](specs/001-headless-foundation/contracts/desktop.md).

`pnpm desktop:build` makes a test build that starts without Node or the checkout. It is not signed. The first ones to download, for Linux, macOS and Windows, are on the [releases page](https://github.com/jfvorwald/taskville/releases). On GitHub's machines such a build was started, paired, watched and answered with on Ubuntu, on Windows Server and on a Mac with Apple silicon, with invented sessions. No person has used one yet. How to connect a project, and what each system says first: [the desktop app](docs/guide/desktop-app.md).

Known limit: an engine the app knows only by its pairing link (one in WSL2 seen from Windows) is found again by its address, as in a browser, so whoever takes that port gets the session the app keeps for links. The other limits are in the contract.

Run the project checks with `pnpm check` (typecheck, lint, and unit tests).

## Documentation

- [Architecture](ARCHITECTURE.md)
- [Runbook](docs/RUNBOOK.md): backup, compatibility, rollback, and promotion
- [UI models and mockup archive](docs/ui/README.md)
- [Constitution](.specify/memory/constitution.md)
- [Feature specs](specs/)
- [Roadmap](docs/ROADMAP.md) and [project board](https://github.com/users/jfvorwald/projects/2)
- [Status](docs/STATUS.md), [working rules](CLAUDE.md)
- [Milestone retros](docs/retros/README.md) and [lessons learned](docs/LESSONS.md)

The pictures in `docs/screenshots/` are of the built client, playing invented moments from [fixtures/moments](fixtures/moments/README.md) on a throwaway engine. No real session, path or prompt is in them. [How to remake them](tests/e2e/web/README.md#the-readmes-pictures).

## License

[MIT](LICENSE).
