import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { freePort, freePorts } from "./helpers.ts";

// Below what any system hands out by itself (Linux from 32768, macOS and Windows from 49152), so a
// port that is let go here is not given to a neighbour or an outgoing connection by accident.
const inRange = (port: number) => port >= 15_000 && port <= 32_000;

describe("a port for an engine that a test starts", () => {
  it("is one the system does not hand out by itself", async () => {
    expect(inRange(await freePort())).toBe(true);
  });

  it("is distinct from the others asked for at once", async () => {
    const ports = await freePorts(50);
    expect(new Set(ports).size).toBe(50);
    expect(ports.every(inRange)).toBe(true);
  });

  it("is another one where the number drawn is taken", async () => {
    const taken = createServer();
    const first = await freePort();
    await new Promise<void>((done) => taken.listen(first, "127.0.0.1", done));
    const drawn = [first, first, await freePort()];
    try {
      const [port] = await freePorts(1, () => drawn.shift() as number);
      expect(port).not.toBe(first);
      expect(drawn).toEqual([]);
    } finally {
      taken.close();
    }
  });
});
