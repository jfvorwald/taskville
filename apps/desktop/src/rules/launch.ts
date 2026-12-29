// What `pnpm desktop` hands to Electron: the app's own two options and nothing else, so that a
// switch such as `--remote-debugging-port` does not get to Chromium this way.
import { resolve } from "node:path";

/** `from` is where the person is: a relative `--home` is meant from there. */
export function launchArgs(
  argv: readonly string[],
  from: string,
): { args: string[]; ignored: string[] } {
  const args: string[] = [];
  const ignored: string[] = [];
  const value = (name: string, given: string) => (name === "--home" ? resolve(from, given) : given);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const [name = "", ...rest] = arg.split("=");
    const next = argv[i + 1];
    if (arg === "--") continue;
    if (name !== "--home" && name !== "--port") ignored.push(arg);
    // An empty home would be the folder the person is in.
    else if (arg === `${name}=`) ignored.push(arg);
    else if (rest.length === 0 && next === "") {
      ignored.push(arg);
      i++;
    } else if (rest.length > 0) args.push(`${name}=${value(name, rest.join("="))}`);
    else if (next === undefined || next.startsWith("-")) ignored.push(arg);
    else {
      args.push(name, value(name, next));
      i++;
    }
  }
  return { args, ignored };
}
