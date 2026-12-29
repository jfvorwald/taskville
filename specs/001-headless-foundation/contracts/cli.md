# Contract: `taskville` CLI (feature 001 subset)

Global options: `--home <dir>` (default `$TASKVILLE_HOME` or `~/.taskville`),
`--url <base>`, `--json` (machine output). `--help` or `-h` after a command or subcommand
prints its usage on stdout and exits 0, whatever else is given, and nothing is read, asked or
started. The URL is resolved in order: `--url`,
`$TASKVILLE_URL`, the `url` in `<home>/engine.json` (M7.08) when it is an `http:` URL on
exactly `127.0.0.1` or `localhost` with an explicit port and no userinfo, and its `pid` is
alive (`process.kill(pid, 0)`; EPERM counts as alive; the pid must be a positive integer up to 2147483647, since 0 and negatives signal whole process groups), then `http://127.0.0.1:4807`. A missing,
malformed, stale or non-loopback `engine.json` is ignored silently. The file is read as
`taskville start` reads it (below), without waiting on what is no plain file and no further than
64 KiB. Only a file or home that is not there counts as missing: any other failure to look at or
read it is a refusal that names the file. A file that is read and is not a record (no JSON, over
64 KiB, no loopback URL) is ignored: the engine writes a record whole, by a rename, so a broken one
is nothing it left, and refusing it would stop every command until someone removed it. One that `start` would refuse is not taken for a missing one: a command that would send the
token stops with the reason (exit 1) and sends nothing, also where `--url` or `$TASKVILLE_URL`
names the address, and `doctor` says the reason. Only the URL's origin is used. An address found
this way is no permission to send: that is the rule below. An unreachable engine exits 3
and the message names `taskville start`. `--url` and `$TASKVILLE_URL` must be `http://127.0.0.1:<port>` or `http://localhost:<port>` (no userinfo, path or query); anything else exits 1 before any request, so the CLI token is never sent off the machine (M7.10). Under `pnpm taskville`, the working directory is `$INIT_CWD` (the folder pnpm was run from) when the process runs in the checkout root; elsewhere `INIT_CWD` is ignored.
`--piped`, first of all arguments, is for a program that shows a command to a person and passes on
the answer (the desktop app, M13.05): stdout is JSON lines, `{"text": ...}` for what is printed and
`{"ask": ...}` for the question, so nothing shown can pass for the question. Only the line `yes` on
stdin is a yes; the end of stdin is a no. stderr stays plain text.
Human output to stdout, diagnostics to stderr. Every request sends
`Authorization: Bearer <token>` from `<home>/token` ([http-api.md](http-api.md)).

