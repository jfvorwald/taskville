import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The real app against real engines: `pnpm test:desktop`, not part of `pnpm check`.
export default defineConfig({
  test: {
    root: fileURLToPath(new URL("./", import.meta.url)),
    include: ["*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
