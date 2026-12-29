import { afterEach, expect, it } from "vitest";
import { getSettingsStore } from "../overlays/settings/store.ts";
import { projectFilter, restoreFilter } from "./project.ts";

let beside: HTMLIFrameElement | undefined;
afterEach(() => {
  beside?.contentWindow?.localStorage.removeItem("taskville.filter");
  beside?.remove();
});

// What another test file of the run is: a frame of the same origin.
function neighbour(): Storage {
  beside = document.createElement("iframe");
  document.body.append(beside);
  return (beside.contentWindow as Window).localStorage;
}

it("remembers nothing of a test file that runs beside this one", async () => {
  const theirs = neighbour();
  const before = getSettingsStore().getSnapshot();
  localStorage.setItem("kept", "mine");
  const heard = new Promise((done) => addEventListener("storage", done, { once: true }));
  theirs.clear();
  theirs.setItem("taskville.filter", "beta");
  // The browser tells this frame of the change, as it tells another tab.
  await heard;
  restoreFilter();
  expect(projectFilter.getState().projectId).toBeNull();
  expect(getSettingsStore().getSnapshot()).toBe(before);
  expect(localStorage.getItem("kept")).toBe("mine");
  expect(theirs.getItem("kept")).toBeNull();
});
