// The app asks its own engine to stop on the port of Electron's utility process: Windows has no
// signal to ask with, and a kill there leaves the record, the lock and any held request.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const CLI = fileURLToPath(new URL("../../cli/src/main.ts", import.meta.url));
const PARENT_PORT = new URL("../e2e/parent-port.ts", import.meta.url).href;

const scratch = mkdtempSync(join(tmpdir(), "tv-stop-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const freePort = () =>
  new Promise<number>((done) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });

describe("an engine whose parent holds its port", () => {
  it("stops cleanly when asked, and at no other message", async () => {
    const home = join(scratch, "home");
    const port = await freePort();
    const child = spawn(
      process.execPath,
      ["--import", PARENT_PORT, CLI, "serve", "--headless", "--home", home, "--port", `${port}`],
      { stdio: ["ignore", "pipe", "pipe", "ipc"] },
    );
    let out = "";
    child.stdout?.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr?.resume();
    const exited = new Promise<number | null>((done) => child.once("exit", done));
    try {
      await expect.poll(() => out, { timeout: 30_000 }).toContain("#pair=");
      for (const other of ["stop ", "STOP", { stop: true }, null]) child.send(other);
      await new Promise((done) => setTimeout(done, 1000));
      expect(out).not.toContain("Taskville engine stopped");
      expect(existsSync(join(home, "engine.json"))).toBe(true);

      child.send("stop");
      expect(await exited).toBe(0);
      expect(out).toContain("Taskville engine stopped");
      expect(existsSync(join(home, "engine.json"))).toBe(false);
      expect(existsSync(join(home, "engine.lock"))).toBe(false);
    } finally {
      child.kill("SIGKILL");
    }
  }, 60_000);
});
