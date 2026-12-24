import { spawn } from "node:child_process";
import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { HookInput } from "../../../engine/src/sources/claude-code/source.ts";
import { replaySpool } from "../../../engine/src/sources/claude-code/spool.ts";
import { cli } from "../helpers.ts";
import {
  hookPayload,
  liveShimEnv,
  makeHome,
  runtimeRoot,
  SHIM,
  shimEnv,
  startServer,
  TOKEN,
  UUID,
} from "./harness.ts";

const CODEX_SHIM = join(import.meta.dirname, "..", "..", "hooks", "codex-shim.sh");
const deliveries = ["accepted", "engine offline", "response lost"] as const;
type Delivery = (typeof deliveries)[number];
type Source = "claude-code" | "codex";
type ContextEvent = "UserPromptSubmit" | "SessionStart";
type Installed = { source: Source; event: ContextEvent; capturePrompts?: boolean };
type Invocation =
  | "legacy"
  | "missing-runtime"
  | "shared-runtime"
  | "linked-runtime"
  | "shared-link"
  | "linked-directory"
  | "--tool"
  | Installed;

const secret = "sk-ant-taskville-synthetic-privacy-test-123456";
const secondLine = "synthetic-second-line-private";
const thirdLine = "synthetic-third-line-private";
const promptLine = "synthetic-human-first-line";
const titleLine = "synthetic-title-first-line";
const routing = { session_id: "context-test-session", cwd: "/synthetic/project" };
const sizeLimit = 5 * 1024 * 1024 - 1024;
const quoteShellWord = (arg: string) => `'${arg.replaceAll("'", "'\\''")}'`;

function sourceShimWithNode(script: string, root: string, candidate: string): string {
  const source = readFileSync(script, "utf8");
  const candidates = "  for node in /usr/bin/node /usr/local/bin/node /opt/homebrew/bin/node; do\n";
  expect(source.split(candidates)).toHaveLength(2);
  const copy = join(root, "source-shim.sh");
  writeFileSync(
    copy,
    source.replace(candidates, () => `  for node in ${quoteShellWord(candidate)}; do\n`),
    {
      flag: "wx",
      mode: 0o700,
    },
  );
  return copy;
}

// Capture files synchronously before forwarding the removal, without depending on their
// names or timing. The shim, file writes, cleanup, curl, and receiving server are all real.
const observeRm = `#!/bin/sh
for path do
  case "$path" in
    "$TASKVILLE_HOME"/*|"$TMPDIR"/*)
      if [ -f "$path" ]; then
        cat "$path" >>"$M1109_REMOVED_BYTES"
      elif [ -d "$path" ]; then
        find "$path" -type f -exec cat {} + >>"$M1109_REMOVED_BYTES"
      fi
      ;;
  esac
done
export PATH="$M1109_REAL_PATH"
exec rm "$@"
`;

// A helper found on PATH that reads whatever input the hook left it. The background drain can win
// that race, so it also reports any input other than /dev/null.
const readInput = `#!/bin/sh
[ -c /dev/stdin ] || echo "input still open" >>"$M1109_HELPER_INPUT"
if (: <&3) 2>/dev/null; then echo "input still open on 3" >>"$M1109_HELPER_INPUT"; fi
cat >>"$M1109_HELPER_INPUT"
export PATH="$M1109_REAL_PATH"
exec mktemp "$@"
`;

function runHook(args: string[], input: string, cwd: string, env: Record<string, string>) {
  return new Promise<{ code: number | null; stdout: Buffer; stderr: Buffer }>((resolve, reject) => {
    const child = spawn("/bin/sh", args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (code) =>
      resolve({ code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) }),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

function fileBytes(dir: string): Buffer[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name)));
}

