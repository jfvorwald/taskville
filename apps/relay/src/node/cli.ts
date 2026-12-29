// `relay add | cancel | list | export | serve`. A rig's key goes to the output once and nowhere else.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { addresses } from "../signin.ts";
import { KeysError, keysFile } from "./keys-file.ts";
import { RigsError, rigsFile } from "./rigs-file.ts";
import { LOOPBACK_ADDRESS, serveRelay } from "./serve.ts";

export const DEFAULT_PORT = 4790;

const USAGE = `Usage:
  relay add <name>          add a rig and show its key, once
  relay cancel <name>       end a rig's key and take it out of the view
  relay list                the rigs and when each was last heard
  relay export              the rigs as the RIGS secret of a hosted relay: names and digests,
                            never a key
  relay serve --keys <file> [--port <n>]
                            listen on 127.0.0.1 (port ${DEFAULT_PORT}; 0 or 1024 and up)

  --keys is a local file of the public keys sign-ins are checked with, as {"keys": [...]}.
  Nothing is fetched from anywhere.

Environment:
  RELAY_HOME             folder of the rigs file (default ~/.taskville-relay)
  ACCESS_TEAM_DOMAIN     <team>.cloudflareaccess.com
  ACCESS_AUD             the Access application's audience tag
  ACCESS_ALLOWED_EMAILS  who may look, separated by commas; nobody if empty

The keys file is read once, at the start. A change of it, or of these, needs a restart, which
ends every view. An open view ends after 10 minutes at the latest and comes back through the
sign-in.`;

const PROBLEMS: Record<RigsError["code"], string> = {
  bad_name: "A name is 1 to 24 characters that can all be seen.",
  taken: "A rig already has that name.",
  full: "There is no room for another rig. Cancel one first.",
  unknown: "No rig has that name.",
  unreadable: "The rigs file cannot be read. It was not changed.",
  unsafe: "The rigs file cannot be trusted. It was not used.",
  locked: "The rigs file is in use.",
};

export interface Io {
  env: Record<string, string | undefined>;
  /** The system it runs on, where a test names another. */
  platform?: string;
  out(line: string): void;
  err(line: string): void;
  /** Resolves when the server is told to stop. */
  stopped(): Promise<void>;
}

async function serveCommand(path: string, { port, keys }: Serve, io: Io): Promise<void> {
  const { ACCESS_TEAM_DOMAIN, ACCESS_AUD, ACCESS_ALLOWED_EMAILS } = io.env;
  const allowed = addresses(ACCESS_ALLOWED_EMAILS);
  const stopped = io.stopped();
  const relay = await serveRelay({
    rigsPath: path,
    port,
    access: { teamDomain: ACCESS_TEAM_DOMAIN, audience: ACCESS_AUD, fetch: await keysFile(keys) },
    allowed: () => allowed,
    log: (code, count) => io.out(`${code} ${count}`),
  });
  if (!ACCESS_TEAM_DOMAIN || !ACCESS_AUD || allowed.length === 0) {
    io.out("Nobody can look: set ACCESS_TEAM_DOMAIN, ACCESS_AUD and ACCESS_ALLOWED_EMAILS.");
  }
  io.out(`Relay on http://${LOOPBACK_ADDRESS}:${relay.port}`);
  await stopped;
  await relay.close();
}

interface Serve {
  port: number;
  keys: string;
}

/** The arguments of `serve`, or undefined when they are not ones it takes. */
function serveArguments(args: string[]): Serve | undefined {
  try {
    const { values } = parseArgs({
      args,
      options: { port: { type: "string" }, keys: { type: "string" } },
    });
    const { port = String(DEFAULT_PORT), keys } = values;
    const number = /^\d{1,5}$/.test(port) ? Number(port) : Number.NaN;
    // Not the system's ports: on 80 a browser leaves the port out of Host, and it would be refused.
    if (!keys || !(number === 0 || (number >= 1024 && number <= 65_535))) return undefined;
    return { port: number, keys };
  } catch {
    return undefined;
  }
}

export async function runCli(args: readonly string[], io: Io): Promise<number> {
  // Its rigs and keys files are guarded by file modes, which Windows does not have.
  if ((io.platform ?? process.platform) === "win32") {
    io.err("The self-hosted relay is not offered on Windows yet; run it on Linux or macOS.");
    return 1;
  }
  const [command, ...rest] = args;
  const path = join(io.env.RELAY_HOME || join(homedir(), ".taskville-relay"), "rigs.json");
  const rigs = rigsFile(path);
  const [name] = rest;
  const serve = command === "serve" ? serveArguments(rest) : undefined;
  try {
    if (command === "add" && name !== undefined && rest.length === 1) {
      io.out(await rigs.add(name));
      io.err("Added. This key is shown once: give it to the rig. It is not kept here.");
    } else if (command === "cancel" && name !== undefined && rest.length === 1) {
      await rigs.cancel(name);
      io.err("Cancelled.");
    } else if (command === "list" && rest.length === 0) {
      for (const rig of await rigs.list()) {
        io.out(`${rig.name}  ${rig.rig}  ${rig.lastHeard ?? "never heard"}`);
      }
    } else if (command === "export" && rest.length === 0) {
      // Piped into the secret. With a wrong RELAY_HOME an empty list would cancel every rig.
      if (!existsSync(path)) {
        io.err("No rigs file in RELAY_HOME: nothing to export.");
        return 1;
      }
      const list = (await rigs.list()).map(({ rig, name, sha256 }) => ({ rig, name, sha256 }));
      io.out(JSON.stringify({ rigs: list }));
    } else if (serve !== undefined) {
      await serveCommand(path, serve, io);
    } else {
      io.err(USAGE);
      return 2;
    }
    return 0;
  } catch (error) {
    // A code or words of our own: an error's message may hold a path or what was typed.
    if (error instanceof RigsError) io.err(error.detail ?? PROBLEMS[error.code]);
    else if (error instanceof KeysError) io.err(error.message);
    else io.err(`Failed: ${(error as NodeJS.ErrnoException).code ?? "internal"}`);
    return 1;
  }
}
