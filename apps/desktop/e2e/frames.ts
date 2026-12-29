// Electron's main file for one measurement: the real app, with nothing of Playwright in it. Under
// Playwright a page goes on saying it is visible whatever its window does, so frames are asked for.
// tray.test.ts starts it and reads the line it prints.
import { app, BrowserWindow } from "electron";
import "../src/shell/main.ts";

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const run = <T>(window: BrowserWindow, script: string): Promise<T> =>
  window.webContents.executeJavaScript(script) as Promise<T>;

/** The city's window, once its page says it is paired. */
async function city(): Promise<BrowserWindow> {
  for (;;) {
    const window = BrowserWindow.getAllWindows().find((one) => one.isVisible());
    const paired = window?.webContents.getURL().startsWith("http://127.0.0.1:")
      ? await run<boolean>(window, 'document.documentElement.dataset.session === "paired"')
      : false;
    if (window !== undefined && paired) return window;
    await wait(200);
  }
}

/** Frames the page is given in a second, after a moment to settle. */
async function drawn(window: BrowserWindow): Promise<number> {
  const count = () => run<number>(window, "window.frames_");
  await wait(500);
  const before = await count();
  await wait(1000);
  return (await count()) - before;
}

async function measure(): Promise<void> {
  const window = await city();
  await run(
    window,
    "window.frames_ = 0; requestAnimationFrame(function tick() { window.frames_++; requestAnimationFrame(tick); })",
  );
  const front = await drawn(window);
  window.close();
  const closed = await drawn(window);
  app.emit("activate");
  const back = await drawn(window);
  window.minimize();
  const minimized = await drawn(window);
  process.stdout.write(`FRAMES ${JSON.stringify({ front, closed, back, minimized })}\n`);
  app.quit();
}

// A probe that hangs must not stay behind.
setTimeout(() => app.exit(2), 60_000);
void app.whenReady().then(measure);
