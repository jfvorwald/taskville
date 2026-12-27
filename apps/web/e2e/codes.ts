import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Where the e2e engine writes the one-time pairing codes it issued at startup. A spec that starts
 * engines of its own names a file for each (E2E_CODES_FILE), so the shared one is left alone.
 */
export const CODES_FILE =
  process.env.E2E_CODES_FILE ??
  join(fileURLToPath(new URL("../test-results", import.meta.url)), "pairing-codes.json");