async function installedArgs(
  { source, event, capturePrompts = true }: Installed,
  home: ReturnType<typeof makeHome>,
  url: string,
) {
  const result = await cli(
    [
      "install",
      source,
      "--scope",
      "project",
      "--home",
      home.home,
      "--url",
      url,
      ...(capturePrompts ? ["--prompt-line"] : []),
      "--yes",
    ],
    { cwd: home.root, env: { HOME: home.root } },
  );
  expect(result.code, result.stderr).toBe(0);
  const settings = source === "claude-code" ? ".claude/settings.local.json" : ".codex/hooks.json";
  const { hooks } = JSON.parse(readFileSync(join(home.root, settings), "utf8")) as {
    hooks: Record<ContextEvent, { hooks: { command: string }[] }[]>;
  };
  const handlers = hooks[event].flatMap((group) => group.hooks);
  expect(handlers).toHaveLength(1);
  return ["-c", handlers[0]?.command ?? ""];
}

async function observe(
  script: string,
  input: string,
  delivery: Delivery,
  invocation: Invocation = "legacy",
) {
  const home = makeHome();
  const server = await startServer(delivery === "response lost" ? { kind: "hang" } : undefined);
  let runtimes: ReturnType<typeof runtimeRoot> | undefined;
  try {
    const bin = join(home.root, "observe-bin");
    const tmp = join(home.root, "tmp");
    const removed = join(home.root, "removed-bytes");
    const nodeProbe = join(home.root, "path-node-was-run");
    mkdirSync(bin);
    mkdirSync(tmp);
    writeFileSync(removed, "");
    const helperInput = join(home.root, "helper-input");
    writeFileSync(helperInput, "");
    if (invocation !== "--tool") writeFileSync(join(bin, "mktemp"), readInput, { mode: 0o755 });
    writeFileSync(join(bin, "rm"), observeRm, { mode: 0o755 });
    writeFileSync(join(bin, "node"), `#!/bin/sh\n: > ${quoteShellWord(nodeProbe)}\nexit 1\n`, {
      mode: 0o700,
    });
    const env = (delivery === "engine offline" ? shimEnv : liveShimEnv)(home, server.url);
    let args: string[];
    if (typeof invocation === "object") {
      args = await installedArgs(invocation, home, server.url);
    } else if (invocation === "--tool") {
      args = [script, invocation];
    } else {
      let candidate = process.execPath;
      if (invocation === "missing-runtime") candidate = join(home.root, "absent-node");
      if (/-(?:runtime|link|directory)$/u.test(invocation) && invocation !== "missing-runtime") {
        runtimes = runtimeRoot();
        const dir = join(runtimes.dir, "bin");
        mkdirSync(dir, { mode: 0o700 });
        candidate = join(dir, "node");
        if (invocation === "linked-runtime" || invocation === "shared-link")
          symlinkSync(process.execPath, candidate);
        else copyFileSync(process.execPath, candidate, constants.COPYFILE_FICLONE);
        if (invocation.startsWith("shared-")) chmodSync(dir, 0o1777);
        if (invocation === "linked-directory") {
          symlinkSync(dir, join(runtimes.dir, "linked"));
          candidate = join(runtimes.dir, "linked", "node");
        }
      }
      args = [sourceShimWithNode(script, home.root, candidate)];
    }
    const run = await runHook(args, input, home.root, {
      ...env,
      TMPDIR: tmp,
      PATH: `${bin}:${env.PATH}`,
      M1109_REAL_PATH: env.PATH,
      M1109_REMOVED_BYTES: removed,
      M1109_HELPER_INPUT: helperInput,
    });
    const received = [
      ...server.received,
      ...server.foreign.filter((request) => request.method === "POST"),
    ];
    const spool = fileBytes(home.spoolDir);
    const replayed: HookInput[] = [];
    if (typeof invocation === "object" && delivery !== "accepted") {
      const report = await replaySpool({
        spoolDir: home.spoolDir,
        prefix: invocation.source,
        source: {
          async ingestHook(hook) {
            replayed.push(hook);
            return { projectId: "fixture-project", results: [], heads: {} };
          },
        },
      });
      expect(report).toMatchObject({ hooks: 1, invalidLines: 0, failed: false });
    }
    return {
      run,
      received,
      spool,
      replayed,
      pathNodeRan: existsSync(nodeProbe),
      bytes: {
        POST: received.map((request) => Buffer.from(request.body)),
        "temporary files before removal": [readFileSync(removed)],
        "remaining temporary files": fileBytes(tmp),
        spool,
        replay: replayed.map((hook) => Buffer.from(JSON.stringify(hook))),
        "helper input": [readFileSync(helperInput)],
        stdout: [run.stdout],
        stderr: [run.stderr],
      },
    };
  } finally {
    await server.close();
    home.remove();
    runtimes?.remove();
  }
}

