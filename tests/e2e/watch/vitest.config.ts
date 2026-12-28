// The rehearsal's checks (M12.07): `pnpm rehearse:watch --check`. Each file has its own engine,
// relay and publisher, so they run side by side, at most four at a time.

import { join } from "node:path";
import { defineConfig } from "vitest/config";
import { dropProxy } from "./lib/direct.ts";

// The workers are started after this and take what is left.
dropProxy(process.env);

export default defineConfig({
  test: {
    root: join(import.meta.dirname, "..", "..", ".."),
    // The browser's part runs by itself: `--browser`.
    include:
      process.env.REHEARSAL_BROWSER === "1"
        ? ["tests/e2e/watch/**/*.browser.ts"]
        : ["tests/e2e/watch/**/*.test.ts"],
    setupFiles: ["tests/e2e/watch/lib/interrupt.ts"],
    maxWorkers: 4,
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
});
