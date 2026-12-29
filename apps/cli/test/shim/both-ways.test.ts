// M13.03: the hooks have two ways, the shell scripts (Linux, macOS) and taskville-hook.mjs run by
// Node (Windows). One table of cases, run against both, holds them to the same rules
// (apps/cli/docs/hooks-security.md). On Windows only the Node way runs.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const HOOKS = join(import.meta.dirname, "..", "..", "hooks");
const NODE_HOOK = join(HOOKS, "taskville-hook.mjs");
const WINDOWS = process.platform === "win32";
const RUNTIME = realpathSync(process.execPath);
const TOKEN = "tvTestToken_0123456789-abcdefghijklmnopqrstu";
const BRIDGE = "tvBridgeToken_0123456789-abcdefghijklmnopqrs";
const CAP = 5 * 1024 * 1024 - 1024;
const SECRET = "sk-ant-taskville-synthetic-privacy-test-123456";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** The account whose home this is, which the Node way is told on Windows. */
const SID = WINDOWS
  ? (/"(S-1-[0-9-]+)"/.exec(
      execFileSync("whoami", ["/user", "/fo", "csv", "/nh"]).toString(),
    )?.[1] ?? "")
  : "-";

type Provider = "claude-code" | "codex";
type ContextEvent = "SessionStart" | "UserPromptSubmit";

interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
  ms: number;
}

interface Way {
  name: string;
  tool(w: World, provider: Provider): string[];
  context(w: World, provider: Provider, event: ContextEvent, promptLine: boolean): string[];
  permission(w: World): string[];
}

const SHELL_SHIM = { "claude-code": "claude-code-shim.sh", codex: "codex-shim.sh" } as const;

const shell: Way = {
  name: "shell scripts",
  tool: (_w, provider) => ["/bin/sh", join(HOOKS, SHELL_SHIM[provider]), "--tool"],
  context: (w, provider, event, promptLine) => [
    "/bin/sh",
    join(HOOKS, SHELL_SHIM[provider]),
    "--context",
    event,
    RUNTIME,
    join(w.home, "hooks", "context-filter.mjs"),
    ...(promptLine ? ["--prompt-line"] : []),
  ],
  permission: () => ["/bin/sh", join(HOOKS, "codex-permission-bridge.sh")],
};

const node: Way = {
  name: "taskville-hook.mjs",
  tool: (w, provider) => [RUNTIME, NODE_HOOK, provider, "tool", w.home, w.target, SID],
  context: (w, provider, event, promptLine) => [
    RUNTIME,
    NODE_HOOK,
    provider,
    "context",
    w.home,
    w.target,
    SID,
    event,
    ...(promptLine ? ["--prompt-line"] : []),
  ],
  permission: (w) => [RUNTIME, NODE_HOOK, "codex", "permission", w.home, w.target, SID],
};

