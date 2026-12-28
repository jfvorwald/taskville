// M12.06: imported before anything that keeps something in the browser, and before anything that
// has a schema: the watch page is served where no code may be built from text.
import "../../../../packages/protocol/src/jitless.ts";
import { ownStorage } from "./storage.ts";

function real(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

Object.defineProperty(window, "localStorage", { configurable: true, value: ownStorage(real()) });
