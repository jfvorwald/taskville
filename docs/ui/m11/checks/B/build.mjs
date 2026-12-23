// node docs/ui/m11/checks/B/build.mjs
// Bundles the page, the fixture and the fonts into docs/ui/m11/B.html. No network at build or run.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { collect } from "./src/data.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../../../../..");
const web = createRequire(join(repo, "apps/web/package.json"));
const vite = createRequire(web.resolve("vite/package.json"));
const { build } = vite("esbuild");
const three = realpathSync(join(repo, "apps/web/node_modules/three"));
const read = (path) => readFileSync(join(here, "src", path), "utf8");

const bundle = await build({
  entryPoints: [join(here, "src/main.js")],
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  legalComments: "none",
  write: false,
  metafile: true,
  alias: {
    three: join(three, "build/three.module.js"),
    "three/addons": join(three, "examples/jsm"),
    "@taskville/protocol": join(repo, "packages/protocol/src/index.ts"),
  },
});
const script = bundle.outputFiles[0].text;
const used = new Set(
  Object.entries(Object.values(bundle.metafile.outputs)[0].inputs)
    .filter(([, v]) => v.bytesInOutput > 0)
    .flatMap(([path]) => path.match(/node_modules\/(?!\.pnpm)([^/]+)\//)?.[1] ?? []),
);

const fonts = [
  ["Barlow", 400, "barlow-400-normal-latin"],
  ["Barlow", 500, "barlow-500-normal-latin"],
  ["Barlow", 600, "barlow-600-normal-latin"],
  ["IBM Plex Mono", 400, "ibm-plex-mono-400-normal-latin"],
  ["Newsreader", "200 800", "newsreader-latin-opsz-normal"],
]
  .map(([family, weight, file]) => {
    const body = readFileSync(join(here, "src/fonts", `${file}.woff2`)).toString("base64");
    return `@font-face{font-family:"${family}";font-weight:${weight};font-display:block;src:url(data:font/woff2;base64,${body}) format("woff2")}`;
  })
  .join("\n");

const licenses = [["three.js", readFileSync(join(three, "LICENSE"), "utf8")]];
for (const name of used) {
  if (name === "three") continue;
  const at = Object.keys(bundle.metafile.inputs).find((p) => p.includes(`/node_modules/${name}/`));
  const dir = join(
    repo,
    at.slice(0, at.lastIndexOf(`/node_modules/${name}/`)),
    "node_modules",
    name,
  );
  licenses.push([name, readFileSync(join(dir, "LICENSE"), "utf8")]);
}
licenses.push(
  ["Barlow (font)", read("fonts/LICENSE-barlow.txt")],
  ["IBM Plex Mono (font)", read("fonts/LICENSE-ibmplexmono.txt")],
  ["Newsreader (font)", read("fonts/LICENSE-newsreader.txt")],
);
const notice = `<!--\nThird-party software and fonts in this file\n\n${licenses
  .map(([name, text]) => `=== ${name} ===\n${text.trim()}`)
  .join("\n\n")
  .replaceAll("--", "- -")}\n-->`;

// Functions as replacements, so "$&" inside the bundle stays as it is.
const page = read("page.html")
  .replace("/*FONTS*/", () => fonts)
  .replace("/*STYLES*/", () => read("styles.css"))
  .replace("/*DATA*/", () => JSON.stringify(collect()).replaceAll("<", "\\u003c"))
  .replace("<!--LICENSES-->", () => notice)
  .replace(
    "<script>/*SCRIPT*/",
    () => `<script type="module">${script.replaceAll("</script", "<\\/script")}`,
  );
writeFileSync(join(repo, "docs/ui/m11/B.html"), page);
console.log(
  `B.html ${(page.length / 1024).toFixed(0)} KB, bundled: ${[...used].join(", ") || "none"}`,
);
