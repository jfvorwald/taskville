// node docs/ui/m11/checks/B/shoot.mjs <out dir> name=WxH?query ...
// Opens the built file straight from disk, offline, and saves one picture per argument.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const { chromium } = createRequire(join(repo, "apps/web/package.json"))("playwright");
export const page = pathToFileURL(join(repo, "docs/ui/m11/B.html")).href;

export async function launch() {
  return chromium.launch({ args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [out, ...shots] = process.argv.slice(2);
  const browser = await launch();
  for (const shot of shots) {
    const [, name, w, h, query] = shot.match(/^([\w-]+)=(\d+)x(\d+)\??(.*)$/);
    const context = await browser.newContext({
      viewport: { width: +w, height: +h },
      offline: true,
    });
    const tab = await context.newPage();
    tab.on("pageerror", (e) => console.log(name, "ERROR", e.message));
    tab.on(
      "console",
      (m) => ["error", "warning"].includes(m.type()) && console.log(name, m.text()),
    );
    await tab.goto(`${page}?${query}`);
    await tab.waitForSelector("html[data-ready]", { timeout: 20000 });
    await tab.waitForTimeout(250);
    await tab.screenshot({ path: join(out, `${name}.png`) });
    await context.close();
  }
  await browser.close();
}
