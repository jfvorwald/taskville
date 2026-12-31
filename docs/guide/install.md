# Install and first run

## Requirements

- Node 26.15.1 or a later 26
- pnpm 12
- `curl` on your PATH (the hooks use it)
- A Git repository you want to watch, and Claude Code or Codex if you want live agents

Taskville runs on your machine only. Nothing is hosted, and there is no published installer. Linux, including WSL2, is where Taskville is used today. The steps here are written for it.

## 1. Bootstrap

From a checkout of this repository:

```sh
pnpm bootstrap
```

Bootstrap checks Node and pnpm, installs dependencies, builds the web client, and offers a `taskville` command. The web build runs quietly; if it fails, bootstrap prints the last 30 lines of its output.

If you decline the `taskville` command, you can still run every command as `pnpm taskville <command>` from the checkout, and as `pnpm --dir <checkout> taskville <command>` from any other folder, such as the repository you want to watch.

## 2. Start the engine and pair your browser

```sh
taskville start      # or: pnpm taskville start
```

`start` runs the engine in the foreground and opens your browser to a one-time pairing link. See [pairing and answering prompts](pairing-and-prompts.md). Use `--no-open` to print the link without opening a browser, or `--port N` for another port. Press Ctrl-C to stop the engine.

If an engine is already running for the same home, `start` says so and does not start a second one.

## 3. Add your repository

In a Git repository you want to watch:

```sh
taskville init
```

`init` adds the repository as a project (once; running it again says it is already set up) and offers the Claude Code hooks for that project. For Codex, see [below](#codex). Answer `y` to install them, or pass `--yes` to skip the question. Pass `--no-hooks` to add the project without touching Claude Code settings. Pass `--name <name>` to choose the project name.

`init` writes project hooks to `.claude/settings.local.json`, which holds machine-specific paths. Add that file to `.gitignore` if your repository does not ignore it already.

To install the hooks later, or at user scope for every project:

```sh
taskville install claude-code --scope project
taskville install claude-code --scope user
```

At project scope the hooks are written to `.claude/settings.local.json` in the project. At user scope they are written to `settings.json` in `~/.claude`, or in the folder that `CLAUDE_CONFIG_DIR` names. `taskville install codex` writes `.codex/hooks.json` in the project, or `hooks.json` in `~/.codex` or in the folder that `CODEX_HOME` names. Uninstall looks in the same place, so run it with the same value of the variable.

### Let the browser answer prompts

Telemetry works as soon as the hooks are in. To answer Claude Code's permission prompts from the browser, Claude Code also needs the bridge token, passed for that launch only:

```sh
env TASKVILLE_BRIDGE_TOKEN="$(cat ~/.taskville/bridge-token)" claude
```

Without it, prompts still appear in the terminal as usual. `init` prints this line with your real token path, also when you run it again.

### Codex

```sh
taskville install codex --scope project    # in the repository
taskville install codex --scope user       # for every project
```

This writes `.codex/hooks.json` and leaves `config.toml` alone. Codex runs a new hook only after you trust it: start Codex, open `/hooks`, and trust the Taskville hooks. Codex needs no token on its command line.

A project's `.codex/hooks.json` holds paths of your machine. Do not commit it, or the `.taskville-backup` file beside it.

### Prompt lines

By default no words of your prompts are kept. With `--prompt-line` on `taskville install`, the city can show the first line of a prompt, masked. Read [what that keeps](privacy.md#session-names-and-prompt-lines) first.

### Installing hooks by hand

Both commands show the exact settings change and ask before writing. Add `--dry-run` to look without writing. To remove Taskville's entries again:

```sh
taskville uninstall claude-code --scope user
```

Uninstall removes only Taskville's entries (`taskville uninstall codex` for Codex). Use the same `--scope` you installed with, and `--project-dir <dir>` for a project scope outside the current folder.

## 4. See the city without a real session

```sh
taskville demo
```

`demo` plays six invented agents and their helpers, with no flags needed. It is the quickest way to check that the browser and engine work. The invented requests are not held by a real agent, so they cannot be answered.

## Checking the setup

```sh
taskville doctor
```

Doctor prints one line per check and a `fix:` line for each failure. The checks, and what to do about each, are in [troubleshooting](troubleshooting.md).

## Where Taskville keeps its state

Everything lives in `~/.taskville` by default: the event log, the pairing records, and the CLI token (mode 0600). Override it with `--home <dir>` after any command (for example `taskville doctor --home /tmp/tv`; options before the command name are not accepted), or with the `TASKVILLE_HOME` environment variable. Use the same home for `start`, `init`, `install`, and `doctor`, or they will not find each other.

## Updating and removing

- After you pull new code, run `pnpm bootstrap` again. It is safe to repeat.
- To stop Claude Code telemetry for a repository, run `taskville uninstall claude-code --scope project` in it. The engine still watches the repository's Git activity while the project is registered, and there is no command to remove a project yet.
- To remove Taskville's hooks from user settings, run `taskville uninstall claude-code --scope user`.
- For Codex hooks, use `taskville uninstall codex` with the same `--scope`.
