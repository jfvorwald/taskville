# Privacy

Taskville is local and single user. It has no account. Nothing leaves your machine unless you turn on the watch-only live view, below, which is off until you do.

## What is recorded, and where

- Claude Code and Codex hooks send their JSON to the engine on `127.0.0.1`. The session start and prompt hooks are first cut down on your machine (see below). This leaves your machine only through the live view, and only as the list below.
- The engine stores events in a SQLite log under your Taskville home (`~/.taskville` by default). Tool inputs and outputs are kept as bounded excerpts, not whole files.
- Credentials and sensitive environment values are stripped when the engine ingests an event, before it is written to the event log.
- If the engine is down, the hook writes the event to a spool file in the home folder (readable only by your user) and the engine redacts it when it reads the spool on its next start. Apart from the filtered session start and prompt hooks, this is the raw event. Until then the spool can hold unredacted secrets, so treat the home folder as private.

## Session names and prompt lines

A filter on your machine reads the session start and prompt hooks before anything is sent or kept for retry. It passes on where the event belongs (session, folder, helper) and at most two pieces of text:

- the first line of a session's name, when you gave the session one;
- the first line of a prompt, only if you installed with `--prompt-line`.

Each is masked and cut to 96 characters, and left out when it may carry a credential. The rest of a prompt is never sent or stored. Masking works on what it recognizes: ordinary private wording, or a password with no recognizable name around it, can still appear.

The engine applies the same rule again before it stores anything. Hooks installed by an older version still send the whole hook, and can leave it in the spool; the engine takes no text from them. Reinstall the hooks to get the filter. Only a paired browser is sent these lines. The `taskville` commands and other programs using a token get the same events without them. They are stored unencrypted in the event log in your home folder, so anything running as your user can read them there.

To stop keeping prompt lines, reinstall without `--prompt-line` in every scope that has it. The next prompt from a session using the new hooks then clears its line. Lines already recorded stay in the event log until you delete it.

## The watch-only live view

If you turn it on with `taskville watch on`, this computer sends to your relay: the names you chose for your projects and your sessions; for each agent whether it is a session or a helper and whose, one word for what it is doing, when a session started to the minute, since when it needs you, and whether that is a guess. It sends at most 64 projects and 200 agents, and says so when some were left out. Each project and agent also has a made-up ID, different on every computer, that stays the same so that the page can follow it. The computer's own name is the one you gave it at the relay. It never sends commands, code, prompts, file or folder names, messages, branch names, costs or the names your projects have here.

While it is on, `taskville watch status` shows the last update that the relay confirmed. If a confirmation got lost, the relay may already hold a newer one. The local page says "Shared" within seconds; one that has been open since before an update of Taskville has to be reloaded first. An engine that serves no page has nowhere to say it, so there `taskville watch status` is the place to look. `taskville watch off` ends it.

Whoever can open the page can learn when you work, how long you take to answer, how many sessions and projects you have and what kind of work each session does.

## Who can reach the engine

- The engine listens on `127.0.0.1` only, and rejects requests with any other `Host` header.
- The CLI and the hook shim use a token in `<home>/token`, readable only by your user (mode 0600).
- Browsers must be paired (see [pairing and answering prompts](pairing-and-prompts.md)). Paired browsers are stored as SHA-256 digests, not as plain secrets.
- Other programs running as your user can already read your files and edit Claude Code settings. Taskville does not protect against that.

## Hiding code

Code is visible only in the agent panel (the Live and Files tabs). The city itself never shows code.

To hide code bodies, turn on **Hide code in the city** in the settings panel. Taskville keeps file names and edit counts and hides the code itself in the Live and Files tabs. A permission action card still shows the exact tool input it asks about, which can include code or other sensitive text, so close or answer cards before you share your screen. It is off by default, and the setting is remembered in the browser.

## Removing what Taskville recorded

- Stop the engine with Ctrl-C.
- Delete the Taskville home folder (`~/.taskville`, or the `--home` folder you used) to remove the event log, pairings, and token. This is not reversible.
- Run `taskville uninstall claude-code` for the scope you installed to remove the hooks.
