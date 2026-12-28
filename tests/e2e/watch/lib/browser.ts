// Playwright's Chromium, as the browser test uses it. Playwright is a dependency of apps/web alone
// (tests/e2e/web finds it the same way), and its types do not resolve from here, so what is used of
// it is written down below.

import { createRequire } from "node:module";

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
) as { chromium: { launch(options: { args: string[] }): Promise<Browser> } };

/** Headless, drawing in software, and through no proxy. */
export const launchChromium = (): Promise<Browser> =>
  chromium.launch({
    args: [
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--no-proxy-server",
    ],
  });