**Who gets the token (M13.10, decision #612).** Every command sends it only to the live engine
recorded in the home, once that engine has proven itself. Before each request the command reads
`<home>/engine.json` as `start` does. The record has to be one as `serve` writes it (below), with
`startedAt` and `proof`; its address has to be the command's (`localhost` counts as `127.0.0.1`);
its process has to run, as for `start`; and what listens there has to prove that it holds the
record's `proof` ([desktop.md](desktop.md#the-proof)), asked with no token. The request then goes
over the same connection. A connection that has proven itself is kept for the next request for 2 s
and then closed; a new one is proven first, and one that proves nothing is closed at once. Otherwise
nothing is sent and the command exits 3 and says what helps. With no record, one whose process is
gone, or no valid proof, that is `taskville start`. A record for another address is named in the
sentence, which says to leave out `--url` or to unset `$TASKVILLE_URL`, whichever named the other
one: they can only name the recorded engine. For a record with no usable `proof`, which may be from
an engine that an older Taskville started, the sentence says so, and to end the process of the
recorded number if it is Taskville's engine, then to run `taskville start`; `watch on` says it at
once, before its preview. A token file that is not there or is empty has a sentence of its own,
which `doctor` shows with its own fix. Every request goes straight to 127.0.0.1, past any proxy of the environment
(`NODE_USE_ENV_PROXY`, `HTTP_PROXY`), and follows no redirect. So do the questions that `start`,
`serve` and the desktop app ask of a recorded engine.

| Command | Behavior | Exit codes |
| --- | --- | --- |
| `taskville start [--port N] [--no-open] [--verbose]` | M7.08. The engine in the foreground for a person at a terminal; same engine as `serve --headless`. Builds the web client once (one "Building..." line) when it is missing and the CLI runs from a source checkout, and otherwise fails with one sentence mentioning the web client. Opens the one-time pairing URL in the default browser when stdout is a terminal (not with `--no-open`; the link is printed if the browser cannot be opened). Console output is a short banner (URL, home, how to pair again, Ctrl-C) and plain-sentence warnings; JSON log lines go to `<home>/logs/engine.log` (file 0600, folder 0700), and `--verbose` also prints them to stderr. If `<home>/engine.json` names a live engine (M13.04: its pid may be signalled, or on Windows exists, on Linux has not ended unreaped, and the engine at the URL proves it holds the record's `proof` ([desktop.md](desktop.md#the-proof)); an engine whose record has none, from before M13.04, is taken by `/health` there refusing a caller with no credential with `401` and `error.code` `unauthorized`; no redirect is followed; `localhost` is read as `127.0.0.1`), prints its URL and "press p" for a new link and exits without starting another. Where the recorded process runs and `/health` gives no answer within 2 s, asked twice, it says that the engine recorded in that file does not answer, to try again, and to end the process of that number if it stays so and is Taskville's engine; no engine starts (exit 1, `serve` too); any other answer that is not the engine's counts as not live. On Linux and macOS a home that is not this account's own folder or is a link, and an `engine.json` that another account could have written (the home writable by others; the file not this account's own plain file, writable by others or a link), are refused with why, as is a home or record that cannot be looked at for another reason than not being there; no engine starts (exit 1, `serve` too). A home of this account that others can write and that holds no `engine.json` is used, and tightened to 0700. A port in use fails with one sentence naming the port and `--port`. A `taskville.db` or `evidence.db` that is damaged or of a newer Taskville fails with a message that names the file and what to do; every table of `taskville.db` is read once before listening. A Taskville folder that cannot be made or used fails with one sentence: the path, why, and what to do; `watch on` and `watch name` say the same, and `watch status` says that it cannot tell (exit 1) where looking for `watch.lock` fails for any reason but its not being there | 0 on clean shutdown or when an engine is already running, 1 on startup failure |
| `taskville serve --headless [--port N] [--verbose]` | Runs the engine in the foreground on `127.0.0.1` (any other host is refused); creates home, DB, token, the built-in Unsorted project on first run; rebuilds stale projections before listening; prints the one-time browser pairing URL `http://127.0.0.1:<port>/#pair=<code>` and that it is valid for 10 minutes. Without a terminal on stdout, JSON log lines go to stderr; on a terminal it is quiet like `start` (log file, `--verbose`). Writes `<home>/engine.json` (one line, `{url, pid, startedAt, keyListener, proof}`, 0600; `proof` is this start's key, 32 random bytes in base64url, never logged or printed) once listening and removes it on clean shutdown, as `start` does. Reports a live engine instead of starting a second one | 0 on clean shutdown (SIGINT/SIGTERM), 1 on startup failure |
| `taskville project add --name <name> [--id <id>] [--root <dir>]...` | Adds a project (FR-011) through `POST /v1/projects`; `--root` repeats; relative roots are resolved to absolute paths | 0 ok, 2 project exists, 3 unreachable, 5 auth failure |
| `taskville project list` | One line per project: id, name, roots, head; Unsorted is always listed | 0 ok, 3 unreachable, 5 auth failure |
| `taskville status --project <id> [--all]` | Indented tree (FR-012, below) | 0 ok, 2 unknown project, 3 unreachable, 5 auth failure |
| `taskville events ingest --file <path.jsonl>` | Posts in batches of 1,000; prints counts `accepted / duplicate / conflict / rejected` and each rejection with line number and code (`unknown_project` included) | 0 if none rejected or conflicting, 4 otherwise, 3 unreachable, 5 auth failure |
| `taskville events follow --project <id> [--after N]` | Streams envelopes; on `resnapshot`, takes a new snapshot and continues; prints the cursor it resumes from | 0 on SIGINT, 2 unknown project, 3 unreachable, 5 auth failure |
| `taskville events follow --all [--json]` | M11.11. Streams every project on one connection (`view=city`), starting at each project's current head; takes neither `--project` nor `--after`. Output below | 0 on SIGINT, 1 engine too old, 3 unreachable or not recorded in the home, 5 auth failure |
| `taskville requests [--project <id>] [--all]` | Read-only list of pending requests (FR-018), below | 0 ok, 2 unknown project, 3 unreachable, 5 auth failure |
| `taskville watch on [--relay <url>] [--keep] [--yes]` | M12.05. Shares the watch-only live view, below. Shows where to and the exact bytes, asks (No is the default), then publishes in the foreground until Ctrl-C (also SIGTERM, SIGHUP) or `watch off`. The relay is `http://127.0.0.1:4790` unless told; `--relay` takes a relay on this computer or one elsewhere over TLS, below. With `--keep` (M12.10, a relay over `https` only) it publishes from a service of the user's instead, which comes back after a restart, below | 0 ended (with `--keep`, on and kept), 1 declined, no terminal without `--yes`, one is running or still ending, the engine does not say that it shows the sharing, it cannot be kept, something of it is there already, or it is kept for another relay, 3 engine unreachable, 5 no usable rig key, a pass with a relay on this computer, or refused by the relay, 130 stopped at a question or before the service shared (nothing is shared or kept) |
| `taskville watch off` | M12.05. Ends the sharing from any terminal, whether or not the relay answers, within a few seconds, and takes away what `--keep` wrote (M12.10). A service file that is not what `--keep` wrote for this home is left and named, below. When nothing is shared it says so | 0, 1 the record or the lock cannot be removed, or not all that `--keep` wrote could be taken away |
| `taskville watch status` | M12.05. On or off, since when, where to, whether the relay takes it, what was sent last and when, and each problem with what to do. Where it is kept (M12.10), whether it comes back by itself, from which file, and why not. Reads files of the home only, so it works while the engine is down | 0 |
| `taskville watch run` | M12.10. What the service of `watch on --keep` starts, not a command for people: the publisher alone, under the yes kept in the home. Below | 0 ended, 1 nothing is kept for this home, it was moved, or another account could replace it or what it would run, 5 the key is missing, for another relay or refused |
| `taskville watch name [(--project <id> \| --sessions) --name <name>]` | M12.05. Lists the names the others see, or sets one for a project or for the main sessions | 0 ok, 1 a name that may not be sent, 2 unknown project, 3 unreachable, 5 auth failure |
| `taskville unpair` | Revokes every paired browser session (`POST /v1/pairing/revoke`) and prints the count | 0 ok, 3 unreachable, 5 auth failure |
| `taskville install claude-code --scope user\|project [--project-dir <dir>] [--yes] [--dry-run]` | M2.08. Adds one async command hook (`"async": true`) per ARCHITECTURE.md 8.1 telemetry event (not PermissionRequest, which is M4.04). Each hook points at a copy of the shim in `<home>/hooks/taskville-claude-code-shim.sh`, with `TASKVILLE_HOME` and `TASKVILLE_URL` always set in the command, so values inherited from the environment never win. User scope writes `$CLAUDE_CONFIG_DIR/settings.json` or `$HOME/.claude/settings.json`, following a symlink. Project scope writes `<dir>/.claude/settings.local.json` and refuses symlinks (decision #190). Prints the redacted diff and asks; `--yes` skips the question, and `--dry-run` writes nothing. A settings file that is not UTF-8 text is refused, here and by `uninstall`, and the backup is written from the bytes that were read. An install into a file that holds nothing of Taskville's takes a new backup, and stops before the question where another `.taskville-backup` is there; one over Taskville's own entries keeps the first one's. With `--otel` it stops, too, at a value of the file's own under a name that `--otel` writes. Idempotent | 0 ok or already installed, 1 refused, declined, or invalid settings |
| `taskville uninstall claude-code --scope user\|project [--project-dir <dir>] [--yes] [--dry-run]` | Removes only the hook entries install wrote, recognized by their exact command. Restores the original byte for byte from `<settings>.taskville-backup` when nothing else changed since install, and otherwise rewrites the file without Taskville's entries. Leaves the shim copy in place | 0 ok or not installed, 1 refused or declined |
| `taskville init [--name <name>] [--yes] [--no-hooks] [--ask-first]` | M7.10. In a Git repository: adds the Git top-level (real path) as a project, named after the folder unless `--name`, with an ID from the name that gets `-2`, `-3` on a clash. Idempotent: a repository already listed prints "already set up". Then offers the project-scope `install claude-code` flow (diff shown, one question; `--yes` skips it, `--no-hooks` skips the offer). Declining, or no terminal without `--yes`, exits 0 with the command to install later. Where there is no `git` to run, it says so. Where the folder it is run in is not in the top-level git names (`core.worktree`), it writes nothing and exits 1. `--ask-first` (M13.05): the new project is part of what is shown and asked for, and a no, or nobody to ask, writes nothing at all and exits 1 (with `--yes` it shows everything first and then writes) | 0 ok, 1 not a Git repository or, with `--ask-first`, declined, 3 unreachable or 5 auth failure (points at `taskville start`) |
| `taskville doctor` | M7.10. One line per check, `<ok\|warn\|fail> <id>: <message>`, with ` fix: <command>` on a failure; ids in order `node`, `web`, `engine`, `hooks`, `shim`, `curl`, `project`. `--json` prints `[{id,status,message,fix?}]`. Hooks pass when user or project settings name this home and engine URL; `localhost` and 127.0.0.1, and a last slash, are the same address. A project's `.claude` or `settings.local.json` that is a link is not read, and the line says so. The `engine` check asks `/health` by the rule above; where nothing was sent, its line says why. With no engine recorded and no address given, it also says where `taskville.db` or `evidence.db` is damaged or of a newer Taskville, with what to do, as `status` then does; the files are only read (SQLite `immutable`: no lock, no journal file, no wait), and of a file with a journal beside it only its header and version are judged. An engine whose `/health` answers `db: "error"` is said to be unable to read its database | 0 no check failed, 1 any failed |
| `taskville demo [start] [--project <id>] [--seed <n>] [--pace <pace>] [--speed <x>] [--duration <sim-time>]` | Runs the seeded producer against the engine; `--speed` multiplies the virtual clock. `--project` defaults to `unsorted`; `--seed` defaults to a random safe integer, printed as `Demo seed <n>` (batches carry sourceId `demo:<seed>`, so the printed seed reproduces the run). `demo` alone or with only options runs `demo start`; an unknown subcommand exits 1 | 0 when duration ends or SIGINT, 2 unknown project, 3 unreachable |
| `taskville demo run --seed <n> --duration <sim-time> --offline [--pace <pace>]` | Runs the scenario through the reducer in-process without an engine and prints the final `stateHash` (determinism check) | 0 |

Exit code 5 covers `401` and `403` responses (missing or invalid token, bad Host). A home with
no token and no recorded engine exits 3.

## Windows

On Windows itself (inside WSL2 the rules for Linux apply) only your account, the system and
administrators may open the Taskville folder and what is in it (decision #710, D2). Windows has no
file modes, so this takes the place of the mode checks that this contract names. Taskville sets the
access list when it creates the folder: the folder, and every missing folder on the way to it, is
made with that list in one call. A folder that was there is only checked, never changed. The check
runs with the Windows PowerShell of the system folder, once per process: at every start of the
engine (`start`, `serve`), in the `watch` commands, and where `install` reads `config.json`, before
it opens one; right before `start` and `serve` write the tokens it looks again. A command that looks
up the engine in `<home>/engine.json` makes it too, before it reads the record and only where there
is one: a home or a record that another account may open or owns, a home that is a link, and a
record that is no plain file are refused with why, as on Linux and macOS, and nothing is sent to an
address from it. So each such command starts PowerShell once while an engine is recorded. With
nothing recorded, or a record longer than 65,536 bytes, which is none, nothing is checked, also
where the folder is another account's, which Linux and macOS refuse. A command reads the CLI token only for an engine that has proven itself.

Before any command reads from the folder, the way to it is looked at, once. Every command turns
away there, `install`, `uninstall` and `doctor` too, with nothing looked up past it: a folder on a
network share or a mapped drive, by its name or through a link on the way; a folder that is itself
a link; a link on the way that leads nowhere; and a way whose drives cannot be told. The `watch`
commands then exit 5, the others 1.

`start` and `serve` write nothing into a folder that fails, and exit 1 with "Taskville does not
start: ..." when:

- another account may open the folder or something in it, or owns it (the message names the
  account's SID);
- an access entry is neither a plain allow nor a plain deny (an object or conditional entry):
  Windows follows it, and Taskville does not read it;
- a folder above the Taskville folder, up to the drive, belongs to an account other than this one,
  the system, administrators or TrustedInstaller, or lets one rename or replace what is on the way
  (delete what is below, delete, change the list, take ownership), or is still a link or a mounted
  drive;
- a folder or link on the path as it was given (`--home`, `TASKVILLE_HOME` or the profile) fails
  the same test, or is a link that such an account may point elsewhere (write to it). A link there
  that only this account, the system and administrators may replace is used;
- the folder that holds the Taskville folder lets another account add folders: once the Taskville
  folder was moved away, that account could make it anew, and installed hooks run what lies there.
  Further up, adding is fine. A folder directly below the drive is refused where the drive lets
  everybody add, as `C:\` does. Each of these three messages names the folder or link and says to
  use a folder in your own user profile (a profile that was moved to another drive may itself be
  refused);
- the folder is a file;
- the folder or something in it is a link, or a link above it leads nowhere. A link above the
  folder is followed first: the real folder is checked and used;
- the folder, or what a link above it leads to, is on a network share or a mapped drive, or on a
  drive that keeps no access lists (FAT, exFAT);
- PowerShell is missing, blocked, slower than 30 s or answers in part.

Where the list is what fails, the message says to uninstall the hooks and then move the folder
away, and Taskville makes a new one. It names no command: one that resets a list gives the
folder's parent's rights to the tokens.
A file copied back into the new folder takes the new folder's list, while a moved one keeps its old
one and is refused. Do not copy the old tokens back: somebody may have read them.

The `watch` commands, `watch run` among them, fail with the same sentence and exit 5 (the task's
`watch run --detach` checks only the way; the publisher it starts checks all of it). `watch off`
ends the sharing first: it sets the record aside ("Keeping it across a restart") and removes the
lock, then checks. Where only what is in the
folder fails, it prints "Sharing is off." and the sentence, and exits 0; where sharing was kept it
names the task and the command that removes it, and leaves it. Four cases exit 5 and never say
"off":

- the way to the folder cannot be trusted or checked (the rules above for folders and links on the
  way, the drive, and PowerShell): the lock that was removed may not be the publisher's, and the
  message says that Taskville cannot confirm that sharing stopped;
- the way ends in a link to nothing: the same message, and nothing is touched, because what was
  behind it may be in use elsewhere;
- the folder is on a network share or a mapped drive, by its name or through a link on the way,
  or is itself a link, or its drives cannot be told: nothing there is looked at, read or removed,
  and the message says it cannot confirm that sharing stopped;
- the lock cannot be removed (a process is named only where the folder passes the check).

A running `watch on` holds the folder it started in, and ends within about a second when the path as
it was given no longer leads there, or now leads to a share or a network drive, or is itself a link,
also one back to the same folder, or where that cannot be told. Where the way to that folder itself
has, or the folder's place is taken by a link, it ends without reading or removing anything in it.
Where the folder moved while the question was open, nothing is shared and nothing is written. The
service of `--keep` holds its folder in the same way, by the path its file names, and a `--keep`
whose path leads elsewhere before the service shares takes back what it wrote in the folder it held.
Each drive's kind is asked once in a run.

Not checked: what another program adds while Taskville runs (the next start or `watch` command sees
it). Backup Operators can read past any access list.

`install` and `uninstall` (M13.03): the hooks run `<home>/hooks/taskville-hook.mjs` with the Node
that ran `install`, for Claude Code as `command` with `args` (no shell, version 2.1.139 or later),
for Codex as a PowerShell command. The user's folder is `USERPROFILE`, never `HOME`. `install`
refuses, writing nothing, where another account may change that Node or add folders beside the one
it is in, where the Taskville folder could not be made private, and with `--otel`. A settings file
with CRLF line ends keeps them, and `uninstall` gives it back byte for byte. Both refuse to rewrite
a settings file whose access list a new file in its folder would not have, entry for entry and in
the same order (and then make no backup copy either; the message names `icacls <file> /reset`), or
that cannot be written.
Until the yes they only read, so `--dry-run` and a no write nothing; after it they make the missing
folder and try it with a file that is removed again. Only a hook that is wholly as `install` writes it counts
as Taskville's: a wrapper of the user's own stays. `init` tries the hooks before it adds the
project, and adds it only once the folder for the settings is there: where the hooks cannot work, or
the settings file cannot be replaced, it adds nothing, says why and names `--no-hooks`. Where the settings file cannot be replaced only at the last step, the
project is there already, and `init` says so and names the `install` command to run. `doctor` looks for these hooks in the user's and the project's settings,
for every program they run, for the hook program, for the context filter and for a home that passes; `curl` is not needed.
A program on a share, a device path or a network drive fails without being looked up, and the
program and the hook script must both be files. The hook
program never makes the Taskville folder.

`start` opens the pairing link by starting the program chosen for `http` (read from the registry)
on the redirect page in the folder, so its arguments hold the page's path and never the code, and
whatever opens `.html` files plays no part. Where there is no such program to start, it says so and
prints the link.

Folders follow the rules of Windows wherever two are compared (which project a session belongs
to, `init`, `doctor`, `import`):

- The case of the letters and the kind of slash do not matter, and only whole folder names count.
  `\\?\C:\...` is the same folder as `C:\...`. A path that starts with one `/` keeps the rules of
  Linux.
- A folder that is not certain matches nothing: drive-relative (`C:foo`), no drive, a device or
  volume path, a name that ends in a dot or a space, a colon after the drive, a character Windows
  allows in no name (`< > " | ? *`), and `.`, `..` or `/` behind `\\?\`.
- A network folder that a hook, a transcript or a request names is looked up on disk only when its
  text places it under a configured root: looking it up signs in to the server it names. A short
  name such as `LONGNA~1` is looked up before the text decides.
- `project add --root` resolves what was typed from the folder the command was typed in; a path
  typed whole is also judged as typed. A root that could never match exits 1 with "--root number
  `<n>` cannot be matched against the folder of a session; name a folder on a drive or a network
  share, without a name ending in a dot or a space". The argument is not repeated.
- A root that starts with a drive is kept and judged with `\`, however it was typed. Where the
  secret filter would mask part of it, the project is refused with "The project root looks like it
  contains a secret: a folder name in it" and then "looks like a key or a password. Rename that
  folder." or "is long (20 characters or more) and looks random, as a key does. Rename that
  folder." The name is not repeated.

The self-hosted relay (`relay add | cancel | list | serve`) is not offered on Windows yet: there it
says so in one sentence and exits 1. `taskville watch` publishes from Windows like anywhere, and
keeps sharing there with a task of the Windows scheduler ("Keeping it across a restart").

## `watch`

What may be sent is the safe list of `packages/protocol/src/watch.ts`; nothing else leaves the
engine. `watch` reads the engine found in `<home>/engine.json`, as an observer and under the CLI
token, by the rule above; `--url` is not used. The publisher never counts as somebody who could answer a permission
prompt.

### Where it may send

The relay is `http://127.0.0.1:<port>` or `http://[::1]:<port>` on this computer, or
`https://<name>` with an optional port elsewhere. The text is matched as written. Every other form
is refused in one sentence that does not repeat it: any other `http` or scheme; user info, a path
(a single trailing slash too), a query or a fragment; over `https` an IP address in any spelling,
`localhost` or a name under it, a name of one label or ending in a dot, anything that is not
printable ASCII and a punycode (`xn--`) label. Upper case in an `https` address is taken and
lowered, and the port 443 is left out: only that form is shown, kept, compared and sent to. The
engine's own address is refused.

Over `https` the relay's certificate and name are checked against Node's authorities, with TLS 1.2
or newer, before the first byte of each request; no session is taken up again. Neither
`NODE_TLS_REJECT_UNAUTHORIZED` nor a flag for older versions changes that, and no option of
Taskville does. `NODE_EXTRA_CA_CERTS` and Node's other ways of naming authorities are Node's own
and count as they do for any program: an authority added that way is trusted. No redirect is
followed, and no proxy is used, also with the proxy variables or `NODE_USE_ENV_PROXY` set. Of an
answer only the status and `Retry-After` are read.

Where nothing left the computer (no connection, or over `https` a certificate that is not
accepted), `status` says that nothing is sent (`relay_unreachable`). Where a request had left and
no answer came, the relay may have taken it: it says that this could not be confirmed
(`relay_unconfirmed`). Both are tried again. What `status` shows as last sent is the last bytes
the relay confirmed.

To a relay elsewhere a change goes out at most every 4 seconds, on marks 4 seconds apart, and the
newest state wins; on this computer it is at most every quarter second. Unchanged bytes go again
15 seconds after the last send, either way. `watch on`, before it asks, and `watch status` say
"This leaves your computer" with the address of a relay elsewhere.

### What is shown and asked

`watch on` prints, before anything is sent: the relay's address, for each project the name the
others will see beside the engine's own name and ID and whether that name was chosen, the name of
the main sessions, and on one line the exact bytes of the state as it is now, made by the code that
sends it. Then it asks; only `y` or `yes` typed after the question counts, and what was typed
before it is thrown away. Unless `--yes` is given (as for `install`), it sends nothing where
standard input is no terminal, or standard output is none. Ctrl-C, SIGTERM or SIGHUP at a
question, or before it, prints "Nothing is shared." and exits 130.

The rig's key, made at the relay by `relay add`, is never an argument or an environment variable.
Where `<home>/watch-key` is missing, `watch on` asks for it without showing it, or reads one line
of standard input where that is no terminal (with `--yes`), and stores it with mode 0600. The
question names the relay it will be kept for. To use another key with the same relay, remove the
file. While `NODE_DEBUG` is set, a key is not asked for: Node's debug output would write out what
is typed or piped. `watch on` says so and exits 5 before it reads anything; with a key already
stored for the relay it goes on.

The key and the pass belong to that relay. Its address is the second line of `<home>/watch-key`,
in its one spelling (above). Every start of the publisher reads it, also with `--yes`, and refuses
another address before anything connects, naming both. `watch on` then says so in one sentence and
asks for the line of the new relay, which takes the old one's place; where none comes, the file
stays as it was and nothing is sent. A file without a second line, as older versions wrote it,
counts for a relay on this computer only. A file whose second line cannot be read is refused.
`watch off` leaves the file.

The line is the key alone (`tvw_` and 43 characters), or the key and a pass for machines (a
Cloudflare Access service token) in one: `tvw_<43>,<client id>,<client secret>`, where the ID is
32 hex digits and `.access` and the secret 64 hex digits, lower case. Anything else is refused
and not repeated. With a pass, each request also carries `CF-Access-Client-Id` and
`CF-Access-Client-Secret`. A line with a pass is for a relay over `https` only: with a relay on
this computer `watch on` refuses it, stores nothing that was just typed and sends nothing. Key and
pass appear in no output, log, error or state file, also not with `NODE_DEBUG` set.

The edge in front of a hosted relay turns a rig without a good pass away with 403 or a redirect to
its sign-in page, and the relay answers 403 where it is set up for another address. From a relay elsewhere either is reported as the relay's front having refused
this computer (`front_refused`), apart from a refused rig key (401). Sharing stays on and tries
again with the usual growing pause, 15 seconds at most. After 10 such refusals in a row it tries
once every 5 minutes, until something else is answered; one other answer brings the usual pace
back, and a try that gets no answer changes nothing. `status` says since when the front has
refused. So to cancel a rig, cancel its key first, and its pass once the rig has stopped: a refused
key stops it at once, a refused pass only slows it. A front that answers 401 for a bad pass makes
the rig stop with the words for a refused key, so the front must answer 403 or a redirect for a
bad pass.

One publisher runs per home. It holds `<home>/watch.lock` and keeps `<home>/watch-state.json`
(mode 0600): process number, since when, where to, the engine, the relay's last answer, the last
bytes the relay took and when, and the problems; never the key. Something is shared while the lock
and the state are one live process's and the state was renewed in the last 10 s (a state dated
10 s or more ahead of the clock counts as not renewed). The lock, the state and the names count only as plain
files of this user that nobody else can read or write. The engine reads the lock and the state for
`GET /health` (`"sharing": { "since": "<time>", "run": "<id>" }`, absent otherwise), and the local
page shows "Shared" from that. `watch off` removes the lock, so nothing more is sent from then on.
Nothing about sharing goes into the event log or to the relay, and no credential gains a right.
Without `--keep`, sharing does not start again by itself after a restart of the computer.

A state is sent only while the engine's `/health` names this very run (`run`): the publisher asks
once a second and after each new stream to the engine, and waits 5 s at most for an answer. A yes
holds for 2.5 s. No answer, no `sharing` or another run's holds every send, and `status` says so. Where the engine
does not name the run at the start (an older build, or one that serves another home), `watch on`
sends nothing, no goodbye either, and says to restart the engine. When it is on, it says to reload
a Taskville page that is already open, or that the engine has no web client. A `watch on` that
follows `watch off` waits for the one that was turned off to end, 6 s at most.

`watch name` keeps the names in `<home>/watch-names.json` (mode 0600). A name has 1 to 24
characters that can all be seen; it is checked when it is set. A running publisher takes a new
name by itself, without going offline. A project without a chosen name is shown as "Project" and a
number, the main sessions as "Session". The engine's names of projects appear in the terminal of
`watch on` and `watch name` only, and are never sent. Nothing else that the program at the
engine's address answers is repeated: an error or an unreadable answer gives a fixed sentence.

`status --json` prints `{ "sharing", "since"?, "relay"?, "answer"?, "refusedSince"?,
"sent"?: { "at", "body" }, "kept"?: { "file", "comesBack"?, "problems": ["<sentence>"] },
"problems": [{ "code", "message" }] }`. After a publisher that was not ended by `off` or a signal
(a crash, `kill -9`, a refused key), `status` says off and what it last sent. `kept` is there only
where `--keep` was agreed to.

The age of a state goes by this computer's clock, which can be set back or forward. So where a live
process holds the lock and the state, and the state looks old or is dated ahead of the clock,
`status` waits up to 3 s for the next beat: a state that changed, its time included, not one that
the clock catches up with meanwhile. Where one comes, sharing is on. Where none comes,
`status` says neither on nor off: that sharing may be on, which process holds it and that
`taskville watch off` ends it (`--json`: `"sharing": null` and a problem `not_renewed`). Where the
state is dated ahead, one sentence says so. Of a publisher that has ended, no time later than now,
by however little, is given as its end, and the sentence says why. `watch off` does not say "already off" where a live process held the state.

### Keeping it across a restart

What runs unattended is held to more than what a person starts. `watch on --keep` takes a relay over
`https` only: a relay on this computer is plain `http`, and after a restart whoever takes its port
first would get the key. It also asks that no other account can replace what the service starts or
what starts it: Node, the Taskville entry file, the folder of the service's file and, for systemd,
the folder that enables it, each with every folder above it, through links, belong to this user or
root and are not writable by others (a sticky folder such as `/tmp` does not count as closed).
Writable by the group is allowed only where that group is this user's own and nobody else is in it:
`/etc/group` lists no other member for it, `/etc/passwd` lists this account and no other with it as
its group. Where either file does not say so, the group counts as shared, as it does where
`/etc/nsswitch.conf` takes `passwd`, `group` or `initgroups` from another source than `files` and
`systemd` (sssd, LDAP, winbind). On Linux the group's bits of a file with an access list are the
list's mask, so a path allowed this way is also asked for a list (`/bin/ls -ld --time-style=+`, a
`+` after the mode). One that has a list, or where `ls` gives no such answer, counts as open, and
the sentence names `setfacl -b` and `chmod g-w`. On a Mac only owner and mode are judged so far. So
a checkout made under a umask of 002 in an account with its own group is taken as it is. The hook
installer of `install` is stricter and takes no group. The refusal is one sentence with the path and
what helps. It judges Node, the program file and the folders above them: whoever may write other
files of the checkout already runs code as you each time you run `taskville`.

On Windows modes say nothing, so there the access lists are judged instead (the Windows rules
above). Node and the Taskville entry file pass the check that the hooks' programs pass: the file
and every folder above it belong to this account, the system, administrators or Windows' installer,
no other account may change the file or add to its folder, or rename or replace what is on the way,
and nothing on the way is a link (both are taken by their real paths, so a version manager's link
is followed once and the version behind it is kept). The home passes the rule of the home. The
refusal names the path, the folder and the account; it gives no command.

`watch on --keep` shows what `watch on` shows, then each file it will write, whole, with its mode,
and each command it will then run, and asks. Without a yes it writes neither of those files and runs
nothing that changes anything (it asks the service manager whether it answers, and `loginctl` about
lingering); `--yes` shows all of it and goes on. One other file is made before the question, as for
`watch on`: `<home>/watch-id-secret` (32 random bytes, mode 0600, never sent), in a home that has
none, as the bytes shown need it. It stays after a no.

The files are `<home>/watch-keep.json` (mode 0600: the home,
the relay, the system's file, and the Node and the Taskville that run now) and one of these, always
for the user's own account and with no raised rights:

| System | File | Commands after writing |
| --- | --- | --- |
| Linux | `~/.config/systemd/user/taskville-watch-<id>.service` (or under `$XDG_CONFIG_HOME`), mode 0600 | `systemctl --user daemon-reload`, `enable`, `restart` |
| macOS | `~/Library/LaunchAgents/taskville-watch-<id>.plist`, mode 0644 | `launchctl bootstrap gui/<uid>` |
| Windows | `<home>\watch-task.xml` (UTF-16) and, made from it, the task `taskville-watch-<id>` | `%SystemRoot%\System32\schtasks.exe /Create /TN <name> /XML <file>` (no `/F`), `/Run /TN <name>` |

`<id>` is made from the home's path, so two homes have two services. Inside WSL2 the Linux row
counts.

The file starts `<node> <taskville> watch run --home <home>` and nothing else: no environment, no
key, no address. It is not started again when it ends (`Restart=no`, no `KeepAlive`, no restart of
the task).

The Windows task starts at this account's own logon (the account by its SID), in the logon session
(`InteractiveToken`, no stored password), with `LeastPrivilege`, with no time limit, one instance
at a time, also on battery. It runs `watch run --detach --home <home>`: that process starts `watch
run` without a console and ends at once, so that no console window stays open. The scheduler
therefore shows the task as ready while the publisher runs, ending the task there does not stop it,
and the publisher's lock is what keeps it to one. `schtasks.exe` is named by the system folder's
full path, never looked up in `PATH` or the current folder. What the scheduler holds is read
through its own object with the Windows PowerShell of the system folder, as
`schtasks /Query /XML` loses letters outside the console's code page. A task is the one written
where it is this account's, in its logon session, with no raised rights, and runs that one command
and nothing else. `--keep` reads it back after `/Create` and fails where it is not. Paths are escaped for the file's format. A path with a line break or another character
that cannot be seen is refused, as is a Node whose own path holds a quote, backslash, `$`, `*`,
`?` or `[` (systemd), and a path with `%`, `$(` or a quote on Windows. A home that another account
may write to is refused. Where the service manager does not answer, nothing is written. On Windows
that holds at every look before the first write: where the scheduler cannot tell whether a task is
there, no key is stored and nothing is written.

`--keep` is for a home where nothing is kept. It refuses where `<home>/watch-keep.json` is there,
whether or not it can be read (`watch off` comes first, also for the same relay), and where this
home's unit, agent or task file, the link that enables it (also one that leads nowhere) or a job of
its name that the service manager holds is there without one: it prints the commands that remove
what is there. It replaces no file and no link; a key stored for another relay gives way only to the
line you give when it asks, as with `watch on`. That is looked at before the question and again
after the yes, before the first write; and each of the two files is created only where there is
none. The home, what the service runs and the folders it is started from are looked at again after
the yes, and once more after a key was asked for, before it is stored; so is whether the service
manager holds a job of this home's name. Where a command then fails or
the service does not share within 15 s, all that the attempt made is taken away again. Only a
publisher that says in its state file that a service started it counts as that service's (`kept`, a
field that stays on this computer): a `watch on` that comes in between does not. Once it shares, an
engine that cannot be asked about its page changes nothing: the command says that it is kept and
that the engine does not answer just now.

One `--keep` at a time writes: `<home>/watch-keep.lock` is held from the yes until the service
shares, and by `watch off` while it takes away. A second `--keep` changes nothing and says so.
While sharing is kept, `watch on` without `--keep` for another relay is refused before the key file
is touched, looked at again under the publisher's lock: `watch off` comes first.

`watch run` publishes as `watch on` does, under the same lock and state, so the page and `status`
show it the same way. It shares only while `<home>/watch-keep.json` names this home and its own
relay, which it reads again before each send: a record that is gone, cannot be read or names another
ends it. It does not start where the home was moved, the home or what it runs could be replaced by
another account, or the key is missing or for another relay: `status` gives the same reasons. It
asks nothing, starts no engine, and without one waits without a word. It reads the key file, under
the same checks and only for the recorded relay. At a refused key (401) it marks the record and ends
(it marks nothing while a `--keep` or a `watch off` holds the keep lock, so that a record taken away
stays away; the `--keep` that started it reads the refusal from its state); it tries that key no
more, also after a restart, until `watch off` and then `watch on --keep` write it anew. Where
sharing is kept, the sentences for a refused key or a refused computer name `watch off` first and
then `watch on --keep`.

A Windows task starts when the user logs on. Inside WSL2 nothing of this paragraph or the table's
Windows row applies: there it is Linux.

A systemd user service starts when the user logs in, or at boot where lingering is on. `watch on
--keep` says which holds here and what `loginctl enable-linger` would do; it never runs it. Under
WSL2 it says that the service starts when WSL does.

`watch off` removes the record and the lock, each on its own: one that cannot be removed is named
and does not keep the other. Where a `--keep` is still at work, `off` waits for it and removes both
again, so that a service it started meanwhile sends nothing more. It then has the service manager
stop and forget the service and removes the file, also where the manager, the engine or the relay
does not answer. The link that `enable` made is removed only where it leads to that file or to
nothing; anything else there is left and named, and the service is then stopped without `disable`,
which takes the link wherever it points. No command is printed for a link that leads elsewhere,
here or by `--keep`: one line names it, to be looked at by hand. What it could not take away is
printed as the commands that do it. Where another `--keep` or `off` is still at work after 25 s, `off` exits 1 and says that
sharing has stopped and does not come back, that what keeps it may still be installed, and to run it
again.

On Windows `off` does not remove the record at once: it renames it to
`<home>/watch-keep.<process number>.<UUID>.off`, which nothing starts from, reads it only after the
check of the home has seen it with its own access list, and removes it, whatever the check said. A
record that was written while `off` waited for another command is treated the same way, and only it
then says what is kept. A record that another account may write to therefore fails
the check and counts for nothing. Where it cannot be renamed, it is named as one that cannot be
removed. What an `off` that was stopped left under such a name is removed by the next `off` or `--keep`
and never read; that of a process that still runs is left to it.

On Windows the task is what brings the sharing back, so `off` asks the scheduler for it and runs
`schtasks /Delete /TN <name> /F` only for the one the record says was written (the record holds the
account's SID); then it removes `watch-task.xml` where that is byte for byte what was written.
There is nothing to end first: the publisher ends once its record and lock are gone. A task of this
name that was changed, one of a home that was moved or copied, and one that cannot be read are left
and named with the commands that remove them: `schtasks /Delete`, and `del` (`Remove-Item
-LiteralPath` where the path holds a bracket or a backtick); a task that was only disabled is this
home's and is removed. Without a record, and without the file, the scheduler is not asked. The only
file `off` deletes or prints a deletion for is this home's own `watch-task.xml`, whatever a record
names. A recorded home is resolved only where the way to it stays on this computer's drives.

Where the home, or a file in it, fails the check, `off` takes nothing from the record but that there is one: it says
that sharing is off, prints the commands for the task under this home's own name and for this
home's own file, resolves and prints no path the record names, and leaves both for the person to
look at. A home that was moved has its task under its earlier name.

The service file is this home's only where the record names this home, by the path it was given or
another that leads to the same folder, and the file is byte for byte what the record says was
written, or is gone. That is looked at when `off` has finished waiting,
right before the service is stopped, and again before the file is removed. Anything else is left as
it is: `off` gives its path and the commands that remove it by hand, and exits 0 where it left the
service alone (1 where the file changed while the service was being stopped). This holds for a file
that was changed, for a file of this home's name without a record, and for a home that was moved,
copied or deleted: **`off` does not remove the service of a moved or deleted home**. It names it
where there is a record or a file of this home's name; that service shares nothing, as its record is
not where it looks. A link that points at nothing is removed.

On Windows `status` also asks the scheduler, where a record is kept: it names the task, and says
where it is gone, was changed, is disabled or has no logon trigger for this account or for any that
is on, has begun and has no end. `--keep` asks the same of the task it has just made, and takes all
back where it would not start again. Where the scheduler
does not answer and nothing else is wrong, it says that it cannot tell whether the sharing comes
back (`comesBack` is then absent).

Elsewhere `status` reads files only: it says from which file the sharing comes back, or every reason why it
will not: the reasons of `watch run` above, the file gone or changed, the link that enables it not
leading to that file, a folder of these open to other accounts, or Node or Taskville gone from where
the record says. Where the record names another Node or Taskville than the command runs on, both
still there, it says which would start. Where the record names a file that is not the one
`--keep` writes for the home the record names, no other is taken in its place: `status` names it, says so and that it cannot tell whether
the sharing comes back (`comesBack` is then absent); `off` takes the yes back, removes no file of
the system's, names that one and the commands for any under this home's own name, and exits 1.

## `events follow --all` output

Events of one project come in order; there is no order between projects. With `--json`, stdout has
one `StoredEnvelope` per line and nothing else. Without it, each line is
`<projectId> <sequence> <occurredAt> <type> [<agentId>]`. Messages go to stderr in both.

No command prints a session's `title` or `promptLine`, in either mode of `events follow` or
anywhere else: the CLI token is not a paired browser session (http-api.md, "Local context").

A project created while following is printed from its first event. After a dropped stream, a
`resnapshot`, or a new registry, the command reads what each project gained from
`GET /v1/timelines/live:<projectId>/events`, a page at a time, and never prints an event twice. A
project whose log now ends below what was printed (another database) is followed from its new end.
A stream that ends is opened again after a short pause; if the engine is then unreachable, the
command exits 3. Every request follows the rule above, as every command's does, so nothing that
takes the port of an engine that ended gets the token.
While stdout is full it reads nothing more, and an engine that cuts it off for that is followed
again as above. When the reader of stdout has gone it ends with exit 0. Without `--json`, control
characters are printed as U+FFFD. An engine that answers the city view with an attention `snapshot` predates it:
the command says to update the engine and exits 1.

## `status` output

Header: `<project name> · N active · M needs you · T trouble · W waiting`, where
active counts agents observed at work: a working activity (an inferred one too) or a running
tool, with no open request, and no turn result, idle or waiting report that still stands. A
tool that starts later clears those, and a later working activity clears a failed turn.
A closed agent (finished, or every session it owns has ended) is not counted, and a fresh
session's activity is `unknown` until it reports one. The other counts come from the
`attention` selector in the snapshot.

Body: an indented tree, two spaces per level (FR-012 clarification):

- Top-level agents (kind `session` or `lead`) at depth 0, ordered by display name,
  together with any agent whose parent or team lead is not in the snapshot.
- A lead's teammates beneath it; every agent's subagents beneath it, recursively.
- Finished subagents (`finishedAt` set) are hidden unless `--all`.
- Each line: display name, kind (when not `session`), connection, activity
  (with `(heuristic)` when flagged), task, and the highest attention record:
  `needs you: <kind> <tool> - <reason>`, `trouble: <kind> - <reason>`, or
  `waiting`. Heuristic attention is labeled, for example `trouble (heuristic):
  quiet for 12 min` or `needs you (heuristic): ...`. A request kept over a
  restart of the engine (`restartedAt`) is `possibly needs you: ...`, and a
  certain need of the same agent is shown before it. A guessed name and kind from a
  heuristic registration (decision #120) is shown after the activity as
  `maybe <name> (<kind>, heuristic)`, never in place of the recorded name. Masked or truncated reasons show a `[masked]` or `[truncated]`
  marker.

With `--all`, one line follows the tree for each of finished agents and terminal tasks
that projection retention dropped (`retired`, data-model.md "Retention", decision #202
D2), only when its count is above zero, for example `12 older finished agents are in the
event log` or `1 older finished task is in the event log`. Without `--all`, or when the
counts are zero, there is no such line.

`--json` prints `{ "projectId", "cursor", "stateHash", "agents": [...],
"attention": [...] }`: the snapshot's agents sorted by ID (with `kind`,
`parentAgentId`, `teamId`, `finishedAt`), filtered by `--all` the same way,
stable enough to diff in tests. With `--all` it also carries `"retired": { "agents",
"tasks", "requests" }`, the snapshot's counts.

## `requests` output

Without `--project`, lists every project's requests. One line per request: project,
agent, kind, tool, waiting since, `answerable: yes|no` (yes only while the bridge
holds the request, M4), state, and reason. A request kept over a restart of the engine
reads `open (possibly needs you)`, and once its agent has gone on, with no recorded
outcome, `closed (answer unknown)`. Only `open` requests unless `--all`. The command reads
the `requests` map from each project's snapshot; there is no separate route.

With `--all`, a line `N older closed requests are in the event log` (singular `1 older
closed request is in the event log`) follows the rows, before the hint, when the
`retired.requests` count, summed over the listed projects, is above zero. `--json` prints
`{ "requests": [...] }`, and with `--all` also `"retired": { "agents", "tasks", "requests" }`
summed over the listed projects.

The CLI never answers a request. It has no flag or subcommand for allow, deny, or
reply, and the engine refuses its token on the command route (ARCHITECTURE.md
section 9.2, constitution principle I exception). The output ends with a hint:
"Answer from the paired browser or in the agent's terminal."

## `--pace` (FR-013)

| Value | Meaning |
| --- | --- |
| `calm` (default) | A visible change every 5 to 15 s and a needs-you moment about every 3 min at 1x |
| `lively` | A visible change every 1 to 3 s at 1x; needs-you moments at least as often as `calm` |
| `change=<min>-<max>,needs-you=<interval>` | Custom, for example `change=2s-6s,needs-you=90s`; durations take `s`, `m`, or `h` |

The same seed and pace always give the same event sequence and `stateHash`.
`--speed` changes only how fast the virtual clock runs, not the sequence.
