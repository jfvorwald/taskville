// The rehearsal's checks (M12.07): `pnpm rehearse:watch --check`. Each file has its own engine,
// relay and publisher, so they run side by side, at most four at a time.

import { join } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    root: join(import.meta.dirname, "..", "..", ".."),
    include: ["tests/e2e/watch/**/*.test.ts"],
    maxWorkers: 4,
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
});
