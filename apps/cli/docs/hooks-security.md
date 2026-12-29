# Hook shim and OTel helper: security notes

The general security model is in ARCHITECTURE.md section 13. This note covers both telemetry shims, the Claude Code OpenTelemetry headers helper and the Codex permission forwarder.

## Prompt and title handling on upgrade (M11.09, #577)

Updating the checkout leaves earlier hook copies in place. Those copies can still write raw prompts and titles when the engine is unavailable. Preview each scope with `taskville install claude-code --scope project --dry-run` or `taskville install codex --scope project --dry-run`. For a user-wide install use `--scope user` instead. Review the paths and the change to the hook commands before installing. The installer does not rewrite existing spool files.

Prompt excerpts default to off. Adding `--prompt-line` to the preview and the install enables them for that scope. Reinstall without the option to stop future excerpts in the selected scope. Other installations can still capture prompts. Repeat the change in each scope where you enabled it. A session's explicit title has its own field. For either kind of text the limit is the first physical line, up to 96 Unicode code points including any ellipsis. A blank line does not authorize reading the next line. When the first line may pass a credential, the filter leaves the whole line out and still records the event. Examples are a password or user flag, a value given to a secret name, a URL with a user and password, and an authorization header. It prefers to leave a line out when unsure, so some ordinary prompts lose theirs. A recognized token format such as an API key is masked in place. A project name, a private phrase, a password written in an ordinary sentence or a secret in an unrecognized form can remain readable.

The installer writes the following commands for both providers.

- `UserPromptSubmit` and `SessionStart` use `--context` with an explicit event name, the installer's absolute Node path and the installed filter. The shim clears the inherited environment for that process. It reads bounded input in memory and passes only the projected fields on to temporary storage, the engine or the retry file. The filtered Claude path skips helper return notifications.
- If a working directory looks like it contains a secret, the filter skips the context event. This can happen even with prompt capture off. A long, random-looking part of a path can trigger the check across a directory separator. Removing or shortening the path could send the event to the wrong project.
- Other telemetry uses `--tool` with the existing shell and curl path. Tool inputs and outputs can still contain unredacted data in the private spool. Keep the whole Taskville home private.
- An old command with no mode can reach the updated shim when scopes share a home. It cannot opt in to excerpts. If it cannot classify its input safely, the event can be lost.

Before registering either provider, the installer checks the Node executable and the directories leading to it. The file must be executable, owned by you or root, and protected against group and other writes. A directory on that path that other accounts can write prevents installation, even a sticky one such as `/tmp`. If the check fails, run the installer with a private Node installation. Leave shared directory permissions alone. Each context hook repeats the ownership and write checks on the real path before it starts Node. If the path has moved, or another account could replace it, the hook skips the record and prints a fixed notice. Reinstall after moving or upgrading Node. What a hook repeats reads owners and permission bits only, never a macOS access list (below), so don't open Node through one after installing. These checks use only `/usr/bin/find`, `/usr/bin/readlink`, `/usr/bin/id`, `/usr/bin/env` and `/bin/cat`. On a system without them, context hooks are skipped and other telemetry still works.

A missing runtime or filter, malformed input or a timeout can cost a context event. The agent can continue. A failed filter cannot fall back to the original bytes. Oversize input gets the existing size marker. A failed POST reuses the event ID and the filtered payload in `$TASKVILLE_HOME/spool`.

Treat the spool and local `$TASKVILLE_HOME/taskville.db` as sensitive. The hook change alone does not put a line on a label. M11.10 covers ingest, replay and which local readers can see it. Once recorded, a masked excerpt lives as long as its event. Anyone with read access to those files can see it. Turning on privacy mode or disabling future capture does not erase it.

## macOS access lists (M13.15, #773)

On a Mac an access list is separate from the mode: a file that reads 0644 can be writable for an account that its owner let in by name. So wherever Taskville refuses a home, a program or a folder by its mode, it also reads the list with `/bin/ls -lde` (full path, no shell, five seconds, `LC_ALL=C` and no other variable): the hook installer, the engine's home and the folders it makes in it, the command line before it reads `engine.json`, `watch on --keep` and `watch run`, and the desktop app's "Open at login". The self-hosted relay asks it about its rigs folder. All of them ask one function, `macListProblem` in `apps/engine/src/config/private-files.ts`. A path is asked about once until Node turns to its events again, so one installation does not start `ls` a hundred times for the same folders, and nothing is kept across a question to the user.

