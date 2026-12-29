// M12.06: what the watch page sets up before anything else is read. A strict content security
// policy has no `unsafe-eval`, and a browser reports even a `Function` call that is caught.
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

it("lets no schema try to build code, whatever it then reads", async () => {
  const built: unknown[][] = [];
  const watched = new Proxy(Function, {
    construct(target, args) {
      built.push(args);
      return Reflect.construct(target, args);
    },
  });
  vi.stubGlobal("window", { localStorage: null });
  vi.stubGlobal("Function", watched);
  // The page's own order: `main.tsx` imports this before anything that has a schema.
  await import("../../src/watch/install.ts");
  const { watchRigSchema } = await import("../../../../packages/protocol/src/index.ts");
  const rig = { name: "Paper Tern", online: false };
  expect(watchRigSchema.safeParse(rig).success).toBe(true);
  expect(built).toEqual([]);
});
