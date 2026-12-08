// apps/node-desktop/src/preload.cjs -- the only bridge between the window and the main process.
const { contextBridge, ipcRenderer } = require("electron");

const call = (ch, arg) => ipcRenderer.invoke(ch, arg);

contextBridge.exposeInMainWorld("inaya", {
  info: () => call("app:info"),
  createWallet: (password, remember) => call("wallet:create", { password, remember }),
  importWallet: (privateKey, password, remember) => call("wallet:import", { privateKey, password, remember }),
  unlock: (password, remember) => call("wallet:unlock", { password, remember }),
  lock: () => call("wallet:lock"),
  exportKey: (password) => call("wallet:export", { password }),
  copyAddress: () => call("wallet:copyAddress"),
  overview: () => call("node:overview"),
  register: (capacityGB) => call("node:register", { capacityGB }),
  start: () => call("node:start"),
  stop: () => call("node:stop"),
  beatNow: () => call("node:beatNow"),
  setSettings: (patch) => call("settings:set", patch),
  open: (url) => call("open:external", url),
  onLog: (fn) => ipcRenderer.on("node:log", (_e, entry) => fn(entry)),
  onChange: (fn) => ipcRenderer.on("node:change", () => fn()),
});
