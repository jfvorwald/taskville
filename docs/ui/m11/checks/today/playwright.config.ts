import { resolve } from "node:path";
import { REPO } from "../../../../../tests/e2e/permission/harness.ts";
import { defineConfig } from "../../../../../tests/e2e/web/playwright.ts";

export default defineConfig({
  testDir: ".",
  testMatch: "capture.spec.ts",
  workers: 1,
  retries: 0,
  timeout: 120_000,
  reporter: "list",
  outputDir: resolve(REPO, "node_modules/.cache/m11-capture-results"),
  use: {
    browserName: "chromium",
    headless: true,
    launchOptions: {
      args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    },
  },
});