interface Request {
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

/** A stand-in engine. Only what a hook sends is kept: other programs probe new ports. */
async function listener(answer: (res: ServerResponse) => void) {
  const requests: Request[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      if (/^(curl\/|taskville-hook$)/.test(req.headers["user-agent"] ?? "")) {
        const body = Buffer.concat(chunks).toString("utf8");
        requests.push({ url: req.url ?? "", headers: req.headers, body });
      }
      answer(res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const close = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return { url: `http://127.0.0.1:${port}`, port, requests, close };
}

const status =
  (code: number, body = "{}", headers: Record<string, string> = {}) =>
  (res: ServerResponse) => {
    res.writeHead(code, headers);
    res.end(body);
  };

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

/** A home with tokens as the engine leaves it, and a stand-in engine that recorded itself. */
async function world(answer: (res: ServerResponse) => void = status(202)) {
  const root = mkdtempSync(join(tmpdir(), "taskville-ways-"));
  closers.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  mkdirSync(join(home, "hooks"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, "token"), `${TOKEN}\n`, { mode: 0o600 });
  writeFileSync(join(home, "bridge-token"), `${BRIDGE}\n`, { mode: 0o600 });
  copyFileSync(join(HOOKS, "context-filter.mjs"), join(home, "hooks", "context-filter.mjs"));
  chmodSync(join(home, "hooks", "context-filter.mjs"), 0o700);
  const engine = await listener(answer);
  closers.push(engine.close);
  const w = {
    root,
    home,
    spool: join(home, "spool"),
    engine,
    /** The address the hook is installed with. */
    target: engine.url,
    env: {} as Record<string, string>,
    record(info: unknown = { url: engine.url, pid: process.pid }) {
      const text = typeof info === "string" ? info : JSON.stringify(info);
      writeFileSync(join(home, "engine.json"), `${text}\n`, { mode: 0o600 });
    },
  };
  w.record();
  return w;
}
type World = Awaited<ReturnType<typeof world>>;

function run(w: World, argv: string[], input: string | Buffer): Promise<Ran> {
  const started = performance.now();
  const [command = "", ...args] = argv;
  const system = WINDOWS
    ? { SystemRoot: process.env.SystemRoot ?? "", TEMP: tmpdir() }
    : { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: w.root };
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { ...system, TASKVILLE_HOME: w.home, TASKVILLE_URL: w.target, ...w.env },
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => (stdout += text));
    child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr += text));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr, ms: performance.now() - started }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

interface Line {
  payload: Record<string, unknown> | null;
  sourceEventId: string;
  spooledAt: string;
  payloadBytesAtLeast?: number;
}

/** What waits in the spool, as the engine would read it. */
function spooled(w: World, provider: Provider = "claude-code"): Line[] {
  if (!existsSync(w.spool)) return [];
  const names = readdirSync(w.spool).filter((n) =>
    new RegExp(`^${provider}(\\.[A-Za-z0-9-]+)?\\.jsonl$`).test(n),
  );
  return names.flatMap((name) =>
    readFileSync(join(w.spool, name), "utf8")
      .split("\n")
      // A torn line stays as it is, and is not one.
      .filter((line) => line.startsWith('{"') && line.endsWith("}"))
      .map((line) => JSON.parse(line) as Line),
  );
}

const tool = {
  session_id: "ways-1",
  cwd: "/synthetic/project",
  hook_event_name: "PostToolUse",
  tool_name: "Bash",
  tool_input: { command: 'echo "é 🙂 \\ x"' },
};
const pretty = `${JSON.stringify(tool, null, 2)}\r\n`;

/** Runs a tool hook and says what left and what waits. */
async function deliver(way: Way, w: World, input: string | Buffer = pretty, provider?: Provider) {
  const ran = await run(w, way.tool(w, provider ?? "claude-code"), input);
  expect({ code: ran.code, stdout: ran.stdout }).toEqual({ code: 0, stdout: "" });
  return { sent: w.engine.requests, waits: spooled(w, provider), ran };
}

const PROVIDERS: Provider[] = ["claude-code", "codex"];
const ways = WINDOWS ? [node] : [shell, node];

