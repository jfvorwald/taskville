Taskville shows the sessions of Claude Code and Codex in your projects as a city. This is the desktop app: the city in a window of its own, with a tray icon that counts who needs you. It needs no Node, pnpm or checkout. It is under the [MIT license](https://github.com/jfvorwald/taskville/blob/desktop-v0.1.0/LICENSE).

**This is an unsigned test build.** It has been run by automated checks, with invented sessions. No person has used one of these builds yet. Your system will warn you, or refuse to start it.

**Use it only on a computer that nobody else has an account on.** While the app is not running, another account could take its engine's place and allow a permission request of Claude Code.

## Which file

| Your computer | File |
| --- | --- |
| Linux, x64 | `Taskville-0.1.0-linux-x64.tar.gz` |
| Mac with Apple silicon | `Taskville-0.1.0-darwin-arm64.zip` |
| Mac with an Intel chip | `Taskville-0.1.0-darwin-x64.zip` |
| Windows, x64 | `Taskville-0.1.0-win32-x64.zip` |

## Where it was tried

Before a file was put here, it was started on a GitHub machine of its system, paired, given a project, answered and quit. For answering in the window, the test drives a copy of the app that it can reach into. The Claude Code and Codex programs were not run there: what they would call was run.

| System | Tried on | Not seen there |
| --- | --- | --- |
| Linux | GitHub's Ubuntu (26.04 when last looked) | Another Linux than Ubuntu |
| Mac with Apple silicon | GitHub's macOS (26) | Gatekeeper's refusal of a download |
| Mac with an Intel chip | GitHub's macOS (15) | The drawn city: that machine cannot draw 3D. Gatekeeper's refusal of a download |
| Windows | GitHub's Windows Server 2025 | Windows 10 or 11, unpacking with Explorer, SmartScreen, Smart App Control, a graphics card |

Not seen on any system: a person's own computer, a double click on a real desktop, a download through a browser, a real tray icon or notification, "Open at login" in a build. Linux and Windows on ARM have no file and were not tried. Running it inside WSL2 counts as neither Linux nor Windows.

## Check the file

Download `SHA256SUMS` into the folder that holds your file, and check it there before you unpack it.

Linux:

```sh
sha256sum --ignore-missing -c SHA256SUMS
```

macOS:

```sh
shasum -a 256 --ignore-missing -c SHA256SUMS
```

Windows, in PowerShell. It prints `True` where the file is right:

```powershell
$f = "Taskville-0.1.0-win32-x64.zip"; (Get-Content SHA256SUMS) -contains "$((Get-FileHash -LiteralPath $f).Hash)  $f"
```

If it does not match, do not start it. A match says that the file is the one on this page, not who made it.

## Start it, and what your system says

Keep the folder in a place that only you can change, such as your home folder, and leave it there: the projects you connect use a program inside it.

### Windows

- Unpack the `.zip` in your own user folder, not straight under `C:\` or on another drive. Start `Taskville.exe` in `Taskville-win32-x64`.
- Windows may show "Windows protected your PC". You then have to choose "Run anyway". An organisation can forbid that.
- **Smart App Control may block it.** Microsoft says that it blocks a program that is not signed, unless it already knows the program as good, and that there is no way to let one app through. Where it does, you cannot run this build.

### macOS

- Unpack the `.zip`, move `Taskville.app` to Applications, then open it.
- A build that came through a browser is refused until you allow it: System Settings, Privacy & Security, "Open Anyway".
- If you do not move it, macOS runs it from a temporary copy, and the app asks you to move it.

### Linux

- Unpack with `tar -xzf Taskville-0.1.0-linux-x64.tar.gz` and start `Taskville` in `Taskville-linux-x64`. It needs `libnss3` and `libasound2t64`.
- On Ubuntu 23.10 and later it prints two `sudo` commands to run once, so that it can make its own sandbox. It never runs without one. Start it in a terminal, and run the two exactly as it prints them.
- It prints them only where nobody else can change its folder. Otherwise it says so: move the folder to a place that only you can change, such as your home folder, and start it again.
- The two commands leave one program of root's in your folder, which runs as root for any account that can reach it. It stays until you delete it, and nothing updates it.
- The folder's path must hold no space there.

## Connect a project

Follow [the guide](https://github.com/jfvorwald/taskville/blob/desktop-v0.1.0/docs/guide/desktop-app.md#in-the-window). To answer Claude Code in the window, [start it as the guide says](https://github.com/jfvorwald/taskville/blob/desktop-v0.1.0/docs/guide/desktop-app.md#start-claude-code-so-that-the-app-can-answer).

## Updates

It does not update itself, on Windows and macOS or anywhere else. A newer version, also one with fixes for the Node and Electron inside, is another download.

## Remove it

Disconnect your projects first, then delete the folder. [How to do that](https://github.com/jfvorwald/taskville/blob/desktop-v0.1.0/docs/guide/desktop-app.md#moving-or-deleting-it). What Taskville recorded stays in `.taskville` in your home folder until you delete that too, and the app's own settings stay in a folder named there.
