import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Where the e2e engine writes the one-time pairing codes it issued at startup, and where every
 * spec reads them, as an absolute path: a relative E2E_CODES_FILE is taken from apps/web. A spec
 * that starts engines of its own names a file for each, so the shared one is left alone.
 */
export const CODES_FILE = resolve(
  fileURLToPath(new URL("..", import.meta.url)),
  process.env.E2E_CODES_FILE ?? "test-results/pairing-codes.json",
);
