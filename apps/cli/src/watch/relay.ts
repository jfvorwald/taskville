// The only thing that sends anything about this computer elsewhere: one request to the relay, as
// the wire page fixes it. It goes to the address `address.ts` allowed, past any proxy that the
// environment names, and follows no redirect. Of the answer it reads the status and Retry-After;
// the rest is dropped unread, so a relay can tell the rig nothing.
//
// Over TLS the relay's certificate and name are checked before the first byte of a request. What
// would switch that off is set here, so the environment and Node's flags cannot: the check, the
// oldest version, and no session taken up again, which would not be checked for its name anew.

import { Agent, type ClientRequest, type RequestOptions, request } from "node:http";
import { Agent as SecureAgent, request as secureRequest } from "node:https";
import type { LookupFunction } from "node:net";
import type { RelayAddress } from "./address.ts";
import type { RigLine } from "./secrets.ts";
import type { Answer } from "./sender.ts";

/** How long one request may take before it counts as unanswered. */
const TIMEOUT_MS = 5_000;

/**
 * For the tests, and reached by no command, variable or file: the authority the test made, and
 * where its relay's name is. Without them Node's own authorities and name service count.
 */
export interface RelayTrust {
  ca?: string;
  lookup?: LookupFunction;
}

type Send = (options: RequestOptions) => ClientRequest;

/** Agents of its own: the global ones follow the environment's proxy settings. */
function transport(tls: boolean, trust: RelayTrust): Send {
  if (!tls) {
    const agent = new Agent();
    return (options) => request({ ...options, agent });
  }
  const agent = new SecureAgent({ maxCachedSessions: 0 });
  return (options) =>
    secureRequest({
      ...options,
      ...trust,
      agent,
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
    });
}

export function relayClient(
  { host, port, tls }: Pick<RelayAddress, "host" | "port" | "tls">,
  { key, pass }: RigLine,
  trust: RelayTrust = {},
) {
  const open = transport(tls, trust);
  // Never in the clear, whatever was given.
  const front: [string, string][] =
    tls && pass !== undefined
      ? [
          ["CF-Access-Client-Id", pass.id],
          ["CF-Access-Client-Secret", pass.secret],
        ]
      : [];

  const call = (method: "PUT" | "DELETE", body?: string, give?: AbortSignal) =>
    new Promise<Answer | undefined>((resolve) => {
      const timeout = AbortSignal.timeout(TIMEOUT_MS);
      const sent = open({
        host,
        port,
        method,
        path: "/v1/state",
        signal: give === undefined ? timeout : AbortSignal.any([give, timeout]),
      });
      // Set afterwards: `NODE_DEBUG=https` writes out whatever a request is made with.
      sent.setHeader("Authorization", `Bearer ${key}`);
      for (const [name, value] of front) sent.setHeader(name, value);
      if (body !== undefined) {
        sent.setHeader("Content-Type", "application/json");
        sent.setHeader("Content-Length", Buffer.byteLength(body));
      }
      sent.on("response", (response) => {
        const retryAfter = response.headers["retry-after"];
        resolve({
          status: response.statusCode ?? 0,
          ...(retryAfter === undefined ? {} : { retryAfter }),
        });
        response.destroy();
      });
      // Until the connection is there, and over TLS the certificate accepted, nothing has left.
      let left = false;
      sent.on("socket", (socket) => {
        // Before anything that waits for the same moment, such as the request's own bytes.
        socket.prependOnceListener(tls ? "secureConnect" : "connect", () => {
          left = true;
        });
      });
      const unanswered = () => resolve(left ? { status: 0 } : undefined);
      // An interim answer is no answer, and a relay could send them without end.
      sent.on("information", () => sent.destroy());
      // Refused, reset, timed out or an answer that is no answer.
      sent.on("error", unanswered);
      sent.on("close", unanswered);
      sent.end(body);
    });

  return {
    /** `give`: aborts the request, on top of the time limit every request has. */
    put: (body: string, give?: AbortSignal) => call("PUT", body, give),
    goodbye: (give?: AbortSignal) => call("DELETE", undefined, give),
  };
}
