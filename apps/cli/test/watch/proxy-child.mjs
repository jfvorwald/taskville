// The publisher in a process of its own, for `proxy.test.ts`: Node reads its proxy switch when it
// starts. Its arguments are paths and an address; the secrets are read from the home.
import { get } from "node:http";

const [publisher, home, relay] = process.argv.slice(2);

// First a request like any program's, which the switch sends to the proxy.
await new Promise((done) => {
  get(`${relay}/control`, (response) => response.resume().on("end", done)).on("error", done);
});

const { start } = await import(publisher);
const running = start({ home, relay, names: { projects: {} } });
process.stdin.resume().on("end", async () => {
  await running.stop();
  process.exit(0);
});
