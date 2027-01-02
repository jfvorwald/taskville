# The desktop app

The city in a window of its own, with a tray icon that counts who needs you. It is the same page as in the browser, with the same pairing. It adds no second way to answer a request.

Test builds to download are on the [releases page](https://github.com/jfvorwald/taskville/releases), for Linux, macOS and Windows. They are not signed. You can always run it from a checkout, or make a test build from one.

## From a checkout

```sh
pnpm desktop
```

It uses the engine that is running, or starts one, and pairs by itself. The first run downloads Electron. On Linux it needs `libnss3` and `libasound2t64`. After you pull new code, rebuild the page first: `pnpm --filter @taskville/web build`.

An engine that the app started ends with the app. One that was running already is left alone.

If the engine runs somewhere the app cannot look, such as inside WSL2 while the app runs on Windows, the app asks for a pairing link. Press `p` in the engine's terminal and paste the link that it prints.

## In the window

- **Connect a project.** Pick a folder with "Connect a project..." in the menu (Ctrl+O, or Cmd+O on a Mac). The app shows every change to every file before anything is written, and writes only after your yes. Then it shows the line that [starts Claude Code so that the app can answer](#start-claude-code-so-that-the-app-can-answer). Pick the folder again to see that line again. On Linux and Windows, Alt shows the menu. This connects Claude Code. For Codex, run `taskville install codex --scope project` in the repository. Without the [`taskville` command](install.md), write `pnpm --dir <checkout> taskville` instead, with the folder of your Taskville checkout. Codex runs a new hook only after you trust it: start Codex, open `/hooks`, and trust the Taskville hooks. With a build, [give the command its name first](#the-taskville-command-of-a-build).
- **Answer Claude Code here.** The sessions of a connected project show up by themselves. For their permission requests to wait for you in this window, start Claude Code with the bridge token, [as below](#start-claude-code-so-that-the-app-can-answer).
- **Small window.** 480 by 360 and on top of other windows, with Ctrl+Shift+M or Cmd+Shift+M. "Full window" brings the large one back.
- **Closing** puts the app away into the tray or menu bar, and it goes on. **Quit** in the tray or in the menu ends it. If your desktop shows no tray icon, start the app again to bring the window back. On Linux without a screen there is no tray to go to, and closing the window ends the app and the engine that it started.
- **The tray icon** shows how many need you. The system tells you when somebody needs you while you are not looking: only that, never a name, a command or anything an agent wrote. You cannot answer from there. A click opens the window.
- **Open at login**, in either menu, starts the app when you log in. Untick it to stop that. On a Mac this is offered only in a build, not from a checkout.

A put-away app counts as an open window. The engine holds permission requests for it, as it does for a hidden browser tab, and a Claude Code started with the token [waits up to 90 seconds](pairing-and-prompts.md) for your answer.

### Start Claude Code so that the app can answer

In the project's folder, on Linux and macOS:

```sh
env TASKVILLE_BRIDGE_TOKEN="$(cat ~/.taskville/bridge-token)" claude
```

On Windows, in PowerShell:

```powershell
$env:TASKVILLE_BRIDGE_TOKEN = (Get-Content -Raw -LiteralPath "$HOME\.taskville\bridge-token").Trim(); claude; Remove-Item Env:TASKVILLE_BRIDGE_TOKEN
```

This gives the token to that one launch. Without it Claude Code asks in its terminal at once, and the card in the app cannot answer. Codex needs no token.

## A test build

A build starts without Node, pnpm or the checkout. It is made on the system that it is for:

```sh
pnpm desktop:build
```

This writes a folder and one archive into `.releases/desktop/`. The archive is 170 to 210 MB, and 440 to 510 MB unpacked. The build is not signed, so each system has a word to say first. Keep the folder in a place that only you can change, such as your home folder, and leave it there: the hooks of the projects you connect use a program inside it.

**Use it only on a computer that nobody else has an account on.** While the app is not running, another account could take the engine's place, read Claude Code's next permission request and allow it.

| System | Start it | What it says first |
| --- | --- | --- |
| Windows | `Taskville.exe` in the folder, after you unpack the `.zip` | See [On Windows](#on-windows) |
| Linux | `Taskville` in the folder | On Ubuntu 23.10 and later it names two `sudo` commands to run once. They let the app make its own sandbox, and it never runs without one. There the folder's path must hold no space: Chromium cannot start its sandbox from such a folder, and the app says so |
| macOS | Move `Taskville.app` to Applications, then open it | A build that came through a browser is refused until you allow it: System Settings, Privacy & Security, "Open Anyway". A build that you made on the same Mac is not. macOS runs a downloaded app that was not moved from a temporary copy, and the app then asks you to move it. Move it before you connect a project |

Some people set `ELECTRON_DISABLE_SANDBOX` for other apps. On Linux Taskville starts with its sandbox all the same. On Windows and macOS it does not start while that is set, and says so.

What has been run: every step from the start to an answer, on Ubuntu, on Windows Server 2025 and on a Mac with Apple silicon, on GitHub's machines, with invented sessions. On GitHub's Intel Mac everything but the drawn city was seen, because that machine cannot draw 3D. Linux on ARM, Windows 10 or 11 on a person's own computer and a double click on a real desktop have not been tried.

### On Windows

- **Unpack it in your own user folder**, such as `C:\Users\you\Taskville-win32-x64`. Do not unpack it straight under `C:\` or on another drive: other accounts of the computer may be able to change files there. The app still starts from such a folder, but it refuses to connect a project.
- **A downloaded build is not signed.** Microsoft says that Windows then shows "Windows protected your PC", and that you have to choose "Run anyway". An organisation can forbid that. [Microsoft's page](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation).
- **Smart App Control may block it**, also a build that you made yourself. Microsoft says that it blocks a program that is not signed, unless it already knows the program as good, and that there is no way to let one app through. [Microsoft's questions and answers](https://support.microsoft.com/en-us/windows/security/threat-malware-protection/smart-app-control-frequently-asked-questions).

Neither of the two warnings has been seen here.

### The `taskville` command of a build

A build has no `taskville` on your `PATH`. It brings the command and its own Node. Paste the line for your system into a terminal, and the `taskville` commands below work in that terminal. If your folder is somewhere else, change the path at the start of the line. It is the folder with the program in it.

Linux:

```sh
T="$HOME/Taskville-linux-x64"; taskville() { "$T/resources/node/bin/node" "$T/resources/app/engine/bin/taskville.js" "$@"; }
```

macOS:

```sh
T="/Applications/Taskville.app/Contents/Resources"; taskville() { "$T/node/bin/node" "$T/app/engine/bin/taskville.js" "$@"; }
```

Windows, in PowerShell:

```powershell
$T = "$HOME\Taskville-win32-x64"; function taskville { & "$T\resources\node\node.exe" "$T\resources\app\engine\bin\taskville.js" @args }
```

Then go to the repository's folder. To connect Codex:

```sh
taskville install codex --scope project
```

Codex runs a new hook only after you trust it: start Codex, open `/hooks`, and trust the Taskville hooks.

To remove the hooks:

```sh
taskville uninstall claude-code --scope project
taskville uninstall codex --scope project
```

### Moving or deleting it

- **Moved the folder?** Connect your projects again. On Linux and macOS, until then the start and the name of a new session are not recorded, but tool calls and requests still are. On Windows the other hooks use a program inside the folder too, so connect again before you rely on the city.
- **Deleting it?** First untick "Open at login", if you use it. Then run `taskville uninstall claude-code --scope project` in each repository that you connected, and the same with `codex` where you installed that. With a build, do this [with its own command](#the-taskville-command-of-a-build), before you delete the folder.
- **What stays until you delete it too:** `.taskville` in your home folder, with the engine's keys and all it recorded, also what tools were given and what they answered. And the app's own settings, in the folder `Taskville` under `~/.config` on Linux, `~/Library/Application Support` on a Mac and `%APPDATA%` on Windows. If you chose other places, with `TASKVILLE_HOME`, `--home`, `--user-data-dir` or `XDG_CONFIG_HOME`, they are there.

## If something is off

| It says | Do this |
| --- | --- |
| The engine recorded in a file does not answer | Try again. If it stays so, look up the process with the number it names, in Task Manager, Activity Monitor or `ps`. End it only if it is Taskville's engine. If it is another program, or you cannot tell, leave it alone and restart the computer |
| To restart the engine | The engine is from an older Taskville. Stop it and start it again |
| The city cannot be drawn | The computer offers no way to draw 3D. Requests and agents are listed instead |
| A program or folder can be changed by other accounts | Move Taskville to a folder that only you can change. On Windows, a folder inside your user folder. For a checkout on Linux or macOS, `chmod -R go-w` on it |

Every rule behind this page is in the [desktop app's contract](../../specs/001-headless-foundation/contracts/desktop.md). Back to the [guide](README.md).
