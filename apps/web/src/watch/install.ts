// M12.06: imported before anything that keeps something in the browser.
import { ownStorage } from "./storage.ts";

function real(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

Object.defineProperty(window, "localStorage", { configurable: true, value: ownStorage(real()) });
