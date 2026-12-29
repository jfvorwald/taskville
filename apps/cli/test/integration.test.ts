import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cli, FIXTURES, freePort, GOLDEN, recordEngine, startServe, tempDir } from "./helpers.ts";

// End to end in one process: `taskville serve --headless` on a free loopback port with a fixed
// engine clock, then the commands against it, as in quickstart.md section 2. Goldens are
// reviewed by hand; to accept an intended change run with CLI_UPDATE_GOLDEN=1 and review the diff.

const golden = (name: string, actual: string) => {
  const path = join(GOLDEN, name);
  if (process.env.CLI_UPDATE_GOLDEN === "1") writeFileSync(path, actual);
  return readFileSync(path, "utf8");
};
/** stateHash covers engine-assigned event IDs (test evidence), so it is checked, then masked. */
const stable = (json: string) => {
  const parsed = JSON.parse(json) as { stateHash: string };
  expect(parsed.stateHash).toMatch(/^33:[0-9a-f]{64}$/);
  return `${JSON.stringify({ ...parsed, stateHash: "<stateHash>" }, null, 2)}\n`;
};
const expected = (fixture: string) =>
  JSON.parse(readFileSync(join(FIXTURES, fixture.replace(".jsonl", ".expected.json")), "utf8")) as {
    results: { line: number; status: string; code?: string }[];
  };

