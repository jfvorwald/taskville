// node docs/ui/m11/checks/B/beside.mjs <picture.png> <out.jpg>
// The accepted cyberpunk quadrant on the left, this design on the right, at one height.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch } from "./shoot.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const [mine, out] = process.argv.slice(2);
const uri = (path) => `data:image/png;base64,${readFileSync(path).toString("base64")}`;
const browser = await launch();
const tab = await browser.newPage({ viewport: { width: 1960, height: 680 } });
await tab.setContent(`<body style="margin:0;display:flex;gap:8px;background:#000">
<div style="width:1037px;height:680px;overflow:hidden"><img src="${uri(join(repo, "docs/ui/01-minimal-3d-city.png"))}" style="width:2074px"></div>
<div style="width:915px;height:680px;overflow:hidden"><img src="${uri(mine)}" style="height:680px"></div>`);
await tab.waitForTimeout(300);
await tab.screenshot({ path: out, type: "jpeg", quality: 82 });
await browser.close();
