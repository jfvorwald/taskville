// The only thing that sends anything about this computer elsewhere: one request to the relay, as
// the wire page fixes it. It goes to the address `address.ts` allowed, past any proxy that the
// environment names, and follows no redirect. Of the answer it reads the status and Retry-After;
// the rest is dropped unread, so a relay can tell the rig nothing.

import { Agent, request } from "node:http";
import type { RelayAddress } from "./address.ts";
import type { Answer } from "./sender.ts";

/** How long one request may take before it counts as unanswered. */
const TIMEOUT_MS = 5_000;

export function relayClient({ host, port }: RelayAddress, key: string) {
  // The global agent follows the environment's proxy settings; this one does not.
  const agent = new Agent();

  const call = (method: "PUT" | "DELETE", body?: string, give?: AbortSignal) =>
    new Promise<Answer | undefined>((resolve) => {
      const timeout = AbortSignal.timeout(TIMEOUT_MS);
      const sent = request({
        host,
        port,
        method,
        path: "/v1/state",
        agent,
        signal: give === undefined ? timeout : AbortSignal.any([give, timeout]),
        headers: {
          Authorization: `Bearer ${key}`,
          ...(body === undefined
            ? {}
            : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }),
        },
      });
      sent.on("response", (response) => {
        const retryAfter = response.headers["retry-after"];
        resolve({
          status: response.statusCode ?? 0,
          ...(retryAfter === undefined ? {} : { retryAfter }),
        });
        response.destroy();
      });
      // An interim answer is no answer, and a relay could send them without end.
      sent.on("information", () => sent.destroy());
      // Refused, reset, timed out or an answer that is no answer: all the same to the rig.
      sent.on("error", () => resolve(undefined));
      sent.on("close", () => resolve(undefined));
      sent.end(body);
    });

  return {
    /** `give`: aborts the request, on top of the time limit every request has. */
    put: (body: string, give?: AbortSignal) => call("PUT", body, give),
    goodbye: (give?: AbortSignal) => call("DELETE", undefined, give),
  };
}