describe("serve, projects, ingest, status, requests, follow, unpair", () => {
  const home = tempDir();
  let serve: Awaited<ReturnType<typeof startServe>>;
  let url = "";
  let browserSession = "";
  const at = (...args: string[]) =>
    cli([...args, "--home", home.path, "--url", url], { cwd: home.path });

  beforeAll(async () => {
    const port = await freePort();
    serve = await startServe(home.path, port, () => new Date("2026-10-30T09:05:00Z"));
    url = serve.url;
  });
  afterAll(async () => {
    expect(await serve.stop()).toBe(0);
    home.remove();
  });

  it("prints the one-time pairing URL, whose code pairs a browser exactly once", async () => {
    const match = /(http:\/\/127\.0\.0\.1:\d+)\/#pair=([A-Za-z0-9_-]+)/.exec(serve.output());
    // M1.18 F4: the link says how long it is valid.
    expect(serve.output()).toMatch(/one-time link, valid for 10 minutes/);
    expect(match?.[1]).toBe(url);
    const pair = () =>
      fetch(`${url}/v1/pairing`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: url },
        body: JSON.stringify({ code: match?.[2] }),
      });
    const first = await pair();
    expect(first.status).toBe(200);
    browserSession = ((await first.json()) as { session: string }).session;
    expect((await pair()).status).toBe(401);
    expect(serve.errors()).not.toContain(match?.[2]);
  });

  it("reports storage health and version on /health", async () => {
    const token = readFileSync(join(home.path, "token"), "utf8").trim();
    const res = await fetch(`${url}/health`, { headers: { Authorization: `Bearer ${token}` } });
    expect(await res.json()).toMatchObject({
      status: "ok",
      db: "ok",
      walMode: true,
      version: expect.any(String),
    });
  });

  it("adds a project once, then exits 2 for the same ID", async () => {
    const added = await at("project", "add", "--id", "demo", "--name", "Demo", "--root", ".");
    expect(added.code).toBe(0);
    expect(added.stdout).toContain("demo");
    const again = await at("project", "add", "--id", "demo", "--name", "Demo");
    expect(again.code).toBe(2);
    expect(again.stderr).toMatch(/exists/);
  });

  it("lists projects, Unsorted always included, roots resolved to absolute paths", async () => {
    const list = await at("project", "list");
    expect(list.code).toBe(0);
    const demo = /^demo\tDemo\t(.+)\t1$/m.exec(list.stdout);
    expect(isAbsolute(demo?.[1] ?? "")).toBe(true);
    expect(list.stdout).toMatch(/^unsorted\tUnsorted\t-\t1$/m);
    const json = JSON.parse((await at("project", "list", "--json")).stdout) as {
      projects: { id: string }[];
    };
    expect(json.projects.map((p) => p.id)).toEqual(["demo", "unsorted"]);
  });

  it("ingests the basic fixture, then the same file again as duplicates (quickstart)", async () => {
    const file = join(FIXTURES, "basic-two-agents.jsonl");
    const first = await at("events", "ingest", "--file", file);
    expect(first.code).toBe(0);
    expect(first.stdout).toContain("accepted 12 / duplicate 0 / conflict 0 / rejected 0");
    const second = await at("events", "ingest", "--file", file);
    expect(second.stdout).toContain("accepted 0 / duplicate 12 / conflict 0 / rejected 0");
  });

  it("shows the quickstart status header and the golden status --json", async () => {
    const status = await at("status", "--project", "demo");
    expect(status.code).toBe(0);
    expect(status.stdout.split("\n")[0]).toBe(
      "Demo · 1 active · 0 needs you · 0 trouble · 0 waiting",
    );
    const json = await at("status", "--project", "demo", "--json");
    expect(json.code).toBe(0);
    expect(stable(json.stdout)).toBe(golden("basic-status.json", stable(json.stdout)));
  });

  it("exits 4 and lists conflicts by line", async () => {
    const result = await at("events", "ingest", "--file", join(FIXTURES, "conflicts.jsonl"));
    expect(result.code).toBe(4);
    for (const r of expected("conflicts.jsonl").results.filter((x) => x.status === "conflict")) {
      expect(result.stdout).toContain(`line ${r.line}: conflict`);
    }
  });

  it("exits 4 with line-numbered rejections, unknown_project included, creating nothing", async () => {
    const result = await at("events", "ingest", "--file", join(FIXTURES, "invalid.jsonl"));
    expect(result.code).toBe(4);
    expect(result.stdout).toContain("accepted 0 / duplicate 0 / conflict 0 / rejected 11");
    for (const r of expected("invalid.jsonl").results) {
      expect(result.stdout).toContain(`line ${r.line}: ${r.code}`);
    }
    const list = await at("project", "list", "--json");
    expect((JSON.parse(list.stdout) as { projects: unknown[] }).projects).toHaveLength(2);
  });

  it("lists requests read-only, with the hint, and never offers to answer", async () => {
    const result = await at("requests", "--project", "demo");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("No open requests.");
    expect(result.stdout.trimEnd().split("\n").at(-1)).toBe(
      "Answer from the paired browser or in the agent's terminal.",
    );
  });

  it("exits 2 for an unknown project", async () => {
    for (const args of [
      ["status", "--project", "ghost"],
      ["requests", "--project", "ghost"],
    ]) {
      const result = await at(...args);
      expect(result.code).toBe(2);
      expect(result.stderr).toMatch(/ghost/);
    }
  });

  it("follows the backlog in order and stops cleanly on interrupt", async () => {
    const controller = new AbortController();
    let out = "";
    const done = cli(
      ["events", "follow", "--project", "demo", "--after", "0", "--home", home.path, "--url", url],
      {
        stdout: (s) => {
          out += s;
          if (/^13 /m.test(out)) controller.abort();
        },
        signal: controller.signal,
      },
    );
    expect((await done).code).toBe(0);
    const sequences = out
      .split("\n")
      .filter((l) => /^\d+ /.test(l))
      .map((l) => Number(l.split(" ")[0]));
    expect(sequences).toEqual(Array.from({ length: 13 }, (_, i) => i + 1));
    expect(out).toContain("Following demo after cursor 0");
  });

  it("takes a new snapshot when the cursor is ahead, and says where it resumes", async () => {
    const controller = new AbortController();
    let out = "";
    const done = cli(
      [
        "events",
        "follow",
        "--project",
        "demo",
        "--after",
        "999",
        "--home",
        home.path,
        "--url",
        url,
      ],
      {
        stdout: (s) => {
          out += s;
          if (out.includes("resuming from cursor")) controller.abort();
        },
        signal: controller.signal,
      },
    );
    expect((await done).code).toBe(0);
    expect(out).toContain("resnapshot (cursor_ahead_of_head): resuming from cursor 13");
  });

  it("rejects an event too large for one request by line, and still ingests the rest", async () => {
    const event = (n: number, extra = "") =>
      JSON.stringify({
        schemaVersion: 1,
        projectId: "demo",
        sourceId: "adapter:big",
        sourceEventId: `big-${n}`,
        occurredAt: "2026-10-30T09:01:00Z",
        type: "agent.connected",
        agentId: `big-agent-${n}`,
        payload: {},
        provenance: "live",
        ...(extra === "" ? {} : { correlationId: "c", evidenceIds: [], late: false, x: extra }),
      });
    const file = join(home.path, "big.jsonl");
    writeFileSync(file, [event(1), event(2, "y".repeat(6 * 1024 * 1024)), event(3)].join("\n"));
    const result = await at("events", "ingest", "--file", file);
    expect(result.code).toBe(4);
    expect(result.stdout).toContain("accepted 2 / duplicate 0 / conflict 0 / rejected 1");
    expect(result.stdout).toMatch(/^line 2: event_too_large/m);
  });

  it("still posts an event that fits one request, even above the batching budget", async () => {
    const file = join(home.path, "fits.jsonl");
    const event = {
      schemaVersion: 1,
      projectId: "demo",
      sourceId: "adapter:big",
      sourceEventId: "fits-1",
      occurredAt: "2026-10-30T09:01:00Z",
      type: "agent.finished",
      agentId: "big-agent-1",
      payload: { summary: "y".repeat(5_200_000) },
      provenance: "live",
    };
    expect(JSON.stringify({ events: [event] }).length).toBeLessThan(5 * 1024 * 1024);
    writeFileSync(file, JSON.stringify(event));
    const result = await at("events", "ingest", "--file", file);
    expect(result.stdout).toContain("accepted 1 / duplicate 0 / conflict 0 / rejected 0");
    expect(result.code).toBe(0);
    // The work is one 5.2 MB event read, parsed, sized, serialized, posted and validated: 0.5 s
    // idle, 2.4 s at 24 busy processes on 8 cores, so the 5 s default measured the machine. Sized
    // to the work; the assertions are about the result, not the time (LESSONS L-206).
  }, 60_000);

  it("revokes browser pairings, ending the paired browser's open stream", async () => {
    const stream = await fetch(`${url}/v1/projects/demo/events?after=0`, {
      headers: { "X-Taskville-Session": browserSession },
    });
    expect(stream.status).toBe(200);
    const reader = stream.body?.getReader();
    const result = await at("unpair");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Revoked 1 browser session");
    // serve gives bootEngine the same PairingStore as createApp (M1.18-F1), so the stream ends.
    for (;;) {
      const chunk = await reader?.read().catch(() => ({ done: true }));
      if (chunk === undefined || chunk.done) break;
    }
    const again = await fetch(`${url}/v1/projects`, {
      headers: { "X-Taskville-Session": browserSession },
    });
    expect(again.status).toBe(401);
  });

  it("exits 5 with the wrong token and 3 when the engine is unreachable", async () => {
    const other = tempDir();
    writeFileSync(join(other.path, "token"), "w".repeat(43), { mode: 0o600 });
    chmodSync(join(other.path, "token"), 0o600);
    // The engine's own record: it proves itself, and then refuses the token.
    copyFileSync(join(home.path, "engine.json"), join(other.path, "engine.json"));
    const denied = await cli(["project", "list", "--home", other.path, "--url", url]);
    expect(denied.code).toBe(5);
    const port = await freePort();
    // Recorded, so that it is asked there: and nothing answers.
    recordEngine(other.path, `http://127.0.0.1:${port}`);
    const unreachable = await cli([
      "project",
      "list",
      "--home",
      other.path,
      "--url",
      `http://127.0.0.1:${port}`,
    ]);
    expect(unreachable.code).toBe(3);
    expect(unreachable.stderr).toContain(`Engine unreachable at http://127.0.0.1:${port}`);
    other.remove();
  });
});

