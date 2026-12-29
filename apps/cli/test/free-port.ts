// A port for an engine that a test starts, for the tests of both apps. `listen(0)` gives a number
// from the range the system hands out by itself, so between letting it go and the engine opening it
// a neighbouring test, or an outgoing connection, can be given the same one.
import { randomInt } from "node:crypto";
import { createServer, type Server } from "node:net";

/** Below what any system hands out: Linux from 32768 on, macOS and Windows from 49152 on. */
const draw = (): number => randomInt(15_000, 32_001);

/** A server that holds a drawn port. Windows keeps some ranges for itself and says EACCES. */
async function holding(pick: () => number): Promise<Server> {
  for (let tries = 1; ; tries++) {
    const server = createServer();
    const error = await new Promise<NodeJS.ErrnoException | undefined>((done) => {
      server.once("error", done);
      server.listen(pick(), "127.0.0.1", () => done(undefined));
    });
    if (error === undefined) return server;
    if (tries === 100 || (error.code !== "EADDRINUSE" && error.code !== "EACCES")) throw error;
  }
}

/** `count` distinct ports, all held open together so none repeats. */
export async function freePorts(count: number, pick: () => number = draw): Promise<number[]> {
  const servers: Server[] = [];
  try {
    for (let i = 0; i < count; i++) servers.push(await holding(pick));
    return servers.map((server) => (server.address() as { port: number }).port);
  } finally {
    await Promise.all(servers.map((server) => new Promise((done) => server.close(done))));
  }
}

/** A port that was free a moment ago (the engine needs a fixed port for its Host check). */
export async function freePort(): Promise<number> {
  const [port] = await freePorts(1);
  return port as number;
}
