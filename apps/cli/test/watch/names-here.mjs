// Loaded before the CLI in a test's own process (M12.08): the test relay's name resolves nowhere,
// so it is this computer. The product has no switch for this.
import dns from "node:dns";

const real = dns.lookup;
dns.lookup = (name, options, callback) => {
  if (name !== "relay.taskville.test") return real(name, options, callback);
  const done = typeof options === "function" ? options : callback;
  if (options?.all) done(null, [{ address: "127.0.0.1", family: 4 }]);
  else done(null, "127.0.0.1", 4);
};
