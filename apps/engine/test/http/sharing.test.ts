// `/health` says whether something is shared with others (M12.05), so that the local page can show
// it. The engine only says what it is told: nobody can set it, and no credential gains a right.

import { describe, expect, it } from "vitest";
import { BRIDGE_TOKEN, bearer, CLI_TOKEN, makeApp, sessionHeaders } from "./helpers.ts";

const SINCE = "2026-12-27T10:00:00.000Z";
const RUN = "00000000-0000-4000-8000-000000000001";
const SHARED = { since: SINCE, run: RUN };

async function health(options: Parameters<typeof makeApp>[0], session = false) {
  const { app, pairing } = makeApp(options);
  const headers = session
    ? sessionHeaders(pairing.exchange(pairing.issueCode()) as string)
    : bearer(CLI_TOKEN);
  const response = await app.request("/health", { headers });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe("GET /health sharing", () => {
  it.each([false, true])(
    "says since when and of which run, to a paired browser too (%s)",
    async (session) => {
      const { body } = await health({ sharing: () => SHARED }, session);
      expect(body.sharing).toEqual(SHARED);
    },
  );

  it("says nothing where nothing is shared, or nothing can be", async () => {
    for (const options of [{ sharing: () => undefined }, {}]) {
      const { status, body } = await health(options);
      expect(status).toBe(200);
      expect(Object.keys(body)).not.toContain("sharing");
    }
  });

  it("is asked anew each time", async () => {
    let on = false;
    const { app } = makeApp({ sharing: () => (on ? SHARED : undefined) });
    const ask = async () =>
      (
        (await (await app.request("/health", { headers: bearer(CLI_TOKEN) })).json()) as {
          sharing?: unknown;
        }
      ).sharing;
    expect(await ask()).toBeUndefined();
    on = true;
    expect(await ask()).toEqual(SHARED);
  });

  it("copies the time and the run alone, whatever else it is given", async () => {
    const more = { ...SHARED, relay: "http://127.0.0.1:4790", pid: 1 };
    const { body } = await health({ sharing: () => more });
    expect(body.sharing).toEqual(SHARED);
  });

  it("is not told to the bridge token, nor without a credential", async () => {
    const { app } = makeApp({ sharing: () => SHARED });
    for (const headers of [bearer(BRIDGE_TOKEN), { Host: bearer(CLI_TOKEN).Host as string }]) {
      const response = await app.request("/health", { headers });
      expect([401, 403]).toContain(response.status);
      expect(await response.text()).not.toContain(SINCE);
    }
  });
});
