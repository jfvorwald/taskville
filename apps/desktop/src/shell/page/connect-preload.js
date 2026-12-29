// The bridge of the window that connects a project, and all of it: no path and no text goes over.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("taskville", {
  view: () => ipcRenderer.invoke("taskville:connect-view"),
  pick: () => ipcRenderer.invoke("taskville:connect-pick"),
  yes: () => ipcRenderer.invoke("taskville:connect-yes"),
  close: () => ipcRenderer.send("taskville:connect-close"),
});
