# Contract: desktop app (M13.04)

A window around the page the engine serves. It is not a second interface: it adds no route, reads
no token and hands out no pairing code.

## Commands

| Command | Behavior |
| --- | --- |
| `pnpm desktop [--home <dir>] [--port N]` | Starts the app from a checkout. `--home` defaults to `$TASKVILLE_HOME` or `~/.taskville`; a relative path is meant from the folder `pnpm` was run in. `--port` is the port of an engine the app starts and the port it looks at for a running one (default: the home's configuration, then 4807). The first run fetches Electron |
| `pnpm test:desktop [vitest options]` | Fetches Electron if needed, builds the web client if missing, typechecks `apps/desktop` and runs the real app against real engines with homes of their own under `$TMPDIR`, with no window on any screen. `TASKVILLE_DESKTOP_SHOW=1` shows the windows |

A second start with the same profile exits 0 and brings the first window forward. Closing the
window ends the app (M13.06 adds the tray). Ctrl-C in the terminal ends it too, and the engine it
started removes its `engine.json`.

## Electron

Pinned exactly in `apps/desktop/electron/package.json`, which is not a workspace member: `pnpm
install` and `pnpm check` neither download nor need it. The binary is fetched by the first
`pnpm desktop` or `pnpm test:desktop` and checked against the checksums in the npm package; the
variables that would use remote checksums are removed. Typecheck of the files that import
`electron` is part of `pnpm test:desktop`, not of `pnpm typecheck`.

Linux needs the libraries Chromium needs, among them `libnss3` and `libasound2t64`.

## Which engine

In this order:

1. The engine recorded in the home (`engine.json`), if it lives and answers `/health`: the rule of
   `taskville start`, the same code.
2. The engine whose link was last given to the app, if it answers as Taskville.
3. Whatever answers as Taskville on the port. "Answers as Taskville" is `/health` refusing a
   caller with no credential with `401` and `error.code` `unauthorized`.
4. Otherwise the app starts `taskville start --no-open` under Electron's Node as a utility process.

For 1 to 3 the app shows the city if its profile is paired, and asks for a link if it is not. For 4
it reads the one-time link from that process's output; the output is not stored or passed on, and
the link is in no argument, log, title or file of the app. If the start fails, the app's page says
why in one sentence, with a button to try again and the field for a link.

An engine the app started ends with the app. If it dies, the page says so and offers to start it
again. An engine that was running already is never stopped by the app.

## Pairing

As in a browser: the app's profile holds it. The app loads the engine's page without a link first
and adds a pairing only when the page says it is not paired. When the engine refuses the pairing,
the app restarts its own engine and pairs again, or asks for a link if the engine is not its own.

## The pairing link

`http://127.0.0.1:<port>/#pair=<code>` or the same with `localhost`, with `&keys=1` or without.
Nothing else is accepted.

## Windows

| | City window | App's own page |
| --- | --- | --- |
| Shows | one engine's origin | a local file of the app |
| Bridge | none (no preload) | `taskville.link(text)`, `taskville.retry()` |
| Node in the page | no; sandboxed, context isolated | the same |

The city window refuses: any other address (navigation, redirect, frame, request), new windows,
every permission except notifications of the engine's own page, downloads, webviews. A link of the
page goes to the system only if it is `https:` without credentials, or one of the editor schemes of
the page's settings (for the VS Code family only the `vscode://file...` form).

Because every other permission is refused, the city's copy buttons cannot write to the clipboard
in the app.

## Files the app writes

Electron's profile in its `userData` folder (`--user-data-dir` moves it) and, inside it,
`taskville-desktop.json` (mode 0600): the origin of the last link given, the window's place and
size, and whether it was maximized.

## Graphics under WSL

`pnpm desktop` sets `GALLIUM_DRIVER=d3d12` when it runs under Linux, `/dev/dxg` exists and the
variable is not set.
