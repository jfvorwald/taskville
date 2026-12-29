// What `pnpm desktop` hands to Electron: the app's own two options and nothing else, so that a
// switch such as `--remote-debugging-port` does not get to Chromium this way.
import { loadConfig } from "@taskville/engine/src/config/config.ts";
import { givenHome } from "@taskville/engine/src/config/home.ts";

/**
 * `from` is where the person is: a relative `--home` is meant from there. The path is made whole and
 * no more: the app judges the home, so that its window can say why one is refused.
 */
export function launchArgs(
  argv: readonly string[],
  from: string,
): { args: string[]; ignored: string[] } {
  const args: string[] = [];
  const ignored: string[] = [];
  // The engine's own reading: a shell leaves the tilde in `--home=~/tv` as it is.
  const value = (name: string, given: string) =>
    name === "--home" ? givenHome({ flag: given, cwd: from }) : given;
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

/** `$TASKVILLE_HOME` as the command line reads it: a relative one from where the person is. */
export function launchEnv(
  env: Record<string, string | undefined>,
  from: string,
): Record<string, string | undefined> {
  if (!env.TASKVILLE_HOME) return { ...env };
  return { ...env, TASKVILLE_HOME: givenHome({ env, cwd: from }) };
}

/**
 * Where an engine started from `home` would listen; `port` is the option as given. Undefined where
 * that start would refuse the port or the home's configuration.
 */
export function lookOrigin(home: string, port: string | undefined): string | undefined {
  // Digits only, as `parsePort` of the command line has it.
  if (port !== undefined && !/^\d+$/.test(port)) return undefined;
  try {
    const wanted = port === undefined ? undefined : Number(port);
    return `http://127.0.0.1:${loadConfig({ home, port: wanted }).config.port}`;
  } catch {
    return undefined;
  }
}