describe("status tree for a crew (subagents and a team)", () => {
  const home = tempDir();
  let serve: Awaited<ReturnType<typeof startServe>>;
  let url = "";
  const at = (...args: string[]) =>
    cli([...args, "--home", home.path, "--url", url], { cwd: home.path });

  beforeAll(async () => {
    serve = await startServe(home.path, await freePort(), () => new Date("2026-10-30T10:05:00Z"));
    url = serve.url;
    expect((await at("project", "add", "--id", "demo", "--name", "Demo")).code).toBe(0);
    expect((await at("events", "ingest", "--file", join(FIXTURES, "crew.jsonl"))).code).toBe(0);
  });
  afterAll(async () => {
    await serve.stop();
    home.remove();
  });

  it("matches the golden tree without --all (finished subagents hidden)", async () => {
    const result = await at("status", "--project", "demo");
    expect(result.stdout).toBe(golden("crew-tree.txt", result.stdout));
    expect(result.stdout).not.toContain("explorer");
  });

  it("matches the golden tree with --all", async () => {
    const result = await at("status", "--project", "demo", "--all");
    expect(result.stdout).toBe(golden("crew-tree-all.txt", result.stdout));
    expect(result.stdout).toContain("explorer");
  });

  it("matches the golden status --json", async () => {
    const result = await at("status", "--project", "demo", "--json", "--all");
    expect(stable(result.stdout)).toBe(golden("crew-status.json", stable(result.stdout)));
  });

  it("lists the closed request only with --all, marked not answerable", async () => {
    expect((await at("requests")).stdout).toContain("No open requests.");
    const all = await at("requests", "--all");
    expect(all.stdout).toMatch(
      /demo\s.*permission\s.*Bash\s.*answerable: no\s.*answered_elsewhere/,
    );
  });
});