An entry is refused when it allows an account other than this one and root to write, append, delete, delete what is below, add files or folders, write attributes, change the permissions or take ownership. A right the function does not know is refused too, and so is a list it cannot read. Entries that only deny, which macOS puts on its own folders, are accepted, and so are entries that only let somebody read, except on the two folders below. The group `admin` is trusted by the desktop app's "Open at login" alone, whatever the mode of the file: whoever is in it can become root on a Mac. An entry that is only inherited by what is made later (`only_inherit`) counts like any other. The message names the path and `chmod -N <path>`, which takes the whole list away. The installer also copies a shim anew when a list opens the old one.

The Taskville home and the relay's rigs folder are nobody else's business (mode 0700), so there every entry that allows another account anything is refused, reading too (`lets <who> into it`), and nobody reaches a file in a folder that they may not search, so the single files in them (the tokens, `config.json`, `engine.json`, the watch key) need no list of their own. macOS hands a folder's list down to what is made in it, so a home or rigs folder that Taskville has just made is asked about before anything lies in it, and refused like one that was there before, with the command. Taskville itself never changes a list: between two steps on a path, somebody who may rename things in the folder above could make it lead to another file.

Not covered:

- A hook reads the home's list once, right before it makes the spool, and records nothing while any entry there allows anything or the list cannot be read. An entry for this account itself counts too, where the engine would accept it. Once there is a spool it does not ask again: the engine does, at its next start.
- The context hooks repeat the owner and mode checks on Node at every run, and do not read its list: that would start one more program at every prompt and session start.
- The engine judges its home and not the folders above it, as for modes.
- The self-hosted relay reads the list of its rigs folder once in a run, not at every sign-in, so an entry added while it runs is seen at the next start.

## Live engine rule (M7.30, #434)

The shim posts the CLI token and the payload for its hook mode, and the helper prints the token, only when `$TASKVILLE_HOME/engine.json` (written by `taskville serve`) exists as a regular file, its `url` equals the target origin (`TASKVILLE_URL` with trailing slashes stripped) and its `pid` is alive (`kill -0`). Otherwise the shim spools the event without contacting the port, and the helper prints nothing and exits 0.

The helper checks that `engine.json` is a plain file, names the target address and has a live process number. It does not ask for the proof that every `taskville` command asks for (M13.10) and does not look at who could have written the file, so a reused number, or a record with no `proof`, still gets it the token. The shell shims ask for no proof either.

