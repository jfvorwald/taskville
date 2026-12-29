# Agent teams and subagents

Taskville shows Claude Code's subagents and agent teams, and Codex's subagents, in the city.

- **A helper** (subagent) is a smaller robot. Its card says whose helper it is. Taskville links it to its parent from what the hooks report.
- **A teammate** is a session, so it is a full-size robot. Taskville marks the agent that starts a team as the lead when agent teams are enabled in Claude Code.
- In the panel of a lead or parent, the **Crew** tab lists its helpers and teammates. While it is open, the city dims everyone outside that family. `[` and `]` step through the family.

Notes:

- The mapping comes from the hook fields the tool sends (for Claude Code: `session_id`, `agent_id`, `agent_type` and `teammate_name`). If a teammate does not appear, check that its hooks are installed where Claude Code reads them (see [install](install.md)), then run `taskville doctor`.
- Where a link between teammates is read from message text, it is a guess. The **Strict teammate attribution** setting shows only the links the session files record.
- A permission request from a helper, or from a teammate that runs inside the lead's session (Claude Code's default), is answered the same way as any other.
- A teammate in a split pane of its own asks only in the lead's terminal. Taskville hears that somebody there needs an answer, but cannot give it. Answer it in the lead's terminal.
- Taskville does not start, schedule or coordinate agents. It only observes them and relays your answers.
- Anything the tools do not report through hooks is not shown.
