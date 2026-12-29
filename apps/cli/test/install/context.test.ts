import { execFile, spawnSync } from "node:child_process";
import {
  chmodSync,
  chownSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { maskMarker, redactText } from "@taskville/adapters/redact";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildContextFilter } from "../../../../scripts/release/src/context-filter.ts";
import { hookPayload, runtimeRoot, startServer, TOKEN, UUID } from "../shim/harness.ts";
import {
  expectedTelemetryMode,
  expectedTelemetryPath,
  json,
  read,
  type Sandbox,
  sandbox,
  tv,
} from "./helpers.ts";

const credential = ["sk", "-ant-", "synthetic-context-test-1234".repeat(6)].join("");
const later = "private-synthetic-second-line";
const pairedValue = "synthetic-quiet-thing";
const multilinePair = `{"value":"${pairedValue}",\n"name":"DB_PASSWORD"}`;
const routing = { session_id: "aa1e09bd-f3c6-4ffd-b7ef-ea0ef1e1698e", cwd: "/synthetic/project" };
const prompt = (text: string) => ({
  ...routing,
  hook_event_name: "UserPromptSubmit",
  prompt: text,
});
const title = (text: string) => ({
  ...routing,
  hook_event_name: "SessionStart",
  session_title: text,
});
const sizeLimit = 5 * 1024 * 1024 - 1024;

type Handler = { type: string; command?: string; async?: boolean };
type Group = { hooks: Handler[] };
type Settings = { hooks: Record<string, Group[]> };

// Snapshot the disposable hook's files before allowing rm to remove them.
const observeRemoval = `#!/bin/sh
for target do
  case "$target" in
    "$TASKVILLE_HOME"/spool/*|"$TMPDIR"/*)
      if [ -f "$target" ]; then
        cat "$target" >>"$M1109_CAPTURE"
      elif [ -d "$target" ]; then
        find "$target" -type f -exec cat {} + >>"$M1109_CAPTURE"
      fi
      ;;
  esac
done
PATH="$M1109_REAL_PATH"
exec rm "$@"
`;

function runHook(
  box: Sandbox,
  command: string,
  input: string,
  env: Record<string, string>,
  keepStdinOpen = false,
) {
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    const child = execFile(
      "/bin/sh",
      ["-c", command],
      { cwd: box.home, env, timeout: 4000, maxBuffer: sizeLimit + 2048 },
      (error, stdout, stderr) => {
        child.stdin?.destroy();
        if (error) reject(error);
        else resolve({ stdout, stderr });
      },
    );
    child.stdin?.on("error", () => {});
    if (keepStdinOpen) child.stdin?.write(input);
    else child.stdin?.end(input);
  });
}

function spool(box: Sandbox): string[] {
  const dir = join(box.tv, "spool");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) => read(join(dir, name)).trimEnd().split("\n"));
}

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile())
    .map((file) => read(join(file.parentPath, file.name)));
}

function copyTestRuntime(dir: string): string {
  const runtime = join(dir, "selected-node");
  copyFileSync(process.execPath, runtime, constants.COPYFILE_FICLONE);
  if (process.platform === "darwin") {
    // Homebrew Node can load libnode from an rpath relative to the executable.
    const library = `libnode.${process.versions.modules}.dylib`;
    const bundled = join(dirname(dirname(process.execPath)), "lib", library);
    if (existsSync(bundled)) symlinkSync(bundled, join(dirname(runtime), library));
  }
  return realpathSync(runtime);
}

function expectRouting(body: string[], hook: string, cwd: "present" | "absent" = "present") {
  expect(body).toHaveLength(1);
  const envelope = JSON.parse(body[0] ?? "") as { payload: Record<string, unknown> };
  if (cwd === "present") {
    expect(envelope.payload).toMatchObject({ ...routing, hook_event_name: hook });
  } else {
    expect(envelope.payload).toMatchObject({
      session_id: routing.session_id,
      hook_event_name: hook,
    });
    expect(envelope.payload).not.toHaveProperty("cwd");
  }
  expect.soft(envelope.payload).not.toHaveProperty("prompt");
  expect.soft(envelope.payload).not.toHaveProperty("session_title");
  return envelope.payload;
}

it("ships the context filter built from its current source", async () => {
  // If this fails, run `node scripts/release/src/context-filter.ts` and commit the result.
  const shipped = readFileSync(new URL("../../hooks/context-filter.mjs", import.meta.url), "utf8");
  expect(shipped === (await buildContextFilter()), "the committed filter is current").toBe(true);
});

/** These run the installed shell commands; on Windows the hooks are one Node program. */
const noShell = { skip: process.platform === "win32" };