The host `localhost` is treated as `127.0.0.1` in both the target origin and the recorded `url`; no other host is rewritten. The recorded `pid` must be 1 to 7 digits (some shells truncate an oversized pid to 0, and `kill 0` would signal the caller's process group).

This closes the case where the engine has exited and some other process took its port: a stale or missing `engine.json` no longer lets that process receive the token or the payloads.

## Remaining limit: same machine, same user

The check proves that the engine we started is alive, not that the process listening on the port is that engine. These remain possible:

- If the engine dies without removing `engine.json` (a crash or kill) and a process of the same user reuses the recorded pid, the record looks live to the shell shims (on Linux and macOS another user's pid fails `kill -0` with EPERM; Windows is another matter, and its program asks for a proof, below). If that machine also has a process on the engine's port, it receives the token.
- The engine can exit in the few milliseconds between the liveness check and the POST. This window is accepted.
- A process of the same OS user can write its own `engine.json` (naming a live pid such as its own) and listen on the target port. The shim and helper run as that user and trust the same files they read the token from, so they cannot tell it from the engine.

## Remaining limit: another account and the engine's port

Claude Code's permission hook is an `http` hook: it posts to the engine's address without checking who listens there. Another account that takes the port while the engine is down can read that request and answer it. This is accepted for a computer with one user (#284).

## OTel helper output is cached

Claude Code caches the helper's output and refreshes it periodically (debounced); it does not re-run the helper for every export. Two consequences:

- A header printed while the engine was live can keep being sent after the engine stops, until the next refresh. The token then goes to whatever listens on the port in that window.
- A helper run while the engine is down prints no header, so exports get 401 and metrics are lost until the next refresh.

Anything running as the same user can already read `$TASKVILLE_HOME/token` directly, so this rule narrows accidental and stale-port exposure; it is not a defense against a hostile same-user process. Defending against that would need the engine to authenticate itself to the shim, which is a design decision for the owner.

## Codex permission forwarder (A1.02)

`hooks/codex-permission-bridge.sh` is the command hook Codex runs for PermissionRequest. It applies the live engine rule above, then posts the hook body and the bridge token (`$TASKVILLE_HOME/bridge-token`) to `/v1/bridge/codex/permission` and prints the engine's answer to Codex, which acts on it.

A fake listener has the same standing as for the shim: a process of the same user that writes its own `engine.json` (naming a live pid such as its own) and listens on the target port receives the bridge token and the request, and could answer with an allow. The forwarder cannot tell it from the engine, so such a listener could forge an allow for a tool call. Defending against that would need the engine to authenticate itself to the forwarder, which is a design decision for the owner.

What the forwarder does now limit is the shape of the answer. It prints only the exact bodies the engine writes: the allow literal, or a deny whose only content is a message of bounded size (compact JSON, `hookEventName` `PermissionRequest`, no other key). Anything else (`updatedInput`, an `interrupt` flag, extra keys, another event name, an oversized message, text that is not JSON) prints nothing, so Codex shows its own prompt. A listener that is not the engine therefore cannot rewrite a tool call or end a turn through the answer, only allow or deny it.

Its temporary directory is `$TASKVILLE_HOME/.codex-permission.XXXXXX` (0700, removed on exit). The engine removes ones older than a minute that a killed hook left, when it replays the spool at start.

## Windows (M13.03)

On Windows one program, `hooks/taskville-hook.mjs`, does the work of the shell shims. The Node that ran the installer runs it, by its full path, with no shell, `curl` or Git Bash. Everything it needs is an argument. Claude Code starts it with `command` and `args`, which uses no shell (2.1.139 or later). Codex has no such form, so its hooks are command strings for PowerShell, with every argument single-quoted.

The rules above hold for it, and `test/shim/both-ways.test.ts` runs one table against both. It posts only to the recorded, living engine at its own address that proves itself, follows no redirect and no proxy of the environment, filters prompts and titles first with no way back to the original bytes, spools under the same event ID, and prints nothing but the two exact permission answers.

What differs:

- A token leaves only after a proof. On Windows the number in `engine.json` does not say whose process it is: the owner of a process decides who may open it, so another account can open its own to everybody, have the recorded number and take the port of an engine that crashed. So the program sends a new 32-byte challenge to `/health`, with no token, and sends the token only where the answer is the HMAC of it under the record's `proof` ([http-api.md](../../../specs/001-headless-foundation/contracts/http-api.md)), over the same connection. The engine's proof ends with its port: from the moment it closes, it answers no new request on an old connection (#765), so whoever takes the port cannot have a question answered there and pass it on. No proof in the record, a wrong one or none in time: nothing is sent, an event waits in the spool and a permission request stays in the terminal. The proof and the send share the one second that an event had, and the eight of a permission request. A process that is gone is not asked. One that may not be signalled is asked like any other, so an engine run as administrator gets its events; the holder of the spool lock counts as alive the same way. The shell shims of Linux and macOS ask for no proof, and Claude Code's own permission hook asks for none either (above). The commands of `taskville` themselves ask for the same proof before they send the token, on every system (`apps/cli/src/client.ts`, M13.10).
- A token file may end its line with CR and LF.
- Windows has no modes. Before it reads or writes, the program asks `icacls` for the access list of the home, the spool and the filter, and refuses a list that allows anybody but this account, the system and administrators. It does not read the owner; the installer, `doctor` and every start of the engine do. It runs the `icacls.exe` of an absolute `SystemRoot` only.
- It never makes the home: a folder Node makes takes its parent's access list. Where the home was moved away, the hooks do nothing until the engine or the installer has made it again.
- The installer checks the Node program before it names it in a hook: no other account may change the file, add to its folder, add folders beside its folder, or replace any folder above it. A hook does not repeat this check. Somebody who can replace that Node already runs what they like as you.
- The installer makes the Taskville folder with its access list before anything goes into it, and refuses a home whose parent lets another account add folders: it could make the home anew after it was moved away, and the installed hooks would run what lies there. Uninstall the hooks before moving a home away.
- A new file takes its folder's access list. So a settings file is rewritten, and a backup copy of
  it made, only where a new file in its folder gets the same list: the same entries in the same
  order. Otherwise nothing is written, and the message names the `icacls` command that gives the
  file its folder's list again.
- A project can come from an archive with a `.git` file that points at a network share. `init` asks
  Git for the project's folder, and Git itself then looks that share up.
- `NODE_OPTIONS` in the agent's environment applies to the hook program, as to any Node program the agent starts.
- `--otel` is refused: its helper is a shell script.

