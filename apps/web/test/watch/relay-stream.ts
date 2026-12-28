// A relay in memory for the watch page's tests: each request is held, and answered by hand.
// All data is invented.
import type { WatchView } from "../../../../packages/protocol/src/index.ts";

export interface Asked {
  readonly url: string;
  readonly init: RequestInit;
  readonly at: number;
  readonly aborted: () => boolean;
  /** Answers with this status and no stream. */
  answer(status: number, headers?: Record<string, string>): void;
  /** Answers as a redirect the page did not follow. */
  redirect(): void;
  /** Fails as a relay that cannot be reached does. */
  refuse(): void;
  /** Answers with a stream and returns its sender. */
  stream(headers?: Record<string, string>): Stream;
}

export interface Stream {
  view(view: WatchView | { rigs: unknown[] }): void;
  write(text: string): void;
  comment(): void;
  end(): void;
  drop(): void;
  readonly cancelled: () => boolean;
}

export function fakeRelay() {
  const asked: Asked[] = [];
  const fetcher = (url: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    let resolve!: (response: Response) => void;
    let reject!: (error: unknown) => void;
    const answered = new Promise<Response>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    const signal = init.signal as AbortSignal | undefined;
    signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    const stream = (headers: Record<string, string> = {}): Stream => {
      const encoder = new TextEncoder();
      let out!: ReadableStreamDefaultController<Uint8Array>;
      let cancelled = false;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          out = controller;
        },
        cancel() {
          cancelled = true;
        },
      });
      signal?.addEventListener("abort", () => {
        if (cancelled) return;
        cancelled = true;
        out.error(new DOMException("aborted", "AbortError"));
      });
      resolve(new Response(body, { headers: { "content-type": "text/event-stream", ...headers } }));
      const write = (text: string) => {
        if (!cancelled) out.enqueue(encoder.encode(text));
      };
      return {
        view: (view) => write(`event: view\ndata: ${JSON.stringify(view)}\n\n`),
        write,
        comment: () => write(": keep-alive\n\n"),
        end: () => {
          if (!cancelled) out.close();
        },
        drop: () => {
          if (!cancelled) out.error(new TypeError("network error"));
        },
        cancelled: () => cancelled,
      };
    };
    asked.push({
      url: String(url),
      init,
      at: Date.now(),
      aborted: () => signal?.aborted === true,
      answer: (status, headers) =>
        resolve(new Response("", { status, ...(headers && { headers }) })),
      redirect: () => {
        const response = new Response(null);
        Object.defineProperty(response, "type", { value: "opaqueredirect" });
        Object.defineProperty(response, "status", { value: 0 });
        Object.defineProperty(response, "ok", { value: false });
        resolve(response);
      },
      refuse: () => reject(new TypeError("Failed to fetch")),
      stream,
    });
    return answered;
  };
  return {
    fetch: fetcher as typeof fetch,
    asked,
    /** The request that is waiting for an answer. */
    last(): Asked {
      const one = asked.at(-1);
      if (one === undefined) throw new Error("Nothing was asked");
      return one;
    },
  };
}