async function expectLegacyToolDelivery(script: string, delivery: Delivery) {
  const serialized = JSON.stringify(hookPayload(577));
  const ordinary = await observe(script, serialized, delivery);
  expect(ordinary.run.code).toBe(0);
  expect(ordinary.pathNodeRan).toBe(false);
  // Nothing the hook starts after the filter still holds its raw input.
  expect(ordinary.bytes["helper input"].map(String)).toEqual([""]);
  expect(ordinary.received, "known tool must reach the source legacy parser").toHaveLength(
    delivery === "accepted" ? 1 : 0,
  );
  expect(ordinary.spool, "known tool must reach the source legacy parser").toHaveLength(
    delivery === "accepted" ? 0 : 1,
  );
  const [record] =
    delivery === "accepted"
      ? ordinary.received.map(({ body }) => body)
      : ordinary.spool.map((bytes) => bytes.toString("utf8"));
  expect(record).toContain(serialized);
}

function expectPrivate(
  label: string,
  capture: Awaited<ReturnType<typeof observe>>,
  forbidden: readonly string[],
) {
  expect(capture.run.code, label).toBe(0);
  for (const [surface, buffers] of Object.entries(capture.bytes)) {
    const leaked = forbidden.filter((marker) => buffers.some((bytes) => bytes.includes(marker)));
    expect.soft(leaked, `${label} / ${surface}`).toEqual([]);
  }
}