describe.each(ways)("$name", (way) => {
  it.each(PROVIDERS)("posts a %s event once to the recorded engine", async (provider) => {
    const w = await world();

    const { sent, waits } = await deliver(way, w, pretty, provider);

    expect(sent.map((r) => r.url)).toEqual([`/v1/sources/${provider}/hooks`]);
    expect(sent[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(sent[0]?.headers["content-type"]).toBe("application/json");
    const body = JSON.parse(sent[0]?.body ?? "") as Line;
    expect(body.payload).toEqual(tool);
    expect(body.sourceEventId).toMatch(UUID);
    expect(Object.keys(body)).toEqual(["payload", "sourceEventId"]);
    expect(waits).toEqual([]);
  });

  it("treats localhost as 127.0.0.1", async () => {
    const w = await world();
    w.record({ url: `http://localhost:${w.engine.port}/`, pid: process.pid });

    expect((await deliver(way, w)).sent).toHaveLength(1);
  });

  it.each<[string, (w: World) => void]>([
    ["no engine.json", (w) => rmSync(join(w.home, "engine.json"))],
    ["a dead engine", (w) => w.record({ url: w.engine.url, pid: deadPid() })],
    [
      "an engine recorded elsewhere",
      (w) => w.record({ url: "http://127.0.0.1:1", pid: process.pid }),
    ],
    ["a record that is not one", (w) => w.record("not json")],
    ["pid 0", (w) => w.record({ url: w.engine.url, pid: 0 })],
    ["an oversized pid", (w) => w.record({ url: w.engine.url, pid: 4_294_967_296 })],
    ["no token", (w) => rmSync(join(w.home, "token"))],
    ["a token that is none", (w) => writeFileSync(join(w.home, "token"), "short\n")],
  ])("spools and sends nothing with %s", async (_what, spoil) => {
    const w = await world();
    spoil(w);

    const { sent, waits } = await deliver(way, w);

    expect(sent).toEqual([]);
    expect(waits.map((l) => l.payload)).toEqual([tool]);
    expect(waits[0]?.sourceEventId).toMatch(UUID);
    expect(waits[0]?.spooledAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  });

  it.runIf(!WINDOWS)("does not follow engine.json through a link", async () => {
    const w = await world();
    const real = join(w.root, "elsewhere.json");
    writeFileSync(real, readFileSync(join(w.home, "engine.json")), { mode: 0o600 });
    rmSync(join(w.home, "engine.json"));
    symlinkSync(real, join(w.home, "engine.json"));

    const { sent, waits } = await deliver(way, w);

    expect([sent.length, waits.length]).toEqual([0, 1]);
  });

  it.each([
    "http://example.invalid:80",
    "http://127.0.0.1.invalid:80",
    "https://127.0.0.1:443",
    "http://user@127.0.0.1:80",
  ])("contacts nothing at %s", async (target) => {
    const w = await world();
    w.target = target;
    w.record({ url: target, pid: process.pid });

    const { sent, waits } = await deliver(way, w);

    expect([sent.length, waits.length]).toEqual([0, 1]);
  });

  it("follows no redirect", async () => {
    const other = await listener(status(202));
    closers.push(other.close);
    const w = await world(status(307, "", { location: `${other.url}/taken` }));

    const { waits } = await deliver(way, w);

    expect(other.requests).toEqual([]);
    expect(waits).toHaveLength(1);
  });

  it("uses no proxy of the environment", async () => {
    const proxy = await listener(status(202));
    closers.push(proxy.close);
    const w = await world();
    w.env = {
      HTTP_PROXY: proxy.url,
      http_proxy: proxy.url,
      ALL_PROXY: proxy.url,
      NODE_USE_ENV_PROXY: "1",
      NODE_OPTIONS: "--use-env-proxy",
    };

    const { sent } = await deliver(way, w);

    expect(proxy.requests).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it.each<[string, (res: ServerResponse) => void]>([
    ["refuses", status(500)],
    ["drops the answer", (res) => res.destroy()],
    ["does not answer", () => {}],
  ])("keeps the event under the same ID when the engine %s", async (_what, answer) => {
    const w = await world(answer);

    const { sent, waits, ran } = await deliver(way, w);

    expect(waits).toHaveLength(1);
    expect(waits[0]?.sourceEventId).toBe((JSON.parse(sent[0]?.body ?? "") as Line).sourceEventId);
    expect(ran.ms).toBeLessThan(5000);
  });

  it("does nothing with empty input", async () => {
    const w = await world();

    const { sent, waits } = await deliver(way, w, " \r\n\t\n");

    expect([sent.length, waits.length]).toEqual([0, 0]);
  });

  it("keeps a marker for input over the limit, and sends nothing", async () => {
    const w = await world();

    const { sent, waits } = await deliver(way, w, Buffer.alloc(CAP + 4096, "a"));

    expect(sent).toEqual([]);
    expect(waits).toMatchObject([{ payload: null, payloadBytesAtLeast: CAP + 1 }]);
  });

  it.each<[string, (w: World) => void]>([
    ["a home others may write", (w) => openToOthers(w.home)],
    [
      "a home that is a link",
      (w) => {
        const real = join(w.root, "real");
        renameSync(w.home, real);
        symlinkSync(real, w.home, "junction");
      },
    ],
    [
      "a spool that is a link",
      (w) => {
        mkdirSync(join(w.root, "aside"), { mode: 0o700 });
        symlinkSync(join(w.root, "aside"), w.spool, "junction");
      },
    ],
    [
      "a spool others may write",
      (w) => {
        mkdirSync(w.spool, { mode: 0o700 });
        openToOthers(w.spool);
      },
    ],
  ])("reads, sends and writes nothing with %s", async (_what, spoil) => {
    const w = await world();
    spoil(w);

    const { sent, waits } = await deliver(way, w);

    expect([sent.length, waits.length]).toEqual([0, 0]);
    expect(existsSync(w.spool) ? readdirSync(w.spool) : []).toEqual([]);
  });

  it("makes the home and the spool when they are not there, but never on Windows", async () => {
    const w = await world();
    rmSync(w.home, { recursive: true });

    const { sent, waits } = await deliver(way, w);

    // A folder made there takes its parent's access list; only the installer and the engine set one.
    expect([sent.length, waits.length, existsSync(w.home)]).toEqual(
      WINDOWS ? [0, 0, false] : [0, 1, true],
    );
  });

  it.runIf(!WINDOWS)("reads no token and writes no spool file through a link", async () => {
    const w = await world();
    const aside = join(w.root, "aside");
    writeFileSync(aside, `${TOKEN}\n`, { mode: 0o600 });
    rmSync(join(w.home, "token"));
    symlinkSync(aside, join(w.home, "token"));
    mkdirSync(w.spool, { mode: 0o700 });
    const outside = join(w.root, "outside");
    writeFileSync(outside, "", { mode: 0o600 });
    chmodSync(outside, 0o640);
    symlinkSync(outside, join(w.spool, "claude-code.jsonl"));

    await run(w, way.tool(w, "claude-code"), pretty);

    expect(w.engine.requests).toEqual([]);
    expect(readFileSync(outside, "utf8")).toBe("");
    expect(statSync(outside).mode & 0o777).toBe(0o640);
    expect(
      readdirSync(w.spool).filter((n) => /^claude-code\.[0-9a-f-]{36}\.jsonl$/.test(n)),
    ).toHaveLength(1);
  });

  it("starts a new line after a torn one, and leaves a live lock alone", async () => {
    const w = await world();
    rmSync(join(w.home, "engine.json"));
    mkdirSync(w.spool, { mode: 0o700 });
    writeFileSync(join(w.spool, "claude-code.jsonl"), '{"payload":{"tor', { mode: 0o600 });

    expect((await deliver(way, w)).waits).toHaveLength(1);
    expect(readFileSync(join(w.spool, "claude-code.jsonl"), "utf8")).toContain('{"tor\n{"payload"');

    mkdirSync(join(w.spool, "claude-code.lock"), { mode: 0o700 });
    writeFileSync(join(w.spool, "claude-code.lock", "pid"), `${process.pid}\n`);
    expect((await deliver(way, w)).waits).toHaveLength(2);
    expect(
      readdirSync(w.spool).filter((n) => /^claude-code\.[0-9a-f-]{36}\.jsonl$/.test(n)),
    ).toHaveLength(1);
  });

  it("breaks the lock of a process that is gone", async () => {
    const w = await world();
    rmSync(join(w.home, "engine.json"));
    mkdirSync(join(w.spool, "claude-code.lock"), { recursive: true, mode: 0o700 });
    writeFileSync(join(w.spool, "claude-code.lock", "pid"), `${deadPid()}\n`);

    await deliver(way, w);

    expect(readdirSync(w.spool)).toEqual(["claude-code.jsonl"]);
  });

  describe("prompts and titles", () => {
    const prompt = {
      hook_event_name: "UserPromptSubmit",
      session_id: "ways-context",
      cwd: "/synthetic/project",
      prompt: `use ${SECRET} now\nsecond-line-private`,
    };
    const start = {
      hook_event_name: "SessionStart",
      session_id: "ways-context",
      cwd: "/synthetic/project",
      session_title: "synthetic title\nsecond-line-private",
      source: "startup",
    };
    const context = async (w: World, value: unknown, promptLine = false) => {
      const event = (value as { hook_event_name?: string }).hook_event_name as ContextEvent;
      const input = typeof value === "string" ? value : JSON.stringify(value);
      const ran = await run(w, way.context(w, "claude-code", event, promptLine), input);
      expect([ran.code, ran.stdout]).toEqual([0, ""]);
      const left = w.engine.requests.map((r) => r.body);
      const kept = spooled(w).map((l) => JSON.stringify(l));
      for (const text of [...left, ...kept]) {
        expect(text).not.toContain(SECRET);
        expect(text).not.toContain("second-line-private");
      }
      return { ran, payloads: [...left, ...kept].map((t) => (JSON.parse(t) as Line).payload) };
    };

    it("sends a prompt line only when it is asked for, filtered", async () => {
      const off = await context(await world(), prompt);
      const on = await context(await world(), prompt, true);

      const routing = {
        hook_event_name: "UserPromptSubmit",
        session_id: "ways-context",
        cwd: "/synthetic/project",
      };
      expect(off.payloads).toEqual([routing]);
      expect(on.payloads).toEqual([{ ...routing, promptLine: "use [REDACTED:anthropic-key] now" }]);
    });

    it("sends a session's title filtered", async () => {
      const { payloads } = await context(await world(), start);

      expect(payloads).toEqual([
        {
          hook_event_name: "SessionStart",
          session_id: "ways-context",
          cwd: "/synthetic/project",
          source: "startup",
          title: "synthetic title",
        },
      ]);
    });

    it.each(["C:\\Users\\someone\\a project", "c:/work/demo", "\\\\server\\share\\demo"])(
      "keeps the folder %s, which the event is routed by",
      async (cwd) => {
        const { payloads } = await context(await world(), { ...start, cwd });

        expect(payloads.map((p) => p?.cwd)).toEqual([cwd]);
      },
    );

    it.each([`C:\\work\\${SECRET}\\demo`, "C:\\work\\a\nb"])(
      "sends nothing from a folder it would have to mask: %j",
      async (cwd) => {
        const { payloads } = await context(await world(), { ...start, cwd });

        expect(payloads).toEqual([]);
      },
    );

    it("keeps only the filtered text while the engine is away", async () => {
      const w = await world();
      rmSync(join(w.home, "engine.json"));

      const { payloads } = await context(w, prompt, true);

      expect(w.engine.requests).toEqual([]);
      expect(payloads).toHaveLength(1);
    });

    it.each<[string, (w: World) => void, unknown]>([
      ["the filter is gone", (w) => rmSync(join(w.home, "hooks", "context-filter.mjs")), prompt],
      [
        "others may write the filter",
        (w) => openToOthers(join(w.home, "hooks", "context-filter.mjs")),
        prompt,
      ],
      ["others may write the home", (w) => openToOthers(w.home), prompt],
      ["the input is not JSON", () => {}, '{"hook_event_name":"UserPromptSubmit", nope'],
    ])("sends and keeps nothing when %s", async (_what, spoil, value) => {
      const w = await world();
      spoil(w);
      const input = typeof value === "string" ? value : JSON.stringify(value);

      const ran = await run(w, way.context(w, "claude-code", "UserPromptSubmit", true), input);

      expect([ran.code, ran.stdout]).toEqual([0, ""]);
      expect(ran.stderr).toBe("Taskville: context hook skipped.\n");
      expect([w.engine.requests, spooled(w)]).toEqual([[], []]);
    });
  });

  describe("a Codex permission request", () => {
    const request = JSON.stringify({ hook_event_name: "PermissionRequest", tool_name: "Bash" });
    const decision = (inner: string) =>
      `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":${inner}}}`;
    const allow = decision('{"behavior":"allow"}');
    const deny = decision('{"behavior":"deny","message":"no, \\"é\\" \\\\ \\u0007 stays"}');

    const ask = async (w: World, input: string | Buffer = request) => {
      const ran = await run(w, way.permission(w), input);
      expect(ran.code).toBe(0);
      expect(spooled(w, "codex")).toEqual([]);
      return ran.stdout;
    };

    it.each([
      ["allow", allow],
      ["deny with a message", deny],
    ])("prints the engine's %s as it is", async (_what, answer) => {
      const w = await world(status(200, answer));

      expect(await ask(w)).toBe(answer);
      expect(w.engine.requests.map((r) => [r.url, r.headers.authorization, r.body])).toEqual([
        ["/v1/bridge/codex/permission", `Bearer ${BRIDGE}`, request],
      ]);
    });

    it.each([
      ["an added key", decision('{"behavior":"allow","updatedInput":{}}')],
      ["another event", allow.replace("PermissionRequest", "PreToolUse")],
      ["a bare quote in the message", decision('{"behavior":"deny","message":"a"b"}')],
      ["a control character in the message", decision('{"behavior":"deny","message":"a\tb"}')],
      ["a delete character in the message", decision('{"behavior":"deny","message":"a\x7fb"}')],
      ["a message too long", decision(`{"behavior":"deny","message":"${"m".repeat(7000)}"}`)],
      ["text that is not JSON", "yes"],
      ["nothing", ""],
    ])("prints nothing for %s", async (_what, answer) => {
      expect(await ask(await world(status(200, answer)))).toBe("");
    });

    it.each<[string, (res: ServerResponse) => void]>([
      ["an error status", status(403, allow)],
      ["a redirect", status(302, allow, { location: "http://127.0.0.1:1/" })],
      ["a dropped connection", (res) => res.destroy()],
    ])("is not answered by %s", async (_what, answer) => {
      expect(await ask(await world(answer))).toBe("");
    });

    it.each<[string, (w: World) => void]>([
      ["no live engine", (w) => rmSync(join(w.home, "engine.json"))],
      ["no bridge token", (w) => rmSync(join(w.home, "bridge-token"))],
      ["a home others may write", (w) => openToOthers(w.home)],
    ])("sends nothing and prints nothing with %s", async (_what, spoil) => {
      const w = await world(status(200, allow));
      spoil(w);

      expect(await ask(w)).toBe("");
      expect(w.engine.requests).toEqual([]);
    });

    it("forwards nothing over 1 MiB", async () => {
      const w = await world(status(200, allow));

      expect(await ask(w, Buffer.alloc(1024 * 1024 + 1, "a"))).toBe("");
      expect(w.engine.requests).toEqual([]);
    });
  });
});

// Read by search, as the shell scripts do, an inner object's members would count.
describe("taskville-hook.mjs reads engine.json as JSON", () => {
  it.each<[string, (record: { url: string; pid: number }) => string]>([
    ["only an inner object", (r) => JSON.stringify({ was: r, note: "" })],
    ["an inner object after its own", (r) => JSON.stringify({ url: "x", pid: 0, was: r })],
    ["a list", (r) => JSON.stringify([r])],
    ["text that only looks like it", (r) => `{"url":"${r.url}","pid":${r.pid},}`],
    ["its pid as text", (r) => JSON.stringify({ ...r, pid: `${r.pid}` })],
  ])("takes %s for no engine", async (_what, written) => {
    const w = await world(status(200, "{}"));
    w.record(written({ url: w.engine.url, pid: process.pid }));

    const { sent, waits } = await deliver(node, w);
    const answer = await run(w, node.permission(w), '{"hook_event_name":"PermissionRequest"}');

    expect([sent.length, waits.length, answer.stdout]).toEqual([0, 1, ""]);
  });

  it("takes its own members however they are written", async () => {
    const w = await world();
    w.record(`{\n  "pid": ${process.pid},\n  "was": {"pid": 0},\n  "url": "${w.engine.url}"\n}`);

    const { sent, waits } = await deliver(node, w);

    expect([sent.length, waits.length]).toEqual([1, 0]);
  });
});

// A file that was edited on Windows ends its lines with CR and LF.
describe("taskville-hook.mjs reads a token file with CRLF line ends", () => {
  it("sends an event with it", async () => {
    const w = await world();
    writeFileSync(join(w.home, "token"), `${TOKEN}\r\n`, { mode: 0o600 });

    const { sent, waits } = await deliver(node, w);

    expect(sent.map((r) => r.headers.authorization)).toEqual([`Bearer ${TOKEN}`]);
    expect(waits).toEqual([]);
  });

  it("forwards a permission request with it", async () => {
    const w = await world(status(200, "{}"));
    writeFileSync(join(w.home, "bridge-token"), `${BRIDGE}\r\n`, { mode: 0o600 });

    await run(w, node.permission(w), '{"hook_event_name":"PermissionRequest"}');

    expect(w.engine.requests.map((r) => r.headers.authorization)).toEqual([`Bearer ${BRIDGE}`]);
  });
});

// EPERM: the process is there, and belongs to somebody else.
describe("taskville-hook.mjs, where it may not signal a process", () => {
  const code = "process.kill=()=>{throw Object.assign(new Error(),{code:'EPERM'})}";
  const unsignalled = ([runtime = "", ...args]: string[]) => [
    runtime,
    "--import",
    `data:text/javascript,${code}`,
    ...args,
  ];

  // A process of another account is not this home's engine, so it gets no token.
  it("sends nothing to the recorded engine, and spools", async () => {
    const w = await world(status(200, "{}"));

    await run(w, unsignalled(node.tool(w, "claude-code")), pretty);
    await run(w, unsignalled(node.permission(w)), '{"hook_event_name":"PermissionRequest"}');

    expect([w.engine.requests, spooled(w).map((l) => l.payload)]).toEqual([[], [tool]]);
  });

  it("leaves the lock of its holder", async () => {
    const w = await world();
    rmSync(join(w.home, "engine.json"));
    const lock = join(w.spool, "claude-code.lock");
    mkdirSync(lock, { recursive: true, mode: 0o700 });
    writeFileSync(join(lock, "pid"), `${deadPid()}\n`);

    await run(w, unsignalled(node.tool(w, "claude-code")), pretty);

    expect(readFileSync(join(lock, "pid"), "utf8")).toMatch(/^[0-9]+\n$/);
    expect(
      readdirSync(w.spool).filter((n) => /^claude-code\.[0-9a-f-]{36}\.jsonl$/.test(n)),
    ).toHaveLength(1);
  });
});

/** A process number that was used and is free again. */
function deadPid(): number {
  return spawnSync(RUNTIME, ["-e", ""]).pid;
}

function openToOthers(path: string): void {
  if (!WINDOWS) {
    chmodSync(path, 0o777);
    return;
  }
  const rule = statSync(path).isDirectory() ? "*S-1-1-0:(OI)(CI)M" : "*S-1-1-0:M";
  const icacls = join(process.env.SystemRoot ?? "", "System32", "icacls.exe");
  execFileSync(icacls, [path, "/grant", rule], { stdio: "ignore" });
}
