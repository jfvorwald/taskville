# S-6. What Claude Code asks for at a question or plan review

M11.08 · [#576](https://github.com/jfvorwald/taskville/issues/576) · 2026-12-23 local time

Taskville should show the request and return control to the session for exactly `AskUserQuestion` and `ExitPlanMode`. An ordinary permission click provides neither an answer to the question nor a reviewed plan. The [Claude Code hook reference](https://code.claude.com/docs/en/hooks#permissionrequest-decision-control) requires `updatedInput` for both tools. The [question example](https://code.claude.com/docs/en/hooks#askuserquestion) illustrates the extra answer data.

## What reached the observer

Two separate disposable Claude Code 2.1.346 sessions ran on macOS. Each used one synthetic interaction, print mode, a standard-input permission host, project-scoped hooks, no saved conversation and no external MCP servers. The host observed the request and did not respond. The recorder kept the type and input field names only. Both sessions reported `claude-sonnet-5-6` at initialization and also emitted an unrecognized-model diagnostic. Both produced the following actual hook messages. No model substitution was attempted.

| Intended interaction | Tool on both hooks | Fields present in the tool input | What the host received |
| --- | --- | --- | --- |
| Choose one of two synthetic labels | `AskUserQuestion` | `questions`, whose entries had `header`, `multiSelect`, `options` and `question` | A tool-use request with `questions`. There was no answer. |
| Review a one-sentence plan for a synthetic label | `ExitPlanMode` | `plan`, `planFilePath` | A tool-use request with both fields. The plan body was present. |

In each run, the observer recorded `PreToolUse` then `PermissionRequest` for the target. Both carried `session_id`, `prompt_id`, `tool_name`, `tool_input` and `permission_mode`. Only the pre-tool event had a `tool_use_id`. The plan session also recorded a write of its scratch plan before review.

## How to repeat the observation

1. Create a disposable project with a new plan directory inside it. Restrict writes to that scratch location. Use disposable settings with synchronous command hooks for the two events. Record only whitelisted event and tool names and the names of input fields. Return no decision.
2. Use the [CLI print mode](https://code.claude.com/docs/en/cli-reference) with `--no-session-persistence`, `--setting-sources project,local`, explicit scratch settings, `--strict-mcp-config`, disabled slash commands, stream JSON input and output, and a permission host on standard input. Keep the input stream open.
3. In manual mode expose only the question tool. Ask for two invented label choices. Separately, in plan mode expose Write and the plan-exit tool. Ask for a one-sentence plan and a review request. Do not let the host answer either request.
4. After the host receives the matching request, allow the observer hook to finish and stop the child. Check the field names. Discard the plan and directory. Never commit transcripts, hook values or local configuration.

This establishes the two observed input shapes. No approval, denial, browser action, interactive terminal behavior or completion after an answer was tested here. The generic answer limitation comes from the documented contract. The engine regression tests use synthetic inputs.
