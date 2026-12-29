// The bridge of the app's own page, and all of it.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("taskville", {
  /** Resolves with what was wrong with the link, or with nothing. */
  link: (text) => ipcRenderer.invoke("taskville:link", text),
  retry: () => ipcRenderer.send("taskville:retry"),
});
