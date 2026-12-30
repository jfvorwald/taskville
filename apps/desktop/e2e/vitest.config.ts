import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Windows may hand out the temporary folder by its short name (RUNNER~1), and Taskville answers
// with the long one. The tests work under the long one.
if (process.platform === "win32") {
  process.env.TEMP = process.env.TMP = realpathSync.native(tmpdir());
}

// The real app against real engines: `pnpm test:desktop`, not part of `pnpm check`.
export default defineConfig({
  test: {
    root: fileURLToPath(new URL("./", import.meta.url)),
    include: ["*.test.ts"],
    // One waits out two of the app's own limits, 45 s on any machine. This is there to end a hang.
    testTimeout: 120_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
