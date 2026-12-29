import { defineConfig } from "vitest/config";

const names = ["protocol", "domain", "adapters", "demo"].map((n) => `packages/${n}`);
const apps = ["engine", "cli", "web", "relay", "desktop"].map((n) => `apps/${n}`);
const deploys = ["staging"].map((n) => `deploy/${n}`);
const scripts = ["retro", "bootstrap"].map((n) => `scripts/${n}`);

export default defineConfig({
  test: {
    projects: [...names, ...apps, ...deploys, ...scripts].map((dir) => ({
      test: {
        name: `@taskville/${dir.split("/")[1]}${dir.startsWith("deploy/") ? "-worker" : ""}`,
        root: dir,
        include: ["test/**/*.test.ts"],
        // GitHub's machines take two to three times as long as a developer's, and some tests walk
        // every way through the town. The limit is there to end a test that hangs, not to time one.
        testTimeout: 20_000,
      },
    })),
  },
});
