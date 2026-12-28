// Playwright's Chromium, as the browser test uses it. Playwright is a dependency of apps/web alone
// (tests/e2e/web finds it the same way), and its types do not resolve from here, so what is used of
// it is written down below.

import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { childEnv } from "./proc.ts";

export interface Page {
  on(event: "console", heard: (message: { type(): string; text(): string }) => void): void;
  on(event: "pageerror", heard: (error: Error) => void): void;
  on(event: "request", heard: (request: { url(): string }) => void): void;
  goto(url: string): Promise<unknown>;
  locator(selector: string): {
    innerText(): Promise<string>;
    evaluateAll<T>(read: (items: { textContent: string | null }[]) => T): Promise<T>;
  };
  evaluate<T>(script: string): Promise<T>;
  screenshot(options: { path: string }): Promise<unknown>;
  context(): Context;
}

export interface Context {
  addInitScript(script: string): Promise<unknown>;
  newPage(): Promise<Page>;
  close(): Promise<void>;
}

export interface Browser {
  newContext(options: { viewport: { width: number; height: number } }): Promise<Context>;
  close(): Promise<void>;
}

const { chromium } = createRequire(import.meta.url)(
  "../../../../apps/web/node_modules/playwright/index.js",
) as { chromium: { launch(options: LaunchOptions): Promise<Browser> } };

interface LaunchOptions {
  args: string[];
  env: Record<string, string>;
  handleSIGINT: boolean;
  handleSIGTERM: boolean;
  handleSIGHUP: boolean;
}

/**
 * Headless, drawing in software, through no proxy, with a throwaway home, caches and temp folder.
 * A signal is the rehearsal's to handle: it closes the browser with the rest of its stack.
 */
export async function launchChromium(dir: string): Promise<Browser> {
  // Playwright would note beside the installed browser that this computer can run it.
  process.env.PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "1";
  const env = childEnv(dir);
  const home = env.HOME as string;
  const libraries = process.env.LD_LIBRARY_PATH;
  // Playwright makes the browser's profile in this process's temp folder, and only a browser that is
  // closed takes it away again. In `dir` it also goes when the run is interrupted.
  const temp = join(dir, "browser-tmp");
  mkdirSync(temp, { recursive: true });
  const before = process.env.TMPDIR;
  process.env.TMPDIR = temp;
  const launched = chromium.launch({
    args: [
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--no-proxy-server",
    ],
    env: {
      ...env,
      TMPDIR: temp,
      XDG_CACHE_HOME: join(home, ".cache"),
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_DATA_HOME: join(home, ".local", "share"),
      ...(libraries === undefined ? {} : { LD_LIBRARY_PATH: libraries }),
    },
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  });
  try {
    return await launched;
  } finally {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
  }
}
