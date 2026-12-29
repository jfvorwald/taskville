import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The finished build, made twice: `pnpm test:desktop-build`, not part of `pnpm check`.
export default defineConfig({
  test: {
    root: fileURLToPath(new URL("./", import.meta.url)),
    include: ["*.test.ts"],
    testTimeout: 600_000,
    hookTimeout: 600_000,
  },
});
