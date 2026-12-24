import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Builds apps/cli/hooks/context-filter.mjs, the one file the context hooks run. It is committed, so
// neither an install nor a release runs a bundler for it. A CLI test fails when it is out of date.

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SOURCE = "apps/cli/src/hooks/context-filter.mjs";
const OUTPUT = "apps/cli/hooks/context-filter.mjs";

interface RolldownApi {
  rolldown(options: unknown): Promise<{
    close(): Promise<void>;
    generate(options: unknown): Promise<{ output: { code?: string }[] }>;
  }>;
}

export async function buildContextFilter(): Promise<string> {
  const vite = createRequire(join(ROOT, "apps/web/package.json")).resolve("vite/package.json");
  const rolldownPath = createRequire(vite).resolve("rolldown");
  const { rolldown } = (await import(pathToFileURL(rolldownPath).href)) as RolldownApi;
  const bundle = await rolldown({
    input: join(ROOT, SOURCE),
    cwd: ROOT,
    platform: "node",
    external: [/^node:/],
  });
  try {
    const { output } = await bundle.generate({
      format: "esm",
      codeSplitting: false,
      banner: `// Generated from ${SOURCE}. Do not edit. Run \`node scripts/release/src/context-filter.ts\`.`,
    });
    const code = output[0]?.code;
    if (output.length !== 1 || code === undefined) throw new Error("Expected one bundle.");
    return code;
  } finally {
    await bundle.close();
  }
}

if (import.meta.main) writeFileSync(join(ROOT, OUTPUT), await buildContextFilter());
