// Build the standalone model viewer using the existing web workspace and frozen story.
import { readFileSync, writeFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { collect } from "../checks/B/src/data.mjs";
import { createStory } from "../checks/B/src/story.js";
const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, "../../../../apps/web");
const three = realpathSync(resolve(web, "node_modules/three"));
const vite = createRequire(createRequire(web + "/package.json").resolve("vite/package.json"));
const { build } = vite("esbuild");
const file = (path, encoding = "utf8") => readFileSync(resolve(here, path), encoding);
const story = createStory(collect().moments.everyday);
const { agents, projects, t } = story.at(30000);
const town = agents.map(({ id, helper, projectId, mood, tool, guess, doing }) => ({
  id,
  helper,
  projectId,
  home: projects.find((p) => p.id === projectId).home,
  spot: story.motion.at(id, t),
  mood,
  tool,
  guess,
  doing: doing.slice(0, 1),
}));
const code = await build({
  entryPoints: [resolve(here, "studio.js")],
  format: "iife",
  bundle: true,
  write: false,
  minify: true,
  target: "es2022",
  define: { TOWN: JSON.stringify(town) },
  alias: { three: three + "/build/three.module.js", "three/addons": three + "/examples/jsm" },
});
const fonts = [400, 600]
  .map(
    (w) =>
      `@font-face{font-family:Barlow;font-weight:${w};src:url(data:font/woff2;base64,${file("../checks/B/src/fonts/barlow-" + w + "-normal-latin.woff2", "base64")}) format("woff2")}`,
  )
  .join("\n");
const credits = [file(three + "/LICENSE"), file("../checks/B/src/fonts/LICENSE-barlow.txt")]
  .join("\n")
  .replaceAll("--", "- -");
const body = file("layout.html")
  .replace("/*fonts*/", () => fonts)
  .replace("/*credits*/", () => credits)
  .replace("/*program*/", () => code.outputFiles[0].text.replaceAll("</script", "<\\/script"))
  .replace(/[ \t]+$/gm, "")
  .replace(/^ +\t/gm, "\t");
writeFileSync(resolve(here, "index.html"), body);
console.log(
  "Robots ·",
  town.length,
  "agents ·",
  town.filter((a) => a.mood === "needs").length,
  "requests ·",
  body.length,
  "bytes",
);
