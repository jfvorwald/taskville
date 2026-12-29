# Contract: desktop app (M13.04)

A window around the page the engine serves. It is not a second interface: it adds no route, reads
no token and hands out no pairing code.

## Commands

| Command | Behavior |
| --- | --- |
| `pnpm desktop [--home <dir>] [--port N]` | Starts the app from a checkout. Only these two options are passed on; anything else is left out, and the command says so. `--home` defaults to `$TASKVILLE_HOME` or `~/.taskville`; the option and the variable are read as the engine reads them (`~` is your home folder), a relative path from the folder `pnpm` was run in. `--port` is the port of an engine the app starts and the port it looks at for a running one (default: the home's configuration, then 4807). The first run fetches Electron |
| `pnpm test:desktop [vitest options]` | Fetches Electron if needed, builds the web client, typechecks `apps/desktop` and runs the real app against real engines with homes of their own under `$TMPDIR`. On Linux no window is put on a screen (`TASKVILLE_DESKTOP_SHOW=1` shows them); elsewhere they are shown. On Windows they have been run on GitHub's Windows machine. What has another shape there is tested in that shape (who may open a file is asked of the access list, not of the mode), and a test that cannot run there says why beside it |

A second start with the same profile brings the first window forward, says on the terminal that its
own `--home` and `--port` are not used, and exits 0. Closing the window ends the app (M13.06 adds
the tray); a page cannot hold it open. Ctrl-C in the terminal ends it too, and the engine it started
removes its `engine.json`. Windows would end the app at once at a Ctrl-C: there the command starts
it in a group of its own, where it hears none, and asks it to close as a click on its X does. A
second Ctrl-C, or one before the app has a window, ends it at once.

## Electron

Pinned exactly in `apps/desktop/electron/package.json`, which is not a workspace member: `pnpm
install` and `pnpm check` neither download nor need it. The binary is fetched by the first
`pnpm desktop` or `pnpm test:desktop` and checked against the checksums in the npm package; the
variables that would use remote checksums are removed. Typecheck of the files that import
`electron` is part of `pnpm test:desktop`, not of `pnpm typecheck`.

Linux needs the libraries Chromium needs, among them `libnss3` and `libasound2t64`.

## Which engine

First, the home itself. On Linux and macOS the app loads nothing, takes no link, starts nothing
and says why, where the home is not a folder of this account or is a link, and where it has an
`engine.json` that another account could have written (the home writable by others; the file not a
plain file of this account, writable by others or a link). The same where the home or the record
cannot be looked at (a folder on the way may not be searched): only what is not there is no
record; a record that is read and is not one (see cli.md) is as none. `taskville start` says the
same and exits 1. A home of this account that others can write and that holds no `engine.json` is used: the
engine's start tightens it to 0700. A record that others can merely read is believed.

On Windows the access lists are asked instead (M13.02). A home or a record that another account
may open, also only to read, is refused, and so is a home that is a link, on a network drive or on
a drive that keeps no access lists. A folder that was there is not tightened.

Then, in this order:

1. The engine recorded in the home (`engine.json`), if it is live: the rule of `taskville start`,
   the same code. Its process runs (on Linux, has not ended and been left unreaped) and the engine
   at its address [proves](#the-proof) it is the one. If it is from before proofs (its record has
   no `proof`) and answers as Taskville, the app loads nothing and says to restart it. If its
   process runs and `/health` gives no answer within 2 s, asked twice, the app says that the engine
   recorded in that file does not answer, to try again, and to end the process of that number if
   it stays so and is Taskville's engine; it loads nothing, takes no link and starts nothing, offers to try again, and
   `taskville start` and `serve` say the same and exit 1. An answer that is not the engine's
   (somebody else on the port, or a number used again) makes it not live, and a start goes on.
2. The engine of the link saved for this home (see [the two stores](#two-stores)), if it answers
   as Taskville.
3. If something answers as Taskville on the port and neither of the above vouches for it, the app
   loads nothing from it and asks for its link.
4. Otherwise, or where the port or the home's configuration is not valid, the app starts `taskville start --no-open` under Electron's Node as a utility process.

"Answers as Taskville" is `/health` refusing a caller with no credential with `401` and
`error.code` `unauthorized`, with no redirect followed and no more than 4 KB read. `localhost` is
read as `127.0.0.1` everywhere: in the record, in a link and in the settings.

A record counts only if it is as the engine writes it: a loopback `url`, a `pid` and a
`startedAt` that is a string. Anything else is no record, for the app and for `taskville start`.

For 4 the app reads the one-time link from the process's output; the output is not stored or passed
on, and the link is in no argument, log, title or file of the app, nor in a warning it prints. If
the start fails, the app's page says why in one sentence, with a button to try again and the field
for a link.

An engine the app started ends with the app. The app asks it to stop with a message on the port
between a utility process and the process that started it (`process.parentPort`), which nobody
else holds: there is no route, file or network port for it, and it is the same on every system,
since Windows has no signal to send. An engine that has not ended 5 s later is killed. If it dies
by itself, the page says so and offers to start it again. An engine that was running already is
never stopped by the app.

## The proof

An address and a process number do not say who listens: once an engine stops, anyone can take its
port, and its number is given out again. So each start of the engine makes a key, 32 random bytes,
and writes it in `engine.json` as `proof` (base64url). Asked with a new challenge, the engine
shows that it holds it (`Taskville-Proof` on `/health`,
[http-api.md](http-api.md#get-health)); the answer is bound to the engine's address, so it cannot
be passed on from another port. The key grants nothing, is used for nothing else and is never
logged or printed. It is as private as the file: 0600, in a home the engine keeps 0700.

## Two stores

The page reconnects by itself and sends its session with every request: once its engine stops,
whoever takes the port would get it. So what a page keeps, its session among it, is in a store of
its own (an Electron partition of the profile), and how the app knows an engine decides which
store its page gets.

| Store | For | A request goes out |
| --- | --- | --- |
| The home's, one for each Taskville home, named by a hash of the home's real path | the engine the home's record names, and the one the app starts | only while a live record of that home names the address, and that very start has proved itself |
| The link store | engines known only by a pasted link | to an address this home does not record, in a home that is believed |

**The home's store** has no exception and remembers no address. Every request, the first load, a
reload, a reconnect, is cancelled while the record is gone, its process is dead, it names another
address or the engine there has not proved itself. The proof is for one start (address, number,
time and key) and is forgotten at the first look at the record that finds it gone, changed or its
process not running. So the page carries on, with the same pairing, after a restart of the engine
or of the app, once the new start has proved itself.

**The link store** holds what pasted links brought, and nothing from a record. A pasted link to an
address that this home's record names goes to the home's store, and only to an engine that proves
itself; one to any other address goes to the link store, whatever held that address before. After
every load from the link store, of a saved link as of a pasted one and whatever the page says, the
home is looked at again: where it records the address by then, or is refused, the link is dropped
and the app chooses an engine again. An address that a request of the link store was turned away
from stays turned away, also if the record goes again, until the link and what the store keeps of
it are removed. A page holds its session in memory too, so every page of the link store at an
address is gone, with a page of the app's own in the place of the one shown, before what the store
keeps of the address is removed. A choice that requests ask for while the app is busy with something
else waits its turn. A home whose live engine is from before proofs takes no link at all. The
link store may send to the address in front only while it has a page there: what a page leaves
behind, a service worker, can otherwise send nothing from it. The
app removes what the link store keeps of an address, and the link saved for it, when it sees the
home record that address (when it next chooses an engine; when a link is pasted, whether or not it
is taken; or at the next request of a page shown from there, which then gives way to one that comes
through the record) and before it pairs with an engine of its own there. A home that is not read may
record any address, so the saved link goes then too. A record that came and went while the app was closed was not seen: what a
link had brought from that address stays. Links are saved for each home.

If the record goes, or comes, between the choice of an engine and its first load, nothing is sent
and the app looks for an engine again. If it is written again by a start that does not prove
itself, nothing is sent and the app says that the engine changed while it was opened, to try
again. A link to an address that the home records is refused, with the reason, unless the engine
there proves itself. Where the recorded process is gone, the engine has to be started again, or,
if another one runs there, `engine.json` deleted and the link used again. Where the process runs
and the address does not prove it, the engine of the home has to be started again.

If the app cannot remove what an earlier page kept, it loads nothing, says so and offers to try
again.

**Known limits**

- An engine known only by its link (an engine in WSL2 seen from Windows) is found again by its
  address, which is all there is, as in a browser: whoever takes that port gets the session in the
  link store.
- A proof already given is not asked again for each request. An engine that dies and whose number
  is given to another process of the same account before the app's next request is not noticed.
- The record is read when a request is let go. One already on its way when the engine stops is not
  recalled, and neither is one that was let go and still waits for a free connection.
- A record that a crash left reads as a silent engine where its number is now a running process's
  and something at its port takes connections and answers nothing, until one of the two is gone.

## Pairing

As in a browser: the page's store holds it. Before every load of the city the app removes service
workers, Cache Storage and the HTTP cache of that store, so that nothing left by a program that
held the port answers in the engine's place; `localStorage`, where the pairing is, stays.

The page says what it is in `data-session` on the document (`apps/web`): `checking`, `paired`,
`unpaired`, `invalid_code`, `network`, `pairing_network` or `storage`. Content alone never counts.
The app loads the engine's page without a link first, and hands a link only to a page that says it
holds no session: where a kept session could not be checked (`/health` answers 503, say), the
session stays and the code stays unused. When a page does not end up paired, the app's page says
which of these it was. After a link it says it under the field. On a reconnect without one, only a
page that holds no session asks for a link; for the others the page says why, with a button to try
again and no field:

| What happened | Said |
| --- | --- |
| An HTTP error or nothing to load | that engine has no page to show |
| No mark within 20 s, also a page that never finishes loading | the page did not say whether it is paired |
| The exchange could not finish | pairing did not finish |
| A kept session could not be checked | it could not be checked, and nothing was changed; with a button to try again |
| The engine refused the code | the link was not accepted |

When the engine refuses a pairing that was in use, the app restarts its own engine and pairs again,
or asks for a link if the engine is not its own. An engine the app starts is ended again unless its
city is shown, paired: whatever else comes of the steps after the start. It says to press `p` only where the record that
is live at that moment says the engine reads the key, and "restart it" where it says it does not;
without such a record it says only where a link is printed.

No read of the page is waited for without end, so a page that loops does not stop the app.

## The pairing link

`http://127.0.0.1:<port>/#pair=<code>` or the same with `localhost`, with `&keys=1` or without.
Nothing else is accepted. Port 80 is not taken either: an address does not say it, so no record
would be seen to name it.

## Windows

| | City window | App's own page |
| --- | --- | --- |
| Shows | one engine's origin | a local file of the app |
| Bridge | none (no preload) | `taskville.link(text)`, `taskville.retry()`; the window that connects a project: `view()`, `pick()`, `yes()`, `close()` |
| Node in the page | no; sandboxed, context isolated | the same |

The city window refuses, in either store: any other address (navigation, redirect, frame,
request), new windows, every permission but the two below, downloads, webviews. FedCM is turned
off (`--disable-features=FedCm`): it fetches from the address a page names, unseen by the rules
for requests.

**Not refused: WebRTC and WebTransport.** A page can open connections to other addresses that
way, unseen by the app's rules for requests. This Chromium honours neither the policy that would
forbid the first (`webrtc 'block'`) nor `disableBlinkFeatures` for either. They carry only what
the page itself puts in them.

Permissions, for the engine's own page only: notifications, and writing to the clipboard from the
main frame just after a click or key press (the page's copy buttons). Reading the clipboard is
refused.

A link of the page goes to the system only just after a click or key press, one for each press (a
key held down is one press), and only in these forms:

- `https:` without credentials;
- `vscode`, `vscode-insiders`, `vscodium`, `cursor`, `windsurf`, `zed`: `<scheme>://file/<path>`;
- `idea`: `idea://open?file=<path>`; `subl` and `txmt`: `<scheme>://open?url=file:///<path>`; each
  with `line` and `column` or without.

An address that names more than one file is refused, and so is a `line` or `column` that is no
number, and any control character. The path is judged as the editor will read it, decoded once:
one on another computer (`//server/...`, `/\server\...`), a Windows object path (`/??/...`), one
with a malformed escape and one that is still encoded afterwards are refused.

The app itself asks nothing of any other computer: Chromium's spelling dictionaries are turned
off, and no name is looked up, so that a page's prefetch tells no resolver (`--host-resolver-rules`
maps every name to nothing but `127.0.0.1` and `localhost`).

## Connecting a project

A window of its own, beside the city, one at a time. The app writes nothing: it runs
`taskville --piped init --ask-first --home <home> --url <engine>` with the folder picked in the
system's dialog as its working folder, shows what the command printed, whole, and answers its
question ([cli.md](cli.md)). The page of the window sends no path and no text: the folder and the
run that waits are held by the app, so a yes is a yes to what that run showed. Where the files are
not as they were by then, the command writes no hooks, and the app shows the change again.

| | |
| --- | --- |
| Node | the command runs under this computer's Node, as from a terminal: `install` writes the path of the Node that runs it into the hooks, and Electron's own would start the app where a hook wants its program. `pnpm desktop` names the Node it runs under (`TASKVILLE_NODE`); else `node` on `PATH`. Only whole paths of `PATH` that do not lie in the picked folder are searched, for `node` and for `git`: that folder may hold files of those names. With none left, nothing is started, and the window says so |
| Only for the home's engine | the command sends the home's token there. Before it is run, and again before its yes, the city in front is of the home's store and the engine there has proved itself since its record last named another start. For an engine known by its link: one sentence that its projects are connected where it runs |
| A no | the No button, closing the window, quitting, another folder: the run is ended while it waits, or its input ends. A window closed while the engine is still asked starts nothing. A run that has its yes is left to finish, also by a quit |
| Time | a preview that gives nothing for 30 s is ended and said to have taken too long. After a yes the app never ends the run, and quitting waits for its end |
| What fails | one sentence with what to do. No pairing link is in it, and nothing of a settings file that cannot be read |
| What is shown | controls, direction marks and characters of no width appear as `[U+202E]` and the like. U+FE0F after a sign that can be a picture stays |
| Way in | the menu entry "Connect a project..." (Ctrl/Cmd+O; on Linux and Windows the menu bar comes up with Alt); and by itself, once for a profile, at the first city of a home that has no project of its own. Only a window that came up counts |

Only Claude Code's hooks are offered, as `init` does. Codex's are installed with `taskville install
codex --scope project`.

## Files the app writes

Electron's profile in its `userData` folder (`--user-data-dir` moves it), with the stores, and,
inside it, `taskville-desktop.json` (mode 0600): for each home the origin of the last link given
for an engine known only by it, the window's place and size, whether it was maximized, and whether
the offer to connect a project has had its turn. A write that fails is reported
on the terminal and stops nothing.

## Graphics under WSL

`pnpm desktop` sets `GALLIUM_DRIVER=d3d12` when it runs under Linux, `/dev/dxg` exists and the
variable is not set.
