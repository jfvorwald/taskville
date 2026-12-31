// What the packaged app takes on its command line: the two options of `pnpm desktop` and what a
// screen may need. Everything else is refused, debugging and the switches that name a program to
// run among them. Chromium reads a few switches before any script runs; who writes the command line
// can start any program without the app, so this closes what the app would do with it.

/** A switch the app passes to itself belongs here, or the packaged app refuses to start with it. */
const TAKEN = [
  "home",
  "port",
  "user-data-dir",
  "ozone-platform",
  "ozone-platform-hint",
  "ozone-override-screen-size",
];

/**
 * Chromium takes white space off an argument before it reads it. This is every kind it takes on any
 * system; `\s` alone misses U+0085.
 */
const BEFORE = /^[\s\u0085]+/;

/** The first argument that is a switch the app does not take. `args` are without the program. */
export function refusedSwitch(args: readonly string[], platform: string): string | undefined {
  // Chromium's own reading: one dash does as well as two, and Windows takes a slash and any case.
  const prefix = platform === "win32" ? /^(--|-|\/)/ : /^(--|-)/;
  return args.find((given) => {
    const arg = given.replace(BEFORE, "");
    const dashes = prefix.exec(arg)?.[0];
    if (dashes === undefined || arg === "--") return false;
    if (platform === "darwin" && /^-psn_\d+_\d+$/.test(arg)) return false;
    const name = arg.slice(dashes.length).split("=")[0] as string;
    return !TAKEN.includes(platform === "win32" ? name.toLowerCase() : name);
  });
}