describe("projects from the config file", () => {
  it("registers them at start and never edits the file", async () => {
    const home = tempDir();
    const config = join(home.path, "config.json");
    const text = JSON.stringify({
      projects: [{ id: "cfg", name: "Configured", roots: ["/repo/cfg"] }],
    });
    writeFileSync(config, text, { mode: 0o600 });
    const serve = await startServe(
      home.path,
      await freePort(),
      () => new Date("2026-10-30T09:00:00Z"),
    );
    const list = await cli(["project", "list", "--home", home.path, "--url", serve.url]);
    // The root as this system writes it.
    expect(list.stdout.split("\n")).toContain(`cfg\tConfigured\t${resolve("/repo/cfg")}\t1`);
    expect(await serve.stop()).toBe(0);
    expect(readFileSync(config, "utf8")).toBe(text);
    home.remove();
  });
});

describe("git watcher (M2.09)", () => {
  it("serve records a configured repository's commits and branches", async () => {
    const home = tempDir();
    // Under 20 characters: a longer random name in a Windows path may read as a key.
    const repoDir = tempDir("tv-repo-");
    const repo = realpathSync(repoDir.path);
    const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, env });
    git("init", "-q", "-b", "main");
    git(
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@example.invalid",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "first",
    );
    writeFileSync(
      join(home.path, "config.json"),
      JSON.stringify({ projects: [{ id: "repo", name: "Repo", roots: [repo] }] }),
      { mode: 0o600 },
    );
    const serve = await startServe(
      home.path,
      await freePort(),
      () => new Date("2026-10-30T09:00:00Z"),
    );
    try {
      // project.created, then git.commit and git.ref_moved for main.
      await vi.waitFor(
        async () => {
          const list = await cli(["project", "list", "--home", home.path, "--url", serve.url]);
          expect(list.stdout).toMatch(/^repo\tRepo\t.*\t3$/m);
        },
        { timeout: 15_000, interval: 200 },
      );
    } finally {
      expect(await serve.stop()).toBe(0);
      home.remove();
      repoDir.remove();
    }
  }, 20_000);
});
