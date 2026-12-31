// `node apps/desktop/scripts/release/main.ts prepare|checksum|stage|publish <dir>`: the steps of
// .github/workflows/desktop-release.yml (release.ts). They take what they need from the environment.
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { command } from "./release.ts";

const [name = "", ...args] = process.argv.slice(2);
try {
  command(name, {
    env: process.env,
    args,
    root: fileURLToPath(new URL("../../../../", import.meta.url)),
    home: homedir(),
    system: `${process.platform}-${process.arch}`,
    gh: (given) =>
      execFileSync("gh", given, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }),
    say: (line) => console.log(line),
  });
} catch (error) {
  console.error(`desktop release: ${(error as Error).message}`);
  process.exitCode = 1;
}