describe.each<{ source: Source; script: string }>([
  { source: "claude-code", script: SHIM },
  { source: "codex", script: CODEX_SHIM },
])("$source shim local context", ({ source, script }) => {
  async function expectInstalledExcerpts(
    delivery: Delivery,
    line: string,
    forbidden: readonly string[],
    checkExcerpt?: (excerpt: unknown, event: ContextEvent) => void,
    { titleWithPromptCapture = true }: { titleWithPromptCapture?: boolean } = {},
  ) {
    for (const [event, inputKey, outputKey] of [
      ["UserPromptSubmit", "prompt", "promptLine"],
      ["SessionStart", "session_title", "title"],
    ] as const) {
      const input = JSON.stringify({
        ...routing,
        hook_event_name: event,
        [inputKey]: `${line}\n${secondLine}`,
      });
      const observed = await observe(script, input, delivery, {
        source,
        event,
        capturePrompts: event === "UserPromptSubmit" || titleWithPromptCapture,
      });
      expectPrivate(event, observed, [...forbidden, secondLine]);
      expect(observed.pathNodeRan).toBe(false);
      expect(observed.received).toHaveLength(delivery === "engine offline" ? 0 : 1);
      expect(observed.spool).toHaveLength(delivery === "accepted" ? 0 : 1);

      const request = observed.received[0];
      if (request) {
        expect(request).toMatchObject({
          method: "POST",
          url: `/v1/sources/${source}/hooks`,
          headers: { authorization: `Bearer ${TOKEN}` },
        });
      }
      const posted = request?.body;
      const saved = observed.spool[0]?.toString("utf8");
      const envelope = JSON.parse(saved ?? posted ?? "");
      expect(envelope).toMatchObject({
        sourceEventId: expect.stringMatching(UUID),
        payload: { ...routing, hook_event_name: event },
      });
      expect(envelope.payload).not.toHaveProperty(inputKey);
      checkExcerpt?.(envelope.payload[outputKey], event);
      expect.soft(observed.bytes["temporary files before removal"][0]?.length).toBeGreaterThan(0);

      if (saved !== undefined) {
        expect(observed.replayed).toEqual([
          {
            sourceEventId: envelope.sourceEventId,
            payload: envelope.payload,
            late: true,
            receivedAt: envelope.spooledAt,
          },
        ]);
        if (posted !== undefined) {
          expect(JSON.parse(posted)).toMatchObject({
            sourceEventId: envelope.sourceEventId,
            payload: envelope.payload,
          });
        }
      }
    }
  }

  const noExcerpt = (excerpt: unknown, event: ContextEvent) => {
    expect.soft(excerpt, event).toBeUndefined();
  };

  describe.each(deliveries)("installed command boundaries when %s", (delivery) => {
    it.each([
      ["ANSI-C-quoted assignment", String.raw`MYSQL_PWD=$'orchid\tindigo92' mysql app`],
      ["assignment with an escaped space", String.raw`MYSQL_PWD=orchid\ indigo92 mysql app`],
      ["option with an escaped space", String.raw`mysql -porchid\ indigo92 app`],
      [
        "assignment joined across an apostrophe",
        String.raw`MYSQL_PWD='orchid'\''indigo92' mysql app`,
      ],
      [
        "an eval-wrapped generic --password option",
        String.raw`eval "example --password \"orchid indigo\" host.test"`,
      ],
      ["SSH with bundled options", String.raw`ssh -vp 2222 host "mysql -p\"orchid indigo\" app"`],
      ["SSH with a quoted executable", String.raw`"ssh" host "mysql -p\"orchid indigo\" app"`],
    ])("protects password fragments in %s in prompts and titles", async (_name, command) => {
      await expectInstalledExcerpts(delivery, command, ["orchid", "indigo"], noExcerpt);
    });

    it("keeps the ordinary SSH port and host in prompts and titles", async () => {
      const command = "ssh -v -p 2222 host";
      await expectInstalledExcerpts(delivery, command, [], (excerpt, event) => {
        expect.soft(excerpt, event).toBe(command);
      });
    });
  });

  describe.each(["accepted", "engine offline"] as const)("installed when %s", (delivery) => {
    it.each([
      [
        "mixed-quote sshpass",
        String.raw`sshpass -p \'orchid" indigo" ssh -p 2222 fixture`,
        ["orchid", "indigo"],
      ],
      ["ANSI-C-quoted MySQL", "mysql $'-porchid' fixture", ["orchid"]],
      ["bundled MySQL", "mysql -Nporchid fixture", ["orchid"]],
      ["backslash-escaped MySQL", String.raw`mysql \-porchid fixture`, ["orchid"]],
      ["separately quoted MySQL option name", "mysql '--password'=orchid fixture", ["orchid"]],
      [
        "MySQL in a double-quoted script joined to a password",
        'sh -c "mysql -p"orchid73" fixture"',
        ["orchid73"],
      ],
      [
        "MySQL in a single-quoted script joined to a password",
        "sh -c 'mysql -p'orchid73' fixture'",
        ["orchid73"],
      ],
      ["Docker with a quoted -p", 'docker login "-p" orchid73 registry.test', ["orchid73"]],
      ["Podman with a quoted -p", 'podman login "-p" orchid73 registry.test', ["orchid73"]],
      [
        "Docker with a double-quoted -p joined to its value",
        'docker login "-p"orchid73 registry.test',
        ["orchid73"],
      ],
      [
        "Podman with a single-quoted -p joined to its value",
        "podman login '-p'orchid73 registry.test",
        ["orchid73"],
      ],
      [
        "MySQL in an SSH remote command with a spaced password",
        String.raw`ssh host "mysql -p\"orchid indigo\" app"`,
        ["orchid", "indigo"],
      ],
      [
        "MySQL in a command substitution inside a double-quoted script",
        'sh -c "echo $(mysql -p"orchid73" fixture)"',
        ["orchid73"],
      ],
    ] as const)(
      "omits the line for %s passwords in opted-in prompts and explicit titles",
      async (_name, command, markers) => {
        await expectInstalledExcerpts(delivery, command, markers, noExcerpt);
      },
    );
  });

  describe.each(["accepted", "engine offline"] as const)(
    "installed quoted passwords when %s",
    (delivery) => {
      it.each([
        [
          "a quoted option with a spaced value",
          'tool "--password=sample dog" host',
          ["sample", "dog"],
        ],
        [
          "a separate value joined to a suffix",
          'tool --password "sample "dog host',
          ["sample", "dog"],
        ],
        [
          "a single-quoted value joined to a suffix",
          "fixture-cli --password 'plumword'orchidword",
          ["plumword", "orchidword"],
        ],
        [
          "curl authentication in an SSH remote command",
          String.raw`ssh fixture.invalid "curl -u demo:\"plumword orchidword\" https://fixture.invalid"`,
          ["plumword", "orchidword"],
        ],
        [
          "curl authentication in a Bash script with ANSI-C quoting",
          String.raw`bash -c 'curl -u demo:$'\''plumword orchidword'\'' https://fixture.invalid'`,
          ["plumword", "orchidword"],
        ],
        [
          "a quoted MySQL option joined to a partly quoted value",
          'mysql "--password="plumword" orchidword" appdb',
          ["plumword", "orchidword"],
        ],
        [
          "a single-quoted MySQL value resembling a variable reference",
          "mysql -p'$SYNTHETIC_LITERAL' appdb",
          ["SYNTHETIC_LITERAL"],
        ],
        [
          "a registry login wrapped by docker exec and su --command",
          "docker exec ct su --command='docker login -p orchid73 registry.test'",
          ["orchid73"],
        ],
        [
          "a MySQL password inside an ANSI-C-quoted Bash script",
          String.raw`bash -c $'mysql -p\'orchid73 indigo92\' app'`,
          ["orchid73", "indigo92"],
        ],
      ] as const)(
        "omits the line for %s with prompt capture off",
        async (_name, command, markers) => {
          await expectInstalledExcerpts(delivery, command, markers, noExcerpt, {
            titleWithPromptCapture: false,
          });
        },
      );

      it("omits the line for a password option that holds a variable reference", async () => {
        const command = 'mysql -p"$SYNTHETIC_LITERAL" appdb && ssh -p 2222 host';
        await expectInstalledExcerpts(delivery, command, ["SYNTHETIC_LITERAL"], noExcerpt, {
          titleWithPromptCapture: false,
        });
      });
    },
  );

  it("gives raw input only to a fallback Node that no other account can replace", async () => {
    const serialized = JSON.stringify(hookPayload(577));
    const linked = await observe(script, serialized, "accepted", "linked-runtime");
    expect(linked.received).toHaveLength(1);
    for (const invocation of ["shared-runtime", "shared-link", "linked-directory"] as const) {
      const refused = await observe(script, serialized, "accepted", invocation);
      expect(refused.run.code, invocation).toBe(0);
      expect(refused.received, invocation).toEqual([]);
      expect(refused.spool, invocation).toEqual([]);
    }
  });

  it.each(deliveries)("protects unopted prompt and title bytes when %s", async (delivery) => {
    const prompt = JSON.stringify({
      ...routing,
      hook_event_name: "UserPromptSubmit",
      prompt: `${promptLine} ${secret}\r\n${secondLine}\n${thirdLine}`,
    });
    const title = JSON.stringify({
      ...routing,
      hook_event_name: "SessionStart",
      session_title: `${titleLine} ☃ ${secret}\u2028${secondLine}\u2029${thirdLine}`,
    });

    const submitted = await observe(script, prompt, delivery);
    expectPrivate("UserPromptSubmit", submitted, [promptLine, secret, secondLine, thirdLine]);
    expectPrivate("SessionStart", await observe(script, title, delivery), [
      titleLine,
      secret,
      secondLine,
      thirdLine,
    ]);
  });

  it("keeps text from duplicate and JSON-escaped prompt keys private", async () => {
    await expectLegacyToolDelivery(script, "accepted");
    const prefix = JSON.stringify({ ...routing, hook_event_name: "UserPromptSubmit" }).slice(0, -1);
    const input =
      prefix +
      ',"prompt":' +
      JSON.stringify(secret) +
      ',"\\u0070rompt":' +
      JSON.stringify(`${promptLine}\n${secondLine}\n${thirdLine}`) +
      "}";
    expectPrivate("ambiguous UserPromptSubmit", await observe(script, input, "accepted"), [
      promptLine,
      secret,
      secondLine,
      thirdLine,
    ]);
  });

  it.each(["accepted", "engine offline"] as const)(
    "drops unknown and ambiguous source legacy events when %s",
    async (delivery) => {
      await expectLegacyToolDelivery(script, delivery);
      const tool = hookPayload(577);

      const rawField = `${secret}\n${secondLine}\n${thirdLine}`;
      const unknown = JSON.stringify({ ...tool, hook_event_name: "UnrecognizedHook", rawField });
      const ambiguous =
        JSON.stringify({ ...tool, hook_event_name: "UserPromptSubmit", rawField }).slice(0, -1) +
        ',"\\u0068ook_event_name":"PostToolUse"}';
      for (const [label, input] of [
        ["unknown event", unknown],
        ["ambiguous event", ambiguous],
      ] as const) {
        const observed = await observe(script, input, delivery);
        expect.soft(observed.received, label).toHaveLength(0);
        expect.soft(observed.spool, label).toHaveLength(0);
        expectPrivate(label, observed, [secret, secondLine, thirdLine]);
      }
    },
  );

  it.each(["accepted", "engine offline"] as const)(
    "drops credential-shaped source legacy context IDs when %s",
    async (delivery) => {
      await expectLegacyToolDelivery(script, delivery);
      for (const event of ["UserPromptSubmit", "SessionStart"]) {
        for (const idField of ["session_id", "agent_id"]) {
          const input = JSON.stringify({ ...routing, hook_event_name: event, [idField]: secret });
          const label = `${event} with credential-shaped ${idField}`;
          const observed = await observe(script, input, delivery);
          expect.soft(observed.received, label).toHaveLength(0);
          expect.soft(observed.spool, label).toHaveLength(0);
          expectPrivate(label, observed, [secret]);
        }
      }
    },
  );

  it.each(["accepted", "engine offline"] as const)(
    "skips source legacy input without a fixed Node candidate when %s",
    async (delivery) => {
      const privateText = `${secret}\n${secondLine}\n${thirdLine}`;
      for (const input of [
        { ...hookPayload(577), tool_response: { stdout: privateText } },
        { ...routing, hook_event_name: "UserPromptSubmit", prompt: privateText },
      ]) {
        const observed = await observe(script, JSON.stringify(input), delivery, "missing-runtime");
        expectPrivate("missing runtime", observed, [secret, secondLine, thirdLine]);
        expect(observed.pathNodeRan).toBe(false);
        expect(observed.received).toHaveLength(0);
        expect(observed.spool).toHaveLength(0);
      }
    },
  );

  it.each(["accepted", "engine offline"] as const)(
    "keeps malformed and oversized prompt bytes private when %s",
    async (delivery) => {
      const fields = { ...routing, hook_event_name: "UserPromptSubmit" };
      const privateText = `${secret}\n${secondLine}\n${thirdLine}`;
      const malformed = JSON.stringify({ ...fields, prompt: privateText }).slice(0, -1);
      const oversized = JSON.stringify({ ...fields, prompt: privateText + ".".repeat(sizeLimit) });
      const forbidden = [secret, secondLine, thirdLine];
      expectPrivate(
        "malformed UserPromptSubmit",
        await observe(script, malformed, delivery),
        forbidden,
      );
      expectPrivate(
        "oversized UserPromptSubmit",
        await observe(script, oversized, delivery),
        forbidden,
      );
      // The private text is past the point where the filter stops reading.
      const late = JSON.stringify({
        ...fields,
        prompt: ".".repeat(sizeLimit) + `${privateText}\n`.repeat(40_000),
      });
      const observed = await observe(script, late, delivery);
      expectPrivate("late text in an oversized prompt", observed, forbidden);
      expect(observed.bytes["helper input"][0]).toHaveLength(0);
    },
  );

  it("delivers installed tool telemetry on a host without the fixed system tools", async () => {
    const root = runtimeRoot();
    try {
      const elsewhere = join(root.dir, "shim.sh");
      const moved = readFileSync(script, "utf8").replace(
        /\/(?:usr\/)?bin\/(?=cat|find)/g,
        "/missing/",
      );
      writeFileSync(elsewhere, moved, { flag: "wx", mode: 0o700 });
      const { run, spool } = await observe(
        elsewhere,
        JSON.stringify(hookPayload(577)),
        "engine offline",
        "--tool",
      );
      expect(run.code).toBe(0);
      expect(spool).toHaveLength(1);
    } finally {
      root.remove();
    }
  });

  it.each(deliveries)("still delivers ordinary tool telemetry when %s", async (delivery) => {
    const tool = hookPayload(577);
    const { run, received, spool } = await observe(
      script,
      JSON.stringify(tool),
      delivery,
      "--tool",
    );
    expect(run.code).toBe(0);
    expect(run.stdout.length).toBe(0);
    expect(received).toHaveLength(delivery === "engine offline" ? 0 : 1);
    expect(spool).toHaveLength(delivery === "accepted" ? 0 : 1);
    if (received[0]) {
      expect(received[0]).toMatchObject({
        method: "POST",
        url: `/v1/sources/${source}/hooks`,
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      expect(JSON.parse(received[0].body)).toMatchObject({
        payload: tool,
        sourceEventId: expect.stringMatching(UUID),
      });
    }
    if (spool[0]) {
      const line = JSON.parse(spool[0].toString("utf8"));
      expect(line).toMatchObject({ payload: tool, sourceEventId: expect.stringMatching(UUID) });
      if (received[0]) expect(line.sourceEventId).toBe(JSON.parse(received[0].body).sourceEventId);
    }
  });
});

describe("Claude Code legacy helper notifications", () => {
  it.each(["nested", "parallel"])("keeps %s helper notification text private", async (fixture) => {
    const dir = new URL("../../../../fixtures/claude-code/subagent/", import.meta.url);
    const prompts = readFileSync(new URL(`${fixture}.jsonl`, dir), "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => (JSON.parse(line) as { input: { prompt?: string } }).input.prompt)
      .filter((prompt): prompt is string => prompt?.startsWith("<task-notification>") ?? false);
    expect(prompts.length).toBeGreaterThan(0);
    for (const prompt of prompts) {
      const summary = /<summary>([^\n<]+)<\/summary>/.exec(prompt)?.[1];
      const resultLine = /<result>([^\n<]+)/.exec(prompt)?.[1];
      if (!summary || !resultLine)
        throw new Error(`Missing helper summary or result in ${fixture}`);
      const content = new Set(
        [summary, resultLine].flatMap((line) => [line, JSON.stringify(line).slice(1, -1)]),
      );
      const input = JSON.stringify({
        ...routing,
        hook_event_name: "UserPromptSubmit",
        prompt: ` \t${prompt}`,
      });
      expectPrivate(fixture, await observe(SHIM, input, "accepted"), [
        "<task-notification>",
        "<summary>",
        "<result>",
        ...content,
      ]);
    }
  });
});
