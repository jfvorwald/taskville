// `pnpm release:watch --out <folder>`: the frozen release of the hosted watch relay, from this
// checkout.

import { fileURLToPath } from "node:url";
import { buildWatchRelease } from "./watch.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const [flag, outDir, ...more] = process.argv.slice(2);

if (flag !== "--out" || outDir === undefined || outDir.startsWith("--") || more.length > 0) {
  console.error("Usage: pnpm release:watch --out <folder>");
  process.exitCode = 2;
} else {
  buildWatchRelease({ root, outDir }).then(
    (release) => console.log(`Watch release ${release.id} written to ${release.directory}`),
    (error: Error) => {
      console.error(`release: ${error.message}`);
      process.exitCode = 1;
    },
  );
}
