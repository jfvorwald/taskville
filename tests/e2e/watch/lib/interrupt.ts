// Loaded before each test file: a signal that ends the tests ends what that file had started and
// removes its folders, which Vitest, cancelling its run, would not.

import { dropAll } from "./proc.ts";

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.once(signal, () => {
    dropAll();
    // And then what the signal does by itself. Vitest ends a finished worker this way too.
    process.kill(process.pid, signal);
  });
}
