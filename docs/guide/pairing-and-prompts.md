# Pairing and answering prompts

## Pairing your browser

`taskville start` prints a one-time pairing link and opens it in your browser. The link is valid for a few minutes (the engine prints how many). Opening it pairs that browser; the pairing survives reloads and engine restarts.

- To pair another browser, press `p` in the engine's terminal for a new link, or restart `taskville start`.
- To revoke every paired browser, run `taskville unpair`. Pair again afterwards with a new link.
- The link is not written to the log, and the browser is not handed the link on its command line. `start` writes a short redirect page in the home folder and deletes it after about 30 seconds.
- With `--no-open`, the link is printed and nothing is opened. Paste it into the browser yourself.

## Reading the city

One city holds every project. Each project has a color. The buttons at the top show how many in each project need you; click one to limit the city to it, and click it again, or **All projects**, to see all.

- **Buildings** are kinds of work: Dispatch, Workshop, Test Lab, Review, Security and Archives.
- **Robots** are agents. A session is a full-size robot and a helper (subagent) is a smaller one.
- **Cards** beside the robots say who it is, the project, and what it is doing: the file it reads or edits, or the command it runs. A Codex session says "Codex". A helper says whose helper it is. Two with the same name are told apart by their folder, start time or a sign.
- **"Possibly"** marks what Taskville cannot be sure of, for example "Possibly running tests".
- **The line at the foot** says what happened last, such as a commit.
- **The header** counts the requests that need you and holds **Agents** (the list of everyone), sound, **History** and settings. It says so when the engine is offline, and when the totals are not complete.

If the city is empty, the line at the foot tells you what to run: `taskville demo` to see invented agents, or `taskville init` in your repository to watch Claude Code.

## Who needs you

A robot that waits for you stops and raises an amber hand. A request has a number, shown on its amber card and under the robot. A new request takes the lowest free number and keeps it while it is open. A robot with several requests shows how many, for example "×2".

After a restart of the engine Taskville cannot know whether a request was answered meanwhile. It stays, marked "Possibly needs you", until that agent goes on. Answer it in the terminal.

The card says what you can do:

| Card says | What it means |
| --- | --- |
| Review here · Open session | Taskville is holding the permission prompt. You can answer it in the browser. |
| Open session only | Taskville saw the request but cannot answer it. |
| Answer in terminal | A Codex request that cannot be answered here. |

The header's "N need you" opens the one that has waited longest. Some requests may have no card of their own; a row says how many, and clicking it lists them. The tab title shows the count. Sound and desktop notifications are off until you turn them on in settings. A notification never answers anything.

## Answering a prompt

Click a request's card, or press its number. The request opens with who is asking, the project, how long it has waited, the working directory and the exact input.

Taskville has the exact input only of a request that it holds. Of any other, such as one of a Claude Code that was [started without the token](install.md#let-the-browser-answer-prompts), the card says who asks and sends you to the terminal. History has no exact input either.

![A request opened beside the city, with the exact input of the command and the buttons Allow once, Deny and Open session.](../screenshots/permission-card.png)

- **Allow once** lets that one request through. It stays disabled until the exact input is on the screen, every masked value has been revealed, and a long input has been scrolled to its end.
- **Deny** refuses it. You can add a note the agent will read.
- **Open session** runs your configured session opener, or, when none is configured, copies the session ID and working directory so you can go to the terminal.

There is no "always allow" and no bulk approval. Each request is answered on its own, and no key allows or denies. Only a paired window on the same computer can answer.

The card's title names the command or file from the request itself, or only the tool where its input is long or partly masked. The exact input below is everything the tool was given, with line breaks and long runs of spaces marked. For a shell command that can include a description the agent wrote.

After you choose, the card says **Sent, unconfirmed**, and then what was recorded since, for example "Sent. The agent has finished a step since." It does not say which step, or that your answer did it: the terminal can answer too. If you wrote a note, the card keeps it and says whether it was sent.

With **Hide code in the city** on, a request shows no input and cannot be answered. Turn the setting off to review it.

### Claude Code and Codex differ

| | Claude Code | Codex |
| --- | --- | --- |
| How long Taskville holds a prompt | 90 seconds by default | 5 seconds |
| The terminal while it is held | Shows its own prompt too. Answer in either place. | Shows no prompt. |
| Afterwards | The terminal prompt stays. | Codex shows its prompt. |
| Which window can hold it | Any paired window showing the live city. | One limited to that request's project by its button at the top. With a single project, any window showing the live city. |
| What else it needs | `TASKVILLE_BRIDGE_TOKEN` for that launch ([install](install.md#let-the-browser-answer-prompts)). | The hooks trusted in Codex's `/hooks` ([install](install.md#codex)). |

Claude Code's hold time is `bridge.holdWindowSeconds` in `config.json` in your Taskville home, from 1 to 300 seconds.

So to answer Codex in the browser, click the project's button before the prompt arrives. Otherwise it goes to the terminal. With a single project there is nothing to click. The built-in project "Unsorted" counts only once something was recorded in it. A Codex session with approvals bypassed is not held.

A window showing **History** holds nothing, and says so. A request that asks you a question, or asks you to approve a plan, is answered in its own session.

### When a request cannot be answered here

The request says why. The common notes:

| Note | What to do |
| --- | --- |
| This prompt is not held by Taskville. Answer it in the terminal. | Answer in the terminal. For Claude Code, the usual cause is a launch without `TASKVILLE_BRIDGE_TOKEN`. |
| The hold ended. Answer in the terminal, or open the session. | The hold time ran out. The agent still waits in its terminal. |
| Taskville restarted and cannot tell whether this was answered. | Look in the terminal. |
| Taskville restarted while this waited, and its agent has gone on since. How it was answered is not known. | Nothing. |
| This request is no longer open. | Nothing. |
| Answered in the terminal, or its turn ended. | Nothing. |
| Answer in the originating session. | A question or a plan. Go to the session. |
| This window is not paired with Taskville. Pair it again to answer. | Pair again. |
| Possibly needs you: the source guessed which agent this request belongs to. | Check which agent asks before you answer. |

If the engine is down or no window can hold the prompt, nothing is held and your agent asks in its terminal as if Taskville were not installed. The request itself is not sent again. What else your agents reported while the engine was down waits in a file in the Taskville home, also Claude Code's notice that it needed an answer. Once the engine runs again it is shown as past events. None of them can be answered.

## Looking around

- Click the card of a robot that is not waiting for you to open its panel, with **Live**, **Files** and, for a lead or parent, **Crew** tabs.
- The **Agents** list works with the keyboard: arrows move, Enter selects.
- **History** replays one project's recording. Nothing in it can be answered.

| Key | Does |
| --- | --- |
| `1` to `9` | Open the request with that number |
| `N` or `Alt+Shift+N` | Next request |
| `L` | List of all agents |
| `H` | History |
| `[` and `]` | Step through an agent's family |
| `F` | Follow the Live tab |
| `Escape` | Close what is on top, then leave History |

The **Single-key shortcuts** setting turns the single keys off. `Escape` and `Alt+Shift+N` keep working.

## Small windows, motion and privacy

- In a small window the city shrinks and the requests come first. A very low window shows two requests and counts the rest ("+N"). If the city cannot be drawn, requests and agents are listed instead.
- **Reduced motion** follows your system unless you set it in settings.
- **Hide code in the city** is for a shared screen: file names, commands, titles, prompt lines and names are replaced or left out. A request then shows no input, and cannot be answered until you turn the setting off.
