// The publisher in a process of its own, for `proxy.test.ts`: Node reads its proxy switch when it
// starts. Its arguments are paths and an address, and for a relay over TLS the test's authority;
// the secrets are read from the home.
import { get } from "node:http";
import { get as getSecure } from "node:https";

const [publisher, home, relay, ca] = process.argv.slice(2);
const secure = relay.startsWith("https:");

// First a request like any program's, which the switch sends to the proxy.
await new Promise((done) => {
  (secure ? getSecure : get)(`${relay}/control`, (response) =>
    response.resume().on("end", done),
  ).on("error", done);
});

/** The test's relay has a name that resolves nowhere: it is this computer. */
const lookup = (_name, options, callback) =>
  options.all
    ? callback(null, [{ address: "127.0.0.1", family: 4 }])
    : callback(null, "127.0.0.1", 4);

const { start } = await import(publisher);
const trust = secure ? { ca, lookup } : undefined;
const running = start({ home, relay, names: { projects: {} }, trust });
process.stdin.resume().on("end", async () => {
  await running.stop();
  process.exit(0);
});