describe.each(["claude-code", "codex"] as const)(
  "%s installed context hooks",
  noShell,
  (source) => {
    let box: Sandbox;
    let server: Awaited<ReturnType<typeof startServer>>;
    let settings: string;
    let hookDir: string;
    let env: Record<string, string>;
    let nodeProbe: string;
    let captured: string;
    let tmp: string;
    let runtimes: ReturnType<typeof runtimeRoot> | undefined;

    beforeEach(async () => {
      box = sandbox("taskville-install-context-");
      server = await startServer();
      settings =
        source === "claude-code" ? box.projectSettings : join(box.project, ".codex/hooks.json");
      hookDir = dirname(box.shim);
      const bin = join(box.root, "hook-bin");
      tmp = join(box.root, "hook-tmp");
      nodeProbe = join(box.root, "path-node-was-run");
      captured = join(box.root, "before-removal");
      for (const dir of [bin, tmp, box.tv]) mkdirSync(dir, { mode: 0o700 });
      writeFileSync(
        join(box.tv, "engine.json"),
        JSON.stringify({
          url: server.url,
          pid: process.pid,
          startedAt: new Date().toISOString(),
          keyListener: false,
        }),
        { mode: 0o600 },
      );
      writeFileSync(join(box.tv, "token"), `${TOKEN}\n`, { mode: 0o600 });
      writeFileSync(join(bin, "node"), '#!/bin/sh\n: >"$NODE_PROBE"\nexit 127\n', { mode: 0o755 });
      writeFileSync(join(bin, "rm"), observeRemoval, { mode: 0o755 });
      writeFileSync(captured, "");
      writeFileSync(join(box.home, "context-filter.mjs"), "process.exit(91);\n");
      env = {
        HOME: box.home,
        TMPDIR: tmp,
        PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        NODE_PROBE: nodeProbe,
        NODE_OPTIONS: `--require=${join(box.root, "absent-loader.cjs")}`,
        M1109_CAPTURE: captured,
        M1109_REAL_PATH: process.env.PATH ?? "/usr/bin:/bin",
      };
    });

    afterEach(async () => {
      await server.close();
      box.remove();
      runtimes?.remove();
      runtimes = undefined;
    });

    const install = (...args: string[]) =>
      tv(box, ["install", source, "--scope", "project", "--url", server.url, ...args]);

    const runtimeDir = () => {
      runtimes ??= runtimeRoot();
      return runtimes.dir;
    };

    const legacyShim = () => join(hookDir, `taskville-${source}-shim.sh`);
    const commandFor = (shim: string) =>
      `TASKVILLE_HOME='${box.tv}' TASKVILLE_URL='${server.url}' '${shim}'`;

    function installedCommand(event: string) {
      const handlers = (json(settings) as Settings).hooks[event]?.flatMap((group) => group.hooks);
      expect(handlers).toHaveLength(1);
      const command = handlers?.[0]?.command;
      if (typeof command !== "string") throw new Error(`No installed command for ${event}`);
      return command;
    }

    async function emit(
      event: string,
      input: string | Record<string, unknown>,
      options: { command?: string; keepStdinOpen?: boolean } = {},
    ) {
      const before = server.received.length;
      const foreign = server.foreign.length;
      const beforeSpool = spool(box).length;
      writeFileSync(captured, "");
      const started = performance.now();
      const run = await runHook(
        box,
        options.command ?? installedCommand(event),
        typeof input === "string" ? input : JSON.stringify(input),
        env,
        options.keepStdinOpen,
      );
      const elapsed = performance.now() - started;
      const received = [
        ...server.received.slice(before),
        ...server.foreign.slice(foreign).filter((request) => request.method === "POST"),
      ];
      for (const request of received) {
        expect(request).toMatchObject({
          method: "POST",
          url: `/v1/sources/${source}/hooks`,
          headers: { authorization: `Bearer ${TOKEN}` },
        });
      }
      const bodies = received.map((request) => request.body);
      const records = spool(box).slice(beforeSpool);
      const removedFiles = read(captured);
      const visible = [
        run.stdout,
        run.stderr,
        removedFiles,
        ...filesUnder(tmp),
        ...bodies,
        ...filesUnder(join(box.tv, "spool")),
      ];
      return { ...run, elapsed, bodies, records, removedFiles, visible };
    }

    function expectNoPrivateBytes(visible: string[], markers = ["sk-ant-", later]) {
      const leaked = markers.filter((marker) => visible.some((text) => text.includes(marker)));
      expect.soft(leaked).toEqual([]);
    }

    function expectContextSkip(
      observed: Awaited<ReturnType<typeof emit>>,
      label: string,
      markers?: string[],
    ) {
      // emit rejects if the shim fails to exit successfully.
      expect.soft(observed.stdout, label).toBe("");
      expect.soft(observed.stderr, label).toBe("Taskville: context hook skipped.\n");
      expect.soft(observed.bodies, label).toEqual([]);
      expect.soft(observed.records, label).toEqual([]);
      expectNoPrivateBytes(observed.visible, markers);
    }

    function expectDelivery(
      result: Awaited<ReturnType<typeof emit>>,
      event: string,
      status: number | "response lost",
      cwd?: "present" | "absent",
    ) {
      const payload = expectRouting(result.bodies, event, cwd);
      const posted = JSON.parse(result.bodies[0] ?? "");
      expect(posted.sourceEventId).toMatch(UUID);
      if (status === 503 || status === "response lost") {
        expect(result.records).toHaveLength(1);
        expect(JSON.parse(result.records[0] ?? "")).toEqual({
          ...posted,
          spooledAt: expect.any(String),
        });
      } else {
        expect(result.records).toEqual([]);
      }
      return payload;
    }

    it.each([202, 503])(
      "keeps the same masked prompt and title across HTTP %i delivery",
      async (status) => {
        expect((await install("--prompt-line", "--yes")).code).toBe(0);
        server.setMode({ kind: "status", status });
        const mask = maskMarker("anthropic-key");
        const submitted = await emit("UserPromptSubmit", prompt(`Inspect ${credential}\n${later}`));
        expect(expectDelivery(submitted, "UserPromptSubmit", status).promptLine).toBe(
          `Inspect ${mask}`,
        );
        expect(submitted.removedFiles).toContain(`Inspect ${mask}`);
        expectNoPrivateBytes(submitted.visible);
        const started = await emit("SessionStart", title(`Review ${credential}\r\n${later}`));
        expect(expectDelivery(started, "SessionStart", status).title).toBe(`Review ${mask}`);
        expect(started.removedFiles).toContain(`Review ${mask}`);
        expectNoPrivateBytes(started.visible);
        expect(existsSync(nodeProbe)).toBe(false);
      },
    );

    it.each(["engine offline", "response lost"] as const)(
      "spools masked prompt and title when %s",
      async (delivery) => {
        const installed = await install("--prompt-line", "--yes");
        expect(installed.code, installed.stderr).toBe(0);
        if (delivery === "engine offline") rmSync(join(box.tv, "engine.json"));
        else server.setMode({ kind: "drop" });

        const mask = maskMarker("anthropic-key");
        for (const [event, input, expected] of [
          [
            "UserPromptSubmit",
            prompt(`Inspect ${credential}\n${later}`),
            { promptLine: `Inspect ${mask}` },
          ],
          ["SessionStart", title(`Review ${credential}\r\n${later}`), { title: `Review ${mask}` }],
        ] as const) {
          const observed = await emit(event, input);
          if (delivery === "response lost") {
            expectDelivery(observed, event, delivery);
          } else {
            expect(observed.bodies).toEqual([]);
          }
          expect(expectRouting(observed.records, event)).toEqual({
            ...routing,
            hook_event_name: event,
            ...expected,
          });
          expect(JSON.parse(observed.records[0] ?? "")).toMatchObject({
            sourceEventId: expect.stringMatching(UUID),
            spooledAt: expect.any(String),
          });
          expect(observed.removedFiles).toContain(mask);
          expectNoPrivateBytes(observed.visible);
        }
      },
    );

    it.each([
      { optIn: false, status: 202 },
      { optIn: false, status: 503 },
      { optIn: true, status: 202 },
      { optIn: true, status: 503 },
    ])(
      "keeps registered context hooks working after an older scope replaces its shim (opt-in $optIn, HTTP $status)",
      async ({ optIn, status }) => {
        const result = await install("--yes", ...(optIn ? ["--prompt-line"] : []));
        expect(result.code, result.stderr).toBe(0);
        const oldShim = legacyShim();
        const legacy = commandFor(oldShim);
        expect(existsSync(oldShim)).toBe(true);
        expect(installedCommand("PostToolUse")).toBe(`${legacy} --tool`);

        // Model an older install in another project replacing its usual shared shim.
        const sentinel = "synthetic older scope shim";
        const replacement = join(box.root, "older-scope-shim");
        writeFileSync(replacement, `#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' '${sentinel}'\n`, {
          flag: "wx",
          mode: 0o700,
        });
        renameSync(replacement, oldShim);
        for (const command of [legacy, installedCommand("PostToolUse")]) {
          const control = await emit("PostToolUse", hookPayload(577), { command });
          expect(control.stdout.trim()).toBe(sentinel);
          expect(control.bodies).toEqual([]);
          expect(control.records).toEqual([]);
        }

        server.setMode({ kind: "status", status });
        const mask = maskMarker("anthropic-key");
        const humanLine = "Synthetic human line";
        for (const [event, input, projection] of [
          [
            "UserPromptSubmit",
            prompt(`${humanLine} ${credential}\n${later}`),
            optIn ? { promptLine: `${humanLine} ${mask}` } : {},
          ],
          ["SessionStart", title(`Review ${credential}\r\n${later}`), { title: `Review ${mask}` }],
        ] as const) {
          const target = expectedTelemetryPath(event, oldShim);
          expect
            .soft(installedCommand(event))
            .toBe(commandFor(target) + expectedTelemetryMode(event, target, optIn));
          const observed = await emit(event, input);
          expectNoPrivateBytes(observed.visible, [
            sentinel,
            "sk-ant-",
            later,
            ...(!optIn ? [humanLine] : []),
          ]);
          expect.soft(observed.bodies, event).toHaveLength(1);
          expect.soft(observed.records, event).toHaveLength(status === 503 ? 1 : 0);
          if (observed.bodies.length === 1) {
            expect(expectDelivery(observed, event, status)).toEqual({
              ...routing,
              hook_event_name: event,
              ...projection,
            });
          }
        }
      },
    );

    it.each([202, 503])(
      "masks a value whose sensitive field name is on line two under HTTP %i",
      async (status) => {
        expect((await install("--prompt-line", "--yes")).code).toBe(0);
        server.setMode({ kind: "status", status });
        for (const [event, key, input] of [
          ["UserPromptSubmit", "promptLine", prompt(multilinePair)],
          ["SessionStart", "title", title(multilinePair)],
        ] as const) {
          const observed = await emit(event, input);
          const excerpt = expectDelivery(observed, event, status)[key];
          expect.soft(typeof excerpt === "string" ? excerpt : "").not.toContain(pairedValue);
          expectNoPrivateBytes(observed.visible, [pairedValue, "DB_PASSWORD"]);
        }
      },
    );

    it.each([
      ["vertical tab", "\u000b"],
      ["form feed", "\u000c"],
    ] as const)(
      "treats %s as the first physical line boundary in prompts and titles",
      async (_name, separator) => {
        const installed = await install("--prompt-line", "--yes");
        expect(installed.code, installed.stderr).toBe(0);
        for (const [event, key, input] of [
          ["UserPromptSubmit", "promptLine", prompt],
          ["SessionStart", "title", title],
        ] as const) {
          const nonblank = await emit(event, input(`Public${separator} ${later}`));
          expect.soft(expectRouting(nonblank.bodies, event)[key], event).toBe("Public");
          expectNoPrivateBytes(nonblank.visible);

          const blank = await emit(event, input(` \t${separator} ${later}`));
          expect.soft(expectRouting(blank.bodies, event), event).not.toHaveProperty(key);
          expectNoPrivateBytes(blank.visible);
        }
      },
    );

    it.each([
      { optIn: false, status: 202 },
      { optIn: false, status: 503 },
      { optIn: true, status: 202 },
      { optIn: true, status: 503 },
    ])(
      "drops context with a credential-bearing cwd (opt-in $optIn, HTTP $status)",
      async ({ optIn, status }) => {
        const installed = await install("--yes", ...(optIn ? ["--prompt-line"] : []));
        expect(installed.code, installed.stderr).toBe(0);
        server.setMode({ kind: "status", status });
        const privateCwd = `/synthetic/workspaces/${credential}/project`;
        expect(redactText(privateCwd).spans.length).toBeGreaterThan(0);

        for (const [event, input] of [
          ["UserPromptSubmit", prompt("Normal submission")],
          ["SessionStart", title("Normal title")],
        ] as const) {
          for (const [mode, command] of [
            ["registered", installedCommand(event)],
            ["legacy", commandFor(legacyShim())],
          ] as const) {
            const normal = await emit(event, input, { command });
            expectDelivery(normal, event, status);

            const unsafe = await emit(event, { ...input, cwd: privateCwd }, { command });
            const label = `${mode} ${event}`;
            expect.soft(unsafe.bodies, label).toEqual([]);
            expect.soft(unsafe.records, label).toEqual([]);
            expectNoPrivateBytes(unsafe.visible);
          }
        }
      },
    );

    it.each([false, true])(
      "previews the local retry spool and retention on a supported engine (opt-in %s)",
      async (optIn) => {
        const preview = await install("--dry-run", ...(optIn ? ["--prompt-line"] : []));
        expect(preview.code, preview.stderr).toBe(0);
        const lines = preview.stdout.split("\n");
        expect
          .soft(
            lines.some(
              (line) =>
                /\blocal\b/i.test(line) &&
                /\bspool\b/i.test(line) &&
                /\b(?:retry|retries|retried|offline|fail(?:s|ed|ure)?)\b/i.test(line),
            ),
            "preview should describe the local retry spool",
          )
          .toBe(true);
        expect
          .soft(
            lines.some(
              (line) =>
                /\bengine\b/i.test(line) &&
                /\b(?:support\w*|compatible)\b/i.test(line) &&
                /\bevents?\b/i.test(line) &&
                /\b(?:retain\w*|kept|lifetime|as long)\b/i.test(line),
            ),
            "preview should describe event retention on a supported engine",
          )
          .toBe(true);
        expect(existsSync(settings)).toBe(false);
        expect(existsSync(hookDir)).toBe(false);
      },
    );

    it.each([202, 503])(
      "drops context with an unsafe absolute cwd rather than losing its route under HTTP %i",
      async (status) => {
        const installed = await install("--prompt-line", "--yes");
        expect(installed.code, installed.stderr).toBe(0);
        server.setMode({ kind: "status", status });
        const pathMarker = "synthetic-route-child";

        for (const [event, input] of [
          ["UserPromptSubmit", prompt("Normal submission")],
          ["SessionStart", title("Normal title")],
        ] as const) {
          for (const [mode, command] of [
            ["registered", installedCommand(event)],
            ["legacy", commandFor(legacyShim())],
          ] as const) {
            const normal = await emit(event, input, { command });
            expectDelivery(normal, event, status);
            const absent = await emit(event, { ...input, cwd: undefined }, { command });
            expectDelivery(absent, event, status, "absent");

            for (const [name, control] of [
              ["line separator", "\u2028"],
              ["next line", "\u0085"],
              ["bidirectional override", "\u202e"],
            ]) {
              const unsafeCwd = `${routing.cwd}/${control}${pathMarker}`;
              const unsafe = await emit(event, { ...input, cwd: unsafeCwd }, { command });
              const label = `${mode} ${event} with ${name} in cwd`;
              expect.soft(unsafe.bodies, label).toEqual([]);
              expect.soft(unsafe.records, label).toEqual([]);
              expectNoPrivateBytes(unsafe.visible, [pathMarker]);
            }
          }
        }
      },
    );

    it.each([
      ["UserPromptSubmit", prompt],
      ["SessionStart", title],
    ] as const)(
      "reports a content-free skip for unsafe %s projection",
      async (event, makeInput) => {
        const installed = await install("--prompt-line", "--yes");
        expect(installed.code, installed.stderr).toBe(0);
        const input = makeInput(`${credential}\n${later}`);
        const routeMarker = "private-unsafe-route";
        const duplicate =
          JSON.stringify(input).slice(0, -1) +
          ',"\\u0073ession_id":' +
          JSON.stringify(routing.session_id) +
          "}";
        for (const [mode, command] of [
          ["registered", installedCommand(event)],
          ["legacy", commandFor(legacyShim())],
        ] as const) {
          for (const [reason, unsafe] of [
            ["unsafe cwd", { ...input, cwd: `${routing.cwd}/\u2028${routeMarker}` }],
            ["invalid session ID", { ...input, session_id: "bad:id" }],
            ["duplicate session ID key", duplicate],
          ] as const) {
            expectContextSkip(
              await emit(event, unsafe, { command }),
              `${mode} ${event}: ${reason}`,
              ["sk-ant-", later, routeMarker, "bad:id"],
            );
          }
        }
      },
    );

    it.each(["accepted", "engine offline"] as const)(
      "skips cwd with a credential-shaped path component when %s",
      async (delivery) => {
        const installed = await install("--prompt-line", "--yes");
        expect(installed.code, installed.stderr).toBe(0);
        if (delivery === "engine offline") rmSync(join(box.tv, "engine.json"));
        const component = ["AKIA", "1234567890ABCDEF"].join("");
        const cwd = `/synthetic/${component}/test`;
        expect(redactText(component).spans.length).toBeGreaterThan(0);

        for (const [event, input] of [
          ["UserPromptSubmit", prompt(`${credential}\n${later}`)],
          ["SessionStart", title(`${credential}\n${later}`)],
        ] as const) {
          for (const [mode, command] of [
            ["registered", installedCommand(event)],
            ["legacy", commandFor(legacyShim())],
          ] as const) {
            const observed = await emit(event, { ...input, cwd }, { command });
            expectContextSkip(observed, `${mode} ${event}`, [component, "sk-ant-", later]);
          }
        }
      },
    );

    describe.each(["accepted", "engine offline"] as const)(
      "context boundaries when %s",
      (delivery) => {
        const offline = delivery === "engine offline";

        beforeEach(async () => {
          const installed = await install("--prompt-line", "--yes");
          expect(installed.code, installed.stderr).toBe(0);
          if (offline) rmSync(join(box.tv, "engine.json"));
        });

        function delivered(observed: Awaited<ReturnType<typeof emit>>, event: string) {
          expect(observed.bodies).toHaveLength(offline ? 0 : 1);
          expect(observed.records).toHaveLength(offline ? 1 : 0);
          return expectRouting(offline ? observed.records : observed.bodies, event);
        }

        it("protects a first-line value named after U+0085", async () => {
          const pair = `{"value":"${pairedValue}","name":\u0085"DB_PASSWORD"}`;
          for (const input of [prompt(pair), title(pair)]) {
            const observed = await emit(input.hook_event_name, input);
            delivered(observed, input.hook_event_name);
            expectNoPrivateBytes(observed.visible, [pairedValue, "DB_PASSWORD"]);
          }
        });

        it("protects chained password commands in delivered excerpts", async () => {
          for (const [makeInput, key, command, markers] of [
            [
              prompt,
              "promptLine",
              "sshpass -p first123 mysql -phunter42",
              ["first123", "hunter42"],
            ],
            [
              title,
              "title",
              "sshpass -p sample123 mysqldump -pexample42",
              ["sample123", "example42"],
            ],
            [prompt, "promptLine", 'sshpass -e "mysql" -pquoted42', ["quoted42"]],
            [
              title,
              "title",
              "sshpass -p path123 '/opt/bin/mysqldump' -pbackup42",
              ["path123", "backup42"],
            ],
          ] as const) {
            const input = makeInput(`Review ${command}\n${later}`);
            const observed = await emit(input.hook_event_name, input);
            const payload = delivered(observed, input.hook_event_name);
            expect.soft(payload).not.toHaveProperty(key);
            expectNoPrivateBytes(observed.visible, [...markers, later]);
          }
        });

        it("protects a quoted password flag in delivered excerpts", async () => {
          for (const [makeInput, key, command, secret] of [
            [prompt, "promptLine", 'sshpass -e "mysql" "-pquoted42"', "quoted42"],
            [title, "title", "sshpass -e '/opt/bin/mysqldump' '-pdump42'", "dump42"],
          ] as const) {
            const input = makeInput(`Review ${command}\n${later}`);
            const observed = await emit(input.hook_event_name, input);
            const payload = delivered(observed, input.hook_event_name);
            expect.soft(payload).not.toHaveProperty(key);
            expectNoPrivateBytes(observed.visible, [secret, later]);
          }
        });

        it("protects excerpts with a zero-width character in a sensitive assignment", async () => {
          for (const [event, makeInput, secret] of [
            ["UserPromptSubmit", prompt, "synthetic-prompt-value"],
            ["SessionStart", title, "synthetic-title-value"],
          ] as const) {
            expect(redactText(`DB_PASSWORD=${secret}`).text).not.toContain(secret);
            const observed = await emit(event, makeInput(`DB_PASSWORD\u200b=${secret}\n${later}`));
            delivered(observed, event);
            expectNoPrivateBytes(observed.visible, [secret, later]);
          }
        });

        it("skips a cwd with a zero-width character in a sensitive assignment", async () => {
          const secret = "synthetic-cwd-value";
          expect(redactText(`DB_PASSWORD=${secret}`).text).not.toContain(secret);
          const cwd = `/synthetic/DB_PASSWORD\u200b=${secret}/project`;

          for (const [event, input] of [
            ["UserPromptSubmit", prompt(`${credential}\n${later}`)],
            ["SessionStart", title(`${credential}\n${later}`)],
          ] as const) {
            for (const [mode, command] of [
              ["registered", installedCommand(event)],
              ["legacy", commandFor(legacyShim())],
            ] as const) {
              const observed = await emit(event, { ...input, cwd }, { command });
              expectContextSkip(observed, `${mode} ${event}`, [secret, "sk-ant-", later]);
            }
          }
        });

        it("protects Bearer credentials in delivered excerpts", async () => {
          const promptToken = "abcdefghijklmnop";
          const titleToken = "synthetic-token-123456";
          const head = "synthetic-mixed";
          const tail = "-654321";
          for (const [input, markers] of [
            [prompt(`Bearer\u200b${promptToken}\n${later}`), [promptToken]],
            [title(`Authorization: Bearer\u00a0${titleToken}\n${later}`), [titleToken]],
            [prompt(`Bearer\u200b${head}\u2060${tail}\n${later}`), [head, tail]],
          ] as const) {
            const observed = await emit(input.hook_event_name, input);
            delivered(observed, input.hook_event_name);
            expectNoPrivateBytes(observed.visible, [...markers, later]);
          }
        });

        it("skips a cwd with Bearer credentials", async () => {
          const secret = "synthetic-path-token-123456";
          expect(redactText(`Bearer ${secret}`).text).not.toContain(secret);
          for (const [input, separator] of [
            [prompt(`${credential}\n${later}`), "\u200b"],
            [title(`${credential}\n${later}`), "\u00a0"],
          ] as const) {
            const event = input.hook_event_name;
            const cwd = `/synthetic/Bearer${separator}${secret}/project`;
            for (const [mode, command] of [
              ["registered", installedCommand(event)],
              ["legacy", commandFor(legacyShim())],
            ] as const) {
              const observed = await emit(event, { ...input, cwd }, { command });
              expectContextSkip(observed, `${mode} ${event}`, [secret, "sk-ant-", later]);
            }
          }
        });

        it("preserves helper routing without optional context", async () => {
          const agentId = "valid-helper-id";
          for (const [event, makeInput, firstLine] of [
            ["UserPromptSubmit", prompt, "Synthetic helper prompt"],
            ["SessionStart", title, "Synthetic helper title"],
          ] as const) {
            const input = { ...makeInput(`${firstLine}\n${later}`), agent_id: agentId };
            for (const [mode, command] of [
              ["legacy", commandFor(legacyShim())],
              ["registered", installedCommand(event)],
            ] as const) {
              const observed = await emit(event, input, { command });
              const payload = delivered(observed, event);
              expect.soft(payload, `${mode} ${event}`).toMatchObject({ agent_id: agentId });
              expect.soft(payload, `${mode} ${event}`).not.toHaveProperty("promptLine");
              expect.soft(payload, `${mode} ${event}`).not.toHaveProperty("title");
              expectNoPrivateBytes(observed.visible, [firstLine, later]);
            }
          }
        });
      },
    );

    it("previews without writes and defaults to routing-only human submissions", async () => {
      const preview = await install("--dry-run");
      expect(preview.code, preview.stderr).toBe(0);
      expect(preview.stdout).toContain(settings);
      expect(existsSync(settings)).toBe(false);
      expect(existsSync(hookDir)).toBe(false);

      const installed = await install("--yes");
      expect(installed.code, installed.stderr).toBe(0);
      const subject = "Synthetic private human line";
      const { bodies } = await emit("UserPromptSubmit", prompt(`${subject}\n${later}`));
      expect(expectRouting(bodies, "UserPromptSubmit")).not.toHaveProperty("promptLine");
      expect.soft(bodies[0]).not.toContain(subject);
      expect.soft(bodies[0]).not.toContain(later);

      const named = await emit("SessionStart", title(`Review station ${credential}\r${later}`));
      const payload = expectRouting(named.bodies, "SessionStart");
      expect(payload).not.toHaveProperty("promptLine");
      expect.soft(payload.title).toBe(`Review station ${maskMarker("anthropic-key")}`);
      expect.soft(named.bodies[0]).not.toContain(credential);
      expect.soft(named.bodies[0]).not.toContain(later);
    });

    it("previews explicit opt-in, sends masked excerpts, and opts out again on reinstall", async () => {
      const preview = await install("--prompt-line", "--dry-run");
      expect(preview.code, preview.stderr).toBe(0);
      expect(preview.stdout).toMatch(/prompt[- ]line/i);
      expect(preview.stdout).toMatch(/\blocal\b/i);
      expect(preview.stdout).toMatch(/retain|retention|remain|kept|as long/i);
      const instructions = preview.stdout.split("\n").filter((line) => !/^[+-]/.test(line));
      const disabling = instructions.find(
        (line) =>
          /\b(?:reinstall|disable|stop|turn off)\b/i.test(line) &&
          /--prompt-line|prompt[- ](?:lines?|capture)/i.test(line),
      );
      expect
        .soft(disabling, "turning off prompt capture applies to the updated scope")
        .toMatch(
          /\b(?:same|this|current|selected|chosen|that|affected|own) scope\b|\bscope (?:being )?(?:reinstalled|updated|changed)\b/i,
        );
      expect
        .soft(
          instructions.some(
            (line) =>
              /\b(?:other|another)\b/i.test(line) &&
              /\b(?:scopes?|registrations?|hooks?|installs?|installations?)\b/i.test(line) &&
              /\b(?:can|may|still|continue|keep)\b/i.test(line) &&
              /\b(?:captur\w*|record\w*|collect\w*)\b/i.test(line),
          ),
          "the preview should warn that other installations can continue capturing prompts",
        )
        .toBe(true);
      expect(existsSync(settings)).toBe(false);
      expect(existsSync(hookDir)).toBe(false);

      const installed = await install("--prompt-line", "--yes");
      expect(installed.code, installed.stderr).toBe(0);
      const first = `Inspect \u202e${credential} checkpoint ${"🌱".repeat(96)}`;
      const optedIn = await emit("UserPromptSubmit", {
        ...prompt(`${first}\u2028${later}`),
        title: "fabricated title",
      });
      const payload = expectRouting(optedIn.bodies, "UserPromptSubmit");
      expect(payload).not.toHaveProperty("title");
      const line = String(payload.promptLine);
      expect(line).toContain("checkpoint");
      expect(line).toMatch(/…$/u);
      expect([...line].length).toBeLessThanOrEqual(96);
      expect(line).not.toContain("\u202e");
      expect(optedIn.bodies[0]).not.toContain(credential);
      expect(optedIn.bodies[0]).not.toContain(later);

      const blank = await emit("UserPromptSubmit", prompt(` \t\r\n${later}`));
      expect(expectRouting(blank.bodies, "UserPromptSubmit")).not.toHaveProperty("promptLine");
      expect(blank.bodies[0]).not.toContain(later);
      expect(existsSync(nodeProbe)).toBe(false);

      const reinstalled = await install("--yes");
      expect(reinstalled.code, reinstalled.stderr).toBe(0);
      const optedOut = await emit("UserPromptSubmit", prompt("Opt-in has been removed"));
      expect(expectRouting(optedOut.bodies, "UserPromptSubmit")).not.toHaveProperty("promptLine");
      expect(optedOut.bodies[0]).not.toContain("Opt-in has been removed");
    });

    it("replaces the old owned command and uninstalls mixed generations without removing an edit", async () => {
      const shim = legacyShim();
      const legacy: Handler = {
        type: "command",
        command: commandFor(shim),
        async: true,
      };
      const edited: Handler = { ...legacy, command: `${legacy.command} # my edited hook` };
      const original = { hooks: { UserPromptSubmit: [{ hooks: [legacy, edited] }] } };
      mkdirSync(dirname(settings));
      writeFileSync(settings, JSON.stringify(original));

      const installed = await install("--prompt-line", "--yes");
      expect(installed.code, installed.stderr).toBe(0);
      const current = json(settings) as Settings;
      const groups = current.hooks.UserPromptSubmit ?? [];
      const handlers = groups.flatMap((group) => group.hooks);
      expect(handlers).toHaveLength(2);
      expect(handlers).toContainEqual(edited);
      expect(handlers).not.toContainEqual(legacy);
      const target = expectedTelemetryPath("UserPromptSubmit", shim);
      const command = commandFor(target) + expectedTelemetryMode("UserPromptSubmit", target, true);
      expect(handlers).toContainEqual({ ...legacy, command });
      const editedNew = { ...legacy, command: `${command} # my edited context hook` };
      groups.push({ hooks: [editedNew] });
      groups.push({ hooks: [legacy] });
      writeFileSync(settings, JSON.stringify(current));

      const removed = await tv(box, ["uninstall", source, "--scope", "project", "--yes"]);
      expect(removed.code, removed.stderr).toBe(0);
      expect(json(settings)).toEqual({
        hooks: { UserPromptSubmit: [{ hooks: [edited] }, { hooks: [editedNew] }] },
      });
    });

    it("fails closed on malformed and oversized context when the POST fails", async () => {
      const installed = await install("--yes");
      expect(installed.code, installed.stderr).toBe(0);
      server.setMode({ kind: "status", status: 503 });
      const malformed = await emit(
        "UserPromptSubmit",
        JSON.stringify(prompt(credential)).slice(0, -1),
      );
      expect.soft(malformed.bodies).toEqual([]);
      expect.soft(spool(box)).toEqual([]);
      expectNoPrivateBytes(malformed.visible);

      const escapedDuplicate =
        JSON.stringify(prompt(credential)).slice(0, -1) +
        ',"\\u0070rompt":' +
        JSON.stringify(later) +
        "}";
      const duplicate = await emit("UserPromptSubmit", escapedDuplicate);
      expect.soft(duplicate.bodies).toEqual([]);
      expect.soft(duplicate.records).toEqual([]);
      expectNoPrivateBytes(duplicate.visible);

      const firstSpoolLength = spool(box).length;
      const oversized = await emit("UserPromptSubmit", prompt(credential + ".".repeat(sizeLimit)));
      const records = spool(box).slice(firstSpoolLength);
      expect(records).toHaveLength(1);
      const line = JSON.parse(records[0] ?? "");
      expect(line).toMatchObject({ payload: null, payloadBytesAtLeast: expect.any(Number) });
      expect(line.payloadBytesAtLeast).toBeGreaterThan(sizeLimit);
      expectNoPrivateBytes(oversized.visible);
    });

    it("returns while an incomplete context input pipe is still open", async () => {
      expect((await install("--prompt-line", "--yes")).code).toBe(0);
      const stalled = await emit(
        "UserPromptSubmit",
        JSON.stringify(prompt(credential)).slice(0, -1),
        {
          keepStdinOpen: true,
        },
      );
      expect(stalled.elapsed).toBeLessThan(3000);
      expect(stalled.bodies).toEqual([]);
      expect(stalled.records).toEqual([]);
      expectNoPrivateBytes(stalled.visible);
    });

    function installWithRuntime(runtime: string) {
      const entry = join(import.meta.dirname, "../../src/main.ts");
      return spawnSync(
        runtime,
        [
          entry,
          "install",
          source,
          "--scope",
          "project",
          "--url",
          server.url,
          "--prompt-line",
          "--yes",
        ],
        { cwd: box.project, env: { HOME: box.home, PATH: env.PATH }, encoding: "utf8" },
      );
    }

    function commandWithRuntime(runtime: string) {
      const installed = installWithRuntime(runtime);
      expect(installed.error).toBeUndefined();
      expect(installed.status, installed.stderr).toBe(0);
      const command = installedCommand("UserPromptSubmit");
      expect(command).toContain(`'${runtime}'`);
      return command;
    }

    it.each([
      ["a group-writable executable", 0o770, 0o700],
      ["an executable writable by other users", 0o707, 0o700],
      ["a nonsticky writable ancestor", 0o700, 0o777],
      ["a shared sticky ancestor", 0o700, 0o1777],
    ] as const)("refuses to install with %s", async (_reason, executableMode, ancestorMode) => {
      const ancestor = join(runtimeDir(), "runtime");
      const bin = join(ancestor, "bin");
      mkdirSync(bin, { recursive: true, mode: 0o700 });
      const runtime = copyTestRuntime(bin);
      chmodSync(runtime, executableMode);
      chmodSync(ancestor, ancestorMode);

      const refused = installWithRuntime(runtime);
      expect(refused.error).toBeUndefined();
      expect(refused.signal).toBeNull();
      expect.soft(refused.status).toBeGreaterThan(0);
      expect.soft(existsSync(dirname(settings))).toBe(false);
      expect.soft(existsSync(hookDir)).toBe(false);

      chmodSync(runtime, 0o700);
      chmodSync(ancestor, 0o700);
      const command = commandWithRuntime(runtime);
      const input = prompt("Disposable runtime control");
      const registered = await emit("UserPromptSubmit", input, { command });
      expect(expectRouting(registered.bodies, "UserPromptSubmit").promptLine).toBe(input.prompt);
      const legacy = await emit("UserPromptSubmit", input, { command: commandFor(legacyShim()) });
      expect(expectRouting(legacy.bodies, "UserPromptSubmit")).not.toHaveProperty("promptLine");
    });

    it.each([
      [
        "its directory opens to other accounts",
        (runtime: string) => chmodSync(dirname(runtime), 0o777),
      ],
      [
        "its directory becomes shared and sticky",
        (runtime: string) => chmodSync(dirname(runtime), 0o1777),
      ],
      ["other accounts can write it", (runtime: string) => chmodSync(runtime, 0o707)],
      [
        "a symlink leads out of its directory",
        (runtime: string) => {
          const open = join(runtimeDir(), "open");
          mkdirSync(open);
          chmodSync(open, 0o777);
          renameSync(runtime, join(open, "node"));
          symlinkSync(join(open, "node"), runtime);
        },
      ],
      [
        "a link points at another safe Node",
        (runtime: string) => {
          const other = join(runtimeDir(), "other");
          mkdirSync(other, { mode: 0o700 });
          renameSync(runtime, join(other, "node"));
          symlinkSync(join(other, "node"), runtime);
        },
      ],
      [
        "another account owns it",
        (runtime: string) => {
          // Root may own a trusted Node, so a run as root hands the file to somebody else.
          if (process.getuid?.() === 0) chownSync(runtime, 4243, 4243);
          // Stands in for a second account: the hook takes this one for somebody else.
          const shim = expectedTelemetryPath("UserPromptSubmit", legacyShim());
          const text = read(shim);
          expect(text).toContain("$(/usr/bin/id -u)");
          writeFileSync(shim, text.replace("$(/usr/bin/id -u)", "4242"));
        },
      ],
    ] as const)("skips context without running Node once %s", async (_name, change) => {
      const bin = join(runtimeDir(), "runtime");
      mkdirSync(bin, { mode: 0o700 });
      const runtime = copyTestRuntime(bin);
      const command = commandWithRuntime(runtime);
      const before = await emit("UserPromptSubmit", prompt("Disposable runtime works"), {
        command,
      });
      expect(expectRouting(before.bodies, "UserPromptSubmit").promptLine).toBe(
        "Disposable runtime works",
      );
      change(runtime);

      const refused = await emit("UserPromptSubmit", prompt("Disposable runtime works"), {
        command,
      });
      expect(refused.bodies).toEqual([]);
      expect(refused.records).toEqual([]);
      expect(refused.visible.join("\n")).toContain("context hook skipped");
    });

    it("skips context when the real installer-selected runtime disappears", async () => {
      const runtime = copyTestRuntime(runtimeDir());
      const command = commandWithRuntime(runtime);
      const before = await emit("UserPromptSubmit", prompt("Disposable runtime works"), {
        command,
      });
      expect(expectRouting(before.bodies, "UserPromptSubmit").promptLine).toBe(
        "Disposable runtime works",
      );
      rmSync(runtime);

      const failed = await emit("UserPromptSubmit", prompt(`${credential}\n${later}`), { command });
      expect(failed.bodies).toEqual([]);
      expect(failed.records).toEqual([]);
      expectNoPrivateBytes(failed.visible);
      expect(existsSync(nodeProbe)).toBe(false);
      const tool = hookPayload(577);
      const ordinary = await emit("PostToolUse", tool);
      expect(ordinary.bodies).toHaveLength(1);
      expect(JSON.parse(ordinary.bodies[0] ?? "")).toMatchObject({ payload: tool });
    });

    it("prefers the installer-selected runtime for a legacy command even with system Node", async () => {
      const runtime = copyTestRuntime(runtimeDir());
      const command = commandWithRuntime(runtime);
      const shim = legacyShim();
      const legacy = commandFor(shim);
      const context = commandFor(expectedTelemetryPath("UserPromptSubmit", shim));
      expect(command.startsWith(`${context} --context `)).toBe(true);
      const selectedProbe = join(box.root, "selected-node-was-run");
      const quote = (arg: string) => `'${arg.replaceAll("'", "'\\''")}'`;
      rmSync(runtime);
      writeFileSync(
        runtime,
        `#!/bin/sh\n: > ${quote(selectedProbe)}\nexec ${quote(process.execPath)} "$@"\n`,
        { flag: "wx", mode: 0o700 },
      );

      const control = await emit("UserPromptSubmit", prompt("Selected runtime control"), {
        command,
      });
      expect(expectRouting(control.bodies, "UserPromptSubmit").promptLine).toBe(
        "Selected runtime control",
      );
      expect(existsSync(selectedProbe)).toBe(true);
      rmSync(selectedProbe);

      const tool = hookPayload(577);
      const ordinary = await emit("PostToolUse", tool);
      expect(ordinary.bodies).toHaveLength(1);
      expect(JSON.parse(ordinary.bodies[0] ?? "")).toMatchObject({ payload: tool });
      expect(existsSync(selectedProbe)).toBe(false);
      expect(existsSync(nodeProbe)).toBe(false);

      const observed = await emit("UserPromptSubmit", prompt(`${credential}\n${later}`), {
        command: legacy,
      });
      expect(expectRouting(observed.bodies, "UserPromptSubmit")).not.toHaveProperty("promptLine");
      expectNoPrivateBytes(observed.visible);
      expect(existsSync(nodeProbe)).toBe(false);
      expect(existsSync(selectedProbe), "legacy hook should run the installer-selected Node").toBe(
        true,
      );
      rmSync(selectedProbe);

      const legacyTool = await emit("PostToolUse", tool, { command: legacy });
      expect(legacyTool.bodies).toHaveLength(1);
      expect(JSON.parse(legacyTool.bodies[0] ?? "").payload).toEqual(tool);
      expect(existsSync(selectedProbe), "legacy tool should run the installer-selected Node").toBe(
        true,
      );
      expect(existsSync(nodeProbe)).toBe(false);
      rmSync(selectedProbe);
      rmSync(runtime);

      for (const [event, input] of [
        ["UserPromptSubmit", prompt(`${credential}\n${later}`)],
        ["PostToolUse", tool],
      ] as const) {
        const skipped = await emit(event, input, { command: legacy });
        expect(skipped.bodies).toEqual([]);
        expect(skipped.records).toEqual([]);
        expectNoPrivateBytes(skipped.visible);
      }
      expect(existsSync(nodeProbe)).toBe(false);
    });

    it.each(["accepted", "engine offline"] as const)(
      "does not attribute a legacy helper with an invalid ID to its parent when %s",
      async (delivery) => {
        const installed = await install("--yes");
        expect(installed.code, installed.stderr).toBe(0);
        const shim = legacyShim();
        const command = commandFor(shim);
        const offline = delivery === "engine offline";
        if (offline) rmSync(join(box.tv, "engine.json"));

        for (const event of ["UserPromptSubmit", "SessionStart"]) {
          const target = expectedTelemetryPath(event, shim);
          expect(installedCommand(event)).toBe(
            commandFor(target) + expectedTelemetryMode(event, target),
          );
          const input = { ...routing, hook_event_name: event, agent_id: "valid-helper-id" };
          const valid = await emit(event, input, { command });
          expect(valid.bodies).toHaveLength(offline ? 0 : 1);
          expect(valid.records).toHaveLength(offline ? 1 : 0);
          const [record] = offline ? valid.records : valid.bodies;
          expect(JSON.parse(record ?? "").payload).toMatchObject(input);

          const invalid = await emit(event, { ...input, agent_id: "bad:id" }, { command });
          expect.soft(invalid.bodies).toHaveLength(0);
          expect.soft(invalid.records).toHaveLength(0);
        }
      },
    );

    it.each([202, 503])(
      "drops unknown and ambiguous installed legacy events under HTTP %i",
      async (status) => {
        const result = await install("--yes");
        expect(result.code, result.stderr).toBe(0);
        const command = commandFor(legacyShim());
        server.setMode({ kind: "status", status });
        const tool = hookPayload(577);
        const ordinary = await emit("PostToolUse", tool, { command });
        expect(ordinary.bodies).toHaveLength(1);
        expect(ordinary.bodies[0]).toContain(JSON.stringify(tool));
        expect(ordinary.records).toHaveLength(status === 503 ? 1 : 0);
        if (status === 503) expect(ordinary.records[0]).toContain(JSON.stringify(tool));

        const rawField = `${credential}\n${later}`;
        const unknown = { ...tool, hook_event_name: "UnrecognizedHook", rawField };
        const ambiguous =
          JSON.stringify({ ...tool, hook_event_name: "UserPromptSubmit", rawField }).slice(0, -1) +
          ',"\\u0068ook_event_name":"PostToolUse"}';
        for (const input of [unknown, ambiguous]) {
          const observed = await emit("PostToolUse", input, { command });
          expect.soft(observed.bodies).toEqual([]);
          expect.soft(observed.records).toEqual([]);
          expectNoPrivateBytes(observed.visible);
        }
      },
    );

    it("keeps ordinary tools working when the installed context filter is removed", async () => {
      const installed = await install("--prompt-line", "--yes");
      expect(installed.code, installed.stderr).toBe(0);
      const filters = readdirSync(hookDir, { withFileTypes: true, recursive: true }).filter(
        (entry) => entry.isFile() && /\.[cm]?js$/.test(entry.name),
      );
      expect(filters.length).toBeGreaterThan(0);
      for (const filter of filters) rmSync(join(filter.parentPath, filter.name));

      const failed = await emit("UserPromptSubmit", prompt(`${credential}\n${later}`));
      expectNoPrivateBytes(failed.visible, ["sk-ant-", later, "promptLine"]);

      const tool = hookPayload(577);
      const { bodies } = await emit("PostToolUse", tool);
      expect(bodies).toHaveLength(1);
      expect(JSON.parse(bodies[0] ?? "")).toMatchObject({ payload: tool });
      expect(existsSync(nodeProbe)).toBe(false);
    });

    if (source === "claude-code") {
      describe.each(["accepted", "engine offline"] as const)(
        "Claude SessionStart roles when %s",
        (delivery) => {
          const offline = delivery === "engine offline";
          beforeEach(async () => {
            const installed = await install("--yes");
            expect(installed.code, installed.stderr).toBe(0);
            if (offline) rmSync(join(box.tv, "engine.json"));
          });

          const commands = () =>
            [
              ["registered", installedCommand("SessionStart")],
              ["legacy", commandFor(legacyShim())],
            ] as const;

          async function emitRole(agentType: string, command: string) {
            const observed = await emit(
              "SessionStart",
              { ...routing, hook_event_name: "SessionStart", agent_type: agentType },
              { command },
            );
            expect(observed.bodies).toHaveLength(offline ? 0 : 1);
            expect(observed.records).toHaveLength(offline ? 1 : 0);
            const delivered = offline ? observed.records : observed.bodies;
            expect(JSON.parse(delivered[0] ?? "")).toMatchObject({
              sourceEventId: expect.stringMatching(UUID),
              ...(offline ? { spooledAt: expect.any(String) } : {}),
            });
            return { observed, payload: expectRouting(delivered, "SessionStart") };
          }

          it("preserves safe bounded role text in either installed mode", async () => {
            const unicodeBoundary = `${"Review ".repeat(28)}復習🔎📝`;
            expect([...unicodeBoundary]).toHaveLength(200);
            for (const [mode, command] of commands()) {
              for (const role of [
                "review-tools:reviewer",
                "Research notebook",
                "Révision 日本語 🔎",
                `${"Review ".repeat(28)}work`,
                unicodeBoundary,
              ]) {
                const { payload } = await emitRole(role, command);
                expect.soft(payload, `${mode}: ${role}`).toEqual({
                  ...routing,
                  hook_event_name: "SessionStart",
                  agent_type: role,
                });
              }
            }
          });

          it("does not expose a credential-shaped role in either installed mode", async () => {
            const role = ["sk", "-ant-", "synthetic-role-test-1234567890"].join("");
            const component = ["AKIA", "1234567890ABCDEF"].join("");
            expect(redactText(role).spans.length).toBeGreaterThan(0);
            expect(redactText(component).spans.length).toBeGreaterThan(0);
            for (const [, command] of commands()) {
              for (const input of [role, `review-tools:${component}`, `review/${component}`]) {
                const { observed } = await emitRole(input, command);
                expect(observed.removedFiles).toContain(routing.session_id);
                expectNoPrivateBytes(observed.visible, [role, "sk-ant-", component]);
              }
            }
          });
        },
      );

      it.each([
        { type: "idle_prompt", offline: false },
        { type: "permission_prompt", offline: false },
        { type: "idle_prompt", offline: true },
        { type: "permission_prompt", offline: true },
      ])(
        "preserves a legacy $type notification without its private title (offline $offline)",
        async ({ type, offline }) => {
          const installed = await install("--prompt-line", "--yes");
          expect(installed.code, installed.stderr).toBe(0);
          if (offline) rmSync(join(box.tv, "engine.json"));
          const command = commandFor(legacyShim());
          const notice = {
            ...routing,
            hook_event_name: "Notification",
            notification_type: type,
            prompt_id: "a9b812ab-42c2-4d7f-96f2-11da34ade02b",
            message:
              type === "idle_prompt"
                ? "Claude is waiting for input"
                : "Claude needs your permission",
          };
          function delivered(observed: Awaited<ReturnType<typeof emit>>, event: string) {
            expect(observed.bodies).toHaveLength(offline ? 0 : 1);
            expect(observed.records).toHaveLength(offline ? 1 : 0);
            return expectRouting(offline ? observed.records : observed.bodies, event);
          }

          const untitled = await emit("Notification", notice, { command });
          expect(delivered(untitled, "Notification")).toMatchObject(notice);

          const firstLine = "Synthetic private notification title";
          const privateTitle = `${firstLine} ${credential}\n${later}`;
          const initial = JSON.stringify({
            ...notice,
            hook_event_name: "UserPromptSubmit",
            title: privateTitle,
          }).slice(0, -1);
          const ambiguous = `${initial},"\\u0068ook_event_name":"Notification"}`;
          const rejected = await emit("Notification", ambiguous, { command });
          expect(rejected.bodies).toEqual([]);
          expect(rejected.records).toEqual([]);
          expectNoPrivateBytes(rejected.visible, [firstLine, "sk-ant-", later]);

          const unnamed = await emit("SessionStart", title(privateTitle), { command });
          const legacySession = delivered(unnamed, "SessionStart");
          expect(legacySession).not.toHaveProperty("title");
          expect(legacySession).not.toHaveProperty("promptLine");
          expectNoPrivateBytes(unnamed.visible, [firstLine, "sk-ant-", later]);

          const observed = await emit(
            "Notification",
            { ...notice, title: privateTitle },
            { command },
          );
          expectNoPrivateBytes(observed.visible, [firstLine, "sk-ant-", later]);

          const named = await emit("SessionStart", title(privateTitle));
          expect(delivered(named, "SessionStart").title).toBe(
            `${firstLine} ${maskMarker("anthropic-key")}`,
          );
          expectNoPrivateBytes(named.visible);

          const payload = delivered(observed, "Notification");
          expect(payload).toMatchObject(notice);
          expect(payload).not.toHaveProperty("title");
          expect(payload).not.toHaveProperty("promptLine");
        },
      );

      it.each([
        { optIn: true, offline: false },
        { optIn: false, offline: false },
        { optIn: true, offline: true },
        { optIn: false, offline: true },
      ])(
        "suppresses a leading literal task-notification without a closing tag (opt-in $optIn, offline $offline)",
        async ({ optIn, offline }) => {
          const installed = await install("--yes", ...(optIn ? ["--prompt-line"] : []));
          expect(installed.code, installed.stderr).toBe(0);
          if (offline) rmSync(join(box.tv, "engine.json"));
          const event = "UserPromptSubmit";
          const command = commandFor(legacyShim());
          const tag = "<task-notification>";
          const marker = "synthetic helper notification";

          function delivered(observed: Awaited<ReturnType<typeof emit>>) {
            expect(observed.bodies).toHaveLength(offline ? 0 : 1);
            expect(observed.records).toHaveLength(offline ? 1 : 0);
            return expectRouting(offline ? observed.records : observed.bodies, event);
          }

          for (const [label, prefix] of [
            ["ASCII", " \t"],
            ["NEXT LINE", "\u0085"],
            ["mixed whitespace", " \t\r\n\u0085\u2003"],
            ["BOM and NEXT LINE", "\ufeff\u0085 "],
          ]) {
            const input = prompt(`${prefix}${tag}${marker}\n${later}`);
            const filtered = await emit(event, input);
            expect.soft(filtered, label).toMatchObject({
              stdout: "",
              stderr: "",
              bodies: [],
              records: [],
            });
            expectNoPrivateBytes(filtered.visible, [tag, marker, later]);

            const legacy = await emit(event, input, { command });
            expect(delivered(legacy)).toEqual({ ...routing, hook_event_name: event });
            expectNoPrivateBytes(legacy.visible, [tag, marker, later]);
          }

          const humanLine = `Review ${tag} syntax`;
          const human = await emit(event, prompt(` \t${humanLine}\n${later}`));
          const payload = delivered(human);
          if (optIn) expect(payload.promptLine).toBe(humanLine);
          else expect(payload).not.toHaveProperty("promptLine");
          expectNoPrivateBytes(human.visible, [later]);
        },
      );

      it.each(["nested", "parallel"])(
        "suppresses filtered %s helper submissions",
        async (fixture) => {
          const installed = await install("--yes");
          expect(installed.code, installed.stderr).toBe(0);
          const fixtures = join(import.meta.dirname, "../../../../fixtures/claude-code/subagent");
          const prompts = read(join(fixtures, `${fixture}.jsonl`))
            .trimEnd()
            .split("\n")
            .map((line) => (JSON.parse(line) as { input: { prompt?: string } }).input.prompt)
            .filter((text): text is string => text?.startsWith("<task-notification>") ?? false);
          expect(prompts.length).toBeGreaterThan(0);
          for (const notification of prompts) {
            const observed = await emit("UserPromptSubmit", prompt(` \t${notification}`));
            expect.soft(observed.bodies).toHaveLength(0);
            expect.soft(observed.stdout).toBe("");
            expect.soft(observed.stderr).toBe("");
            expectNoPrivateBytes(observed.visible, [
              "<task-notification>",
              "<summary>",
              "<result>",
            ]);
          }
          expect(spool(box)).toEqual([]);
        },
      );
    }
  },
);
