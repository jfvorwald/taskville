import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { configDefaults, defineConfig } from "vitest/config";

const names = ["protocol", "domain", "adapters", "demo"].map((n) => `packages/${n}`);
const apps = ["engine", "cli", "web", "relay", "desktop"].map((n) => `apps/${n}`);
const deploys = ["staging"].map((n) => `deploy/${n}`);
const scripts = ["retro", "bootstrap"].map((n) => `scripts/${n}`);

const windows = process.platform === "win32";

// Windows may hand out the temporary folder by its short name (RUNNER~1), and Taskville answers
// with the long one. The tests work under the long one.
if (windows) process.env.TEMP = process.env.TMP = realpathSync.native(tmpdir());
// A Mac's temporary folder lies behind a link (/var), which the tests of the Windows rules would
// meet in the sandboxes they make. The same there.
if (process.platform === "darwin") process.env.TMPDIR = realpathSync.native(tmpdir());

/** Test files with nothing to run on Windows, by project. */
const notOnWindows: Record<string, string[]> = {
  // They run the shell scripts. The hooks on Windows are one Node program, which
  // apps/cli/test/shim/both-ways.test.ts runs by the same table.
  "apps/cli": [
    "test/shim/{claude-code-shim,codex-shim,context,interrupted-context,live-engine,otel-headers}.test.ts",
  ],
  // The self-hosted relay is not offered on Windows: it guards its files by file modes.
  "apps/relay": ["test/{cli,rigs-file,rigs-race,serve}.test.ts", "test/worker/export.test.ts"],
  "apps/web": ["test/watch/relay.test.ts"],
};

export default defineConfig({
  test: {
    projects: [...names, ...apps, ...deploys, ...scripts].map((dir) => ({
      test: {
        name: `@taskville/${dir.split("/")[1]}${dir.startsWith("deploy/") ? "-worker" : ""}`,
        root: dir,
        include: ["test/**/*.test.ts"],
        exclude: [...configDefaults.exclude, ...((windows && notOnWindows[dir]) || [])],
        // GitHub's machines take two to three times as long as a developer's, its Intel Macs up to
        // ten times, and some tests walk every way through the town. The limit is there to end a
        // test that hangs, not to time one.
        testTimeout: 60_000,
        // Clearing up after a test that writes a lot took more than 10 s on their Windows.
        hookTimeout: 60_000,
      },
    })),
  },
});
