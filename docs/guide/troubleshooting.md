# Troubleshooting

Start with:

```sh
taskville doctor
```

It prints one line per check, `ok` or `fail`, and a `fix:` line under each failure. Run `taskville doctor --json` for the same checks as JSON. The exit code is nonzero when any check fails. Pass `--home <dir>` if you use a non-default home. A command sends your token only to the engine that the home records as running, so `--url <base>` can only name that one.

The `hooks` check looks for Claude Code's hooks only, not Codex's.

Each check, with its fix:

| Check | Fails with | Fix |
| --- | --- | --- |
| `node` | `Node <version> is outside <range>` | Install Node 26.15.1 or a later 26, for example `nvm install 26`, then run `pnpm bootstrap` again. |
| `web` | `web client is not built` | Run `pnpm bootstrap`, or `pnpm --filter @taskville/web build` from the checkout. |
| `engine` | `no engine is running` or `no answer from <url>` | Run `taskville start`. Use the same `--home` as the engine. Where the message goes on to name a database, or says that the engine cannot read one, follow the `fix:` line instead. |
| `engine` | `the engine at <url> rejected the token in <home>` | Run `taskville start` with the same `--home` as the running engine. Doctor reads the token from that home. |
| `hooks` | `no Claude Code hooks point at <home> and <url>` | Run `taskville init` in the repository, or `taskville install claude-code --scope user` (or `--scope project`). |
| `shim` | `<path> is missing` or `is not executable` | Run `taskville install claude-code --scope user` again. |
| `curl` | `curl is not on PATH` | Install `curl` with your package manager. The hook shim needs it. |
| `project` | `this folder is not in any project` | Run `taskville init` in the repository. Doctor finds project hooks from any subfolder. |
| `project` | `could not list projects` | Fix the `engine` check; the `fix:` line is the same. |

## Other problems

- **The browser says the link is used or expired.** Press `p` in the engine's terminal for a new link, or restart `taskville start`.
- **The city is empty.** Run `taskville demo` to see agents, or `taskville init` in your repository and then start a Claude Code session there.
- **`start` says the web client is not built** and this is not a checkout. Reinstall, or point `TASKVILLE_WEB_DIR` at a folder with a built `index.html`.
- **`start` says a build failed.** Read the last lines it prints. Fix the reported error, then run `pnpm bootstrap` again.
- **`start` says `Taskville is already running at <url>`.** Use that engine, or stop it (Ctrl-C in its terminal) before starting another.
- **`start` says another `taskville start` holds the lock.** Wait a few seconds and try again. If it persists, check that no other `start` is running for the same home.
- **Port in use.** Use `taskville start --port <N>` with a free port, and open that port's URL.
- **An agent does not show up.** Confirm `taskville doctor` passes, that the repository is in a project, and that the session started after the hooks were installed.
- **A Codex session does not show up.** Codex runs a new hook only after you trust it: start Codex, open `/hooks`, and trust the Taskville hooks.
- **Prompts do not appear in the city.** Check the `hooks` and `engine` checks.
- **A prompt cannot be answered in the browser.** The request says why. See [when a request cannot be answered here](pairing-and-prompts.md#when-a-request-cannot-be-answered-here). For Codex, click the project's button at the top before the prompt arrives.
- **A request shows no input.** Read the reason on its card first. If privacy mode is on, turn **Hide code in the city** off in settings to review and answer. If the request is not held by Taskville, that changes nothing: answer it in the terminal, and start Claude Code [with the token](install.md#let-the-browser-answer-prompts) next time.
- **The page says the engine is offline.** Start it again with `taskville start`. What is on the screen is what was last known.
- **No sound or no notifications.** Both are off until you turn them on in settings. A notification appears only while you are not looking at the tab.
- **The single keys do nothing.** Check **Single-key shortcuts** in settings, and that the focus is not in a text field or a dialog.
- **The city is not drawn.** The browser could not draw it (it needs WebGL 2). Requests and agents are listed instead.
- **Cancelling a computer that shares to a hosted relay.** Cancel its rig key at the relay first, and its pass once it has stopped. A cancelled key stops it at once. A cancelled pass only slows it, to one try every 5 minutes.
- **Something else.** Run `taskville doctor --json` and include its output in an issue.
