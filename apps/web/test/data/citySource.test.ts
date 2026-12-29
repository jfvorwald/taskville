import { afterEach, describe, expect, it, vi } from "vitest";
import { createCityStore } from "../../src/data/city.ts";
import { engineSource, UNTIMED } from "../../src/data/citySource.ts";
import { compareTimestamps } from "../../src/data/domain.ts";
import { SESSION_HEADER } from "../../src/pairing/pair.ts";

// M12.02: the engine as one source of the city. All data is invented.

/** Every request, and an answer for the project list; the city stream is never answered. */
function engine(listed: () => Response) {
  const asked: { url: string; secret: string | null; signal: AbortSignal }[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const signal = init.signal as AbortSignal;
    asked.push({ url, secret: new Headers(init.headers).get(SESSION_HEADER), signal });
    if (url === "/v1/projects") return Promise.resolve(listed());
    return new Promise<Response>((_, reject) => {
      signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
  });
  return asked;
}

const start = (audience: { selected?: string; observer: boolean }) =>
  engineSource({ secret: "s3", surface: "browser" }).start(createCityStore(), audience);

afterEach(() => vi.unstubAllGlobals());

describe("the engine's source", () => {
  it("follows one city stream under the pairing, and again when the focus changes", async () => {
    const asked = engine(() => new Response("{}"));
    const feed = start({ observer: false });
    await expect.poll(() => asked.length).toBe(1);
    feed.setAudience({ selected: "alpha", observer: false });
    await expect.poll(() => asked.length).toBe(2);
    expect(asked.map(({ url, secret }) => [url, secret])).toEqual([
      ["/v1/attention/events?view=city", "s3"],
      ["/v1/attention/events?view=city&selected=alpha", "s3"],
    ]);
    feed.stop();
    await expect.poll(() => asked.every((one) => one.signal.aborted)).toBe(true);
  });

  it("says what the engine lists, and nothing where it cannot", async () => {
    const projects = [{ id: "alpha", lastEventAt: null, head: 0 }];
    let answer = () => new Response(JSON.stringify({ projects }));
    const asked = engine(() => answer());
    const feed = start({ observer: false });
    const signal = new AbortController().signal;
    expect(await feed.listed?.(signal)).toEqual(projects);
    expect(asked.find((one) => one.url === "/v1/projects")?.secret).toBe("s3");
    answer = () => new Response("", { status: 503 });
    expect(await feed.listed?.(signal)).toBeUndefined();
    answer = () => new Response("not json");
    expect(await feed.listed?.(signal)).toBeUndefined();
    feed.stop();
  });
});

describe("the time of a request that was not told", () => {
  it("is a timestamp, after every one a request can carry", () => {
    expect(compareTimestamps(UNTIMED, "9999-12-31T23:59:58Z")).toBe(1);
  });
});
