// `relay add | cancel | list | serve`. A rig's key goes to the output once and nowhere else.

import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { RigsError, rigsFile } from "./rigs-file.ts";
import { LOOPBACK_ADDRESS, serveRelay } from "./serve.ts";

export const DEFAULT_PORT = 4790;

const USAGE = `Usage:
  relay add <name>          add a rig and show its key, once
  relay cancel <name>       end a rig's key and take it out of the view
  relay list                the rigs and when each was last heard
  relay serve [--port <n>]  listen on 127.0.0.1 (port ${DEFAULT_PORT})

Environment:
  RELAY_HOME             folder of the rigs file (default ~/.taskville-relay)
  ACCESS_TEAM_DOMAIN     <team>.cloudflareaccess.com
  ACCESS_AUD             the Access application's audience tag
  ACCESS_ALLOWED_EMAILS  who may look, separated by commas; nobody if empty`;

const PROBLEMS: Record<RigsError["code"], string> = {
  bad_name: "A name is 1 to 24 characters that can all be seen.",
  taken: "A rig already has that name.",
  full: "There is no room for another rig. Cancel one first.",
  unknown: "No rig has that name.",
  unreadable: "The rigs file cannot be read. It was not changed.",
  locked: "The rigs file is in use. If no other relay command runs, remove rigs.json.lock.",
};

export interface Io {
  env: Record<string, string | undefined>;
  out(line: string): void;
  err(line: string): void;
  /** Resolves when the server is told to stop. */
  stopped(): Promise<void>;
}

async function serveCommand(path: string, port: number, io: Io): Promise<void> {
  const { ACCESS_TEAM_DOMAIN, ACCESS_AUD, ACCESS_ALLOWED_EMAILS } = io.env;
  const allowed = (ACCESS_ALLOWED_EMAILS ?? "")
    .split(",")
    .map((address) => address.trim())
    .filter((address) => address !== "");
  const stopped = io.stopped();
  const relay = await serveRelay({
    rigsPath: path,
    port,
    access: { teamDomain: ACCESS_TEAM_DOMAIN, audience: ACCESS_AUD },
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

function portOf(args: string[]): number | undefined {
  try {
    const { values } = parseArgs({ args, options: { port: { type: "string" } } });
    const port = values.port ?? String(DEFAULT_PORT);
    return /^\d{1,5}$/.test(port) && Number(port) <= 65_535 ? Number(port) : undefined;
  } catch {
    return undefined;
  }
}

export async function runCli(args: readonly string[], io: Io): Promise<number> {
  const [command, ...rest] = args;
  const path = join(io.env.RELAY_HOME || join(homedir(), ".taskville-relay"), "rigs.json");
  const rigs = rigsFile(path);
  const [name] = rest;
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
    } else if (command === "serve" && portOf(rest) !== undefined) {
      await serveCommand(path, portOf(rest) as number, io);
    } else {
      io.err(USAGE);
      return 2;
    }
    return 0;
  } catch (error) {
    // A code or words of our own: an error's message may hold a path or what was typed.
    if (error instanceof RigsError) io.err(PROBLEMS[error.code]);
    else io.err(`Failed: ${(error as NodeJS.ErrnoException).code ?? "internal"}`);
    return 1;
  }
}
