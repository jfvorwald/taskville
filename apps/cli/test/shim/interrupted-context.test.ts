import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { cli } from "../helpers.ts";
import {
  type Home,
  liveShimEnv,
  makeHome,
  shimEnv,
  startServer,
  UTC_SECONDS,
  UUID,
} from "./harness.ts";

const run = promisify(execFile);
const providers = [
  { source: "claude-code", settings: ".claude/settings.local.json" },
  { source: "codex", settings: ".codex/hooks.json" },
] as const;

// Interrupt the first copy of the assembled hook payload. All other cat calls
// (including a spool fallback) use the real command.
const interruptCopy = `#!/bin/sh
if [ "$#" -eq 1 ] && [ ! -e "$INTERRUPTED_COPY" ]; then
  case "$1" in
    "$TASKVILLE_HOME/spool/.$HOOK_PROVIDER."??????/payload)
      head -c 12 "$1" || exit 2
      : > "$INTERRUPTED_COPY"
      exit 1
      ;;
  esac
fi
export PATH="$ORIGINAL_PATH"
exec cat "$@"
`;

function readQueue(home: Home): string[] {
  const entries = readdirSync(home.spoolDir, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"));
  expect(entries.map(({ name }) => name)).toEqual(files.map(({ name }) => name));
  return files.flatMap(({ name }) => {
    const contents = readFileSync(join(home.spoolDir, name), "utf8");
    expect(contents, name).toMatch(/\n$/);
    return contents.slice(0, -1).split("\n");
  });
}

describe.each(providers)("$source interrupted context payload copy", ({ source, settings }) => {
  it.each(["POST", "offline spool"] as const)(
    "leaves no partial record during %s assembly",
    async (stage) => {
      const home = makeHome();
      // A bad POST must be observed even if the shim later spools a good copy.
      const server = await startServer({ kind: "status", status: 503 });
      try {
        const install = await cli(
          [
            "install",
            source,
            "--scope",
            "project",
            "--home",
            home.home,
            "--url",
            server.url,
            "--prompt-line",
            "--yes",
          ],
          { cwd: home.root, env: { HOME: home.root } },
        );
        expect(install.code, install.stderr).toBe(0);
        const config = JSON.parse(readFileSync(join(home.root, settings), "utf8")) as {
          hooks: { UserPromptSubmit: { hooks: { command: string }[] }[] };
        };
        const commands = config.hooks.UserPromptSubmit.flatMap(({ hooks }) => hooks);
        expect(commands).toHaveLength(1);
        const command = commands[0]?.command ?? "";

        const bin = join(home.root, "bin");
        const tmp = join(home.root, "tmp");
        const interrupted = join(home.root, "interrupted-copy");
        mkdirSync(bin, { mode: 0o700 });
        mkdirSync(tmp, { mode: 0o700 });
        writeFileSync(join(bin, "cat"), interruptCopy, { mode: 0o700 });

        async function submit(session: string, line: string, env: Record<string, string>) {
          const hook = run("/bin/sh", ["-c", command], { cwd: home.root, env });
          hook.child.stdin?.end(
            JSON.stringify({
              hook_event_name: "UserPromptSubmit",
              session_id: session,
              cwd: "/synthetic/project",
              prompt: `${line}\nSynthetic second line`,
            }),
          );
          expect(await hook).toEqual({ stdout: "", stderr: "" });
        }

        const env = (stage === "POST" ? liveShimEnv : shimEnv)(home, server.url);
        const faultEnv = {
          ...env,
          PATH: `${bin}:${env.PATH}`,
          ORIGINAL_PATH: env.PATH,
          HOOK_PROVIDER: source,
          INTERRUPTED_COPY: interrupted,
          TMPDIR: tmp,
        };
        await submit("interrupted-session", "First synthetic prompt", faultEnv);
        expect(existsSync(interrupted), "the payload copy fault ran").toBe(true);

        const sentBeforeRecovery = server.received.splice(0);
        const queuedBeforeRecovery = readQueue(home);
        expect(readdirSync(tmp)).toEqual([]);

        // Reuse the same home and PATH. The one-shot fault has already fired.
        server.setMode({ kind: "status", status: 202 });
        liveShimEnv(home, server.url);
        await submit("healthy-session", "Second synthetic prompt", faultEnv);
        expect(server.received).toHaveLength(1);
        const healthy = server.received[0];
        expect(healthy).toMatchObject({ method: "POST", url: `/v1/sources/${source}/hooks` });
        expect(JSON.parse(healthy?.body ?? "")).toEqual({
          payload: {
            hook_event_name: "UserPromptSubmit",
            session_id: "healthy-session",
            cwd: "/synthetic/project",
            promptLine: "Second synthetic prompt",
          },
          sourceEventId: expect.stringMatching(UUID),
        });
        expect(readQueue(home)).toEqual(queuedBeforeRecovery);
        expect(readdirSync(tmp)).toEqual([]);

        expect
          .soft(
            sentBeforeRecovery.map(({ body }) => body),
            "POST bodies during the fault",
          )
          .toEqual([]);
        if (stage === "offline spool") {
          expect(queuedBeforeRecovery, "queued records during the fault").toEqual([]);
        } else {
          expect(queuedBeforeRecovery.length).toBeLessThanOrEqual(1);
          for (const line of queuedBeforeRecovery) {
            expect(JSON.parse(line)).toEqual({
              payload: {
                hook_event_name: "UserPromptSubmit",
                session_id: "interrupted-session",
                cwd: "/synthetic/project",
                promptLine: "First synthetic prompt",
              },
              sourceEventId: expect.stringMatching(UUID),
              spooledAt: expect.stringMatching(UTC_SECONDS),
            });
          }
        }
      } finally {
        await server.close();
        home.remove();
      }
    },
  );
});
