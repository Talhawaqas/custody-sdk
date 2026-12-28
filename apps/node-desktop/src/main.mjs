// apps/node-desktop/src/main.mjs
//
// Electron main process for "Inaya Node". Owns the NodeCore (wallet + heartbeat loop), a tray icon so
// the node keeps running with the window closed, and optional "start when my computer starts".
// The window talks to this process only through the narrow API in preload.cjs.

import { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, safeStorage, shell, clipboard } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NodeCore } from "./core.mjs";
import { startUpdater } from "./updater.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SETTINGS = () => path.join(app.getPath("userData"), "settings.json");
const HIDDEN_ARG = "--hidden";

if (!app.requestSingleInstanceLock()) app.quit();

let win = null;
let tray = null;
let quitting = false;
let update = { state: "none" };
let updater = null;
const core = new NodeCore({ appVersion: app.getVersion() });

function readSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS(), "utf8")); } catch { return {}; }
}
function writeSettings(patch) {
  const s = { ...readSettings(), ...patch };
  fs.mkdirSync(path.dirname(SETTINGS()), { recursive: true });
  fs.writeFileSync(SETTINGS(), JSON.stringify(s, null, 2), { mode: 0o600 });
  return s;
}
function publicSettings() {
  const s = readSettings();
  return { remember: !!s.rememberedPassword, startAtLogin: !!s.startAtLogin, runOnOpen: s.runOnOpen !== false,
    canRemember: safeStorage.isEncryptionAvailable() };
}

function rememberPassword(password) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("This computer has no secure password store, so the password can't be remembered.");
  writeSettings({ rememberedPassword: safeStorage.encryptString(password).toString("base64") });
}
/** Remembering is a convenience: if it fails, the wallet/unlock still succeeds and the log says why. */
function tryRemember(password) {
  try { rememberPassword(password); } catch (e) { core.log(e.message, "error"); }
}
function rememberedPassword() {
  const s = readSettings();
  if (!s.rememberedPassword || !safeStorage.isEncryptionAvailable()) return null;
  try { return safeStorage.decryptString(Buffer.from(s.rememberedPassword, "base64")); } catch { return null; }
}

function setStartAtLogin(on) {
  writeSettings({ startAtLogin: !!on });
  if (process.platform !== "linux") app.setLoginItemSettings({ openAtLogin: !!on, args: [HIDDEN_ARG], openAsHidden: !!on });
}

function createWindow({ show = true } = {}) {
  win = new BrowserWindow({
    width: 980, height: 720, minWidth: 760, minHeight: 560, show: false, backgroundColor: "#0b0f17",
    title: "Inaya Node", icon: path.join(here, "renderer", "logo.png"), autoHideMenuBar: true,
    webPreferences: { preload: path.join(here, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.loadFile(path.join(here, "renderer", "index.html"));
  win.once("ready-to-show", () => { if (show) win.show(); });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.on("close", (e) => {
    if (!quitting && core.timer) { e.preventDefault(); win.hide(); } // keep the node running in the tray
  });
}

function showWindow() { if (!win || win.isDestroyed()) createWindow(); else { win.show(); win.focus(); } }

function updateTray() {
  if (!tray) return;
  const running = !!core.timer;
  tray.setToolTip(running ? "Inaya Node: running" : "Inaya Node: stopped");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: running ? "Node is running" : "Node is stopped", enabled: false },
    { label: "Open Inaya Node", click: showWindow },
    running ? { label: "Stop node", click: () => core.stop() } : { label: "Start node", enabled: core.isUnlocked(), click: () => safe(() => core.start()) },
    { type: "separator" },
    ...(update.state === "ready" ? [{ label: `Restart to update (${update.version})`, click: () => { quitting = true; core.stop(); updater?.installNow(); } }] : []),
    ...(update.state === "available-manual" ? [{ label: `Download version ${update.version}`, click: () => shell.openExternal(update.url) }] : []),
    { label: "Check for updates", click: () => updater?.checkNow() },
    { label: "Quit", click: () => { quitting = true; app.quit(); } },
  ]));
}

function safe(fn) { try { return fn(); } catch (e) { core.log(e.message, "error"); } }
const send = (ch, data) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data); };

core.on("log", (entry) => send("node:log", entry));
core.on("change", () => { updateTray(); send("node:change"); });

// ---------- IPC (every handler returns {ok, data} or {ok:false, error}) ----------
function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try { return { ok: true, data: await fn(...args) }; } catch (e) { return { ok: false, error: e.message || String(e) }; }
  });
}

handle("app:update", () => update);
handle("app:checkUpdate", () => { updater?.checkNow(); return true; });
handle("app:info", () => ({ hasWallet: core.hasWallet(), address: core.address(), unlocked: core.isUnlocked(),
  running: !!core.timer, version: app.getVersion(), platform: process.platform, settings: publicSettings(), logs: core.logs }));
handle("wallet:create", ({ password, remember }) => { const a = core.createWallet(password); if (remember) tryRemember(password); updateTray(); return a; });
handle("wallet:import", ({ privateKey, password, remember }) => { const a = core.importWallet(privateKey, password); if (remember) tryRemember(password); updateTray(); return a; });
handle("wallet:unlock", ({ password, remember }) => {
  const a = core.unlock(password);
  if (remember) tryRemember(password);
  if (publicSettings().runOnOpen) core.autoStart().catch(() => {});
  updateTray();
  return a;
});
handle("wallet:lock", () => { core.lock(); updateTray(); return true; });
handle("wallet:export", ({ password }) => core.exportKey(password));
handle("wallet:copyAddress", () => { clipboard.writeText(core.address() || ""); return true; });
handle("node:overview", () => core.overview());
handle("node:register", async ({ capacityGB }) => { await core.register(capacityGB); if (publicSettings().runOnOpen) safe(() => core.start()); return true; });
handle("node:start", () => core.start());
handle("node:stop", () => core.stop());
handle("node:beatNow", () => core.beat());
handle("settings:set", (patch) => {
  if ("startAtLogin" in patch) setStartAtLogin(patch.startAtLogin);
  if ("runOnOpen" in patch) writeSettings({ runOnOpen: !!patch.runOnOpen });
  if (patch.remember === false) writeSettings({ rememberedPassword: null });
  return publicSettings();
});
handle("open:external", (url) => { if (/^https:\/\/(www\.)?(inayanetwork\.com|testnet\.bscscan\.com|testnet\.bnbchain\.org)\//.test(url)) shell.openExternal(url); return true; });

// ---------- lifecycle ----------
app.on("second-instance", showWindow);
app.on("before-quit", () => { quitting = true; core.stop(); });
app.on("window-all-closed", () => { if (!core.timer) app.quit(); });
app.on("activate", showWindow);

app.whenReady().then(async () => {
  tray = new Tray(nativeImage.createFromPath(path.join(here, "renderer", "tray.png")));
  tray.on("click", showWindow);
  updateTray();

  // Started at login with a remembered password: unlock and run quietly in the tray.
  const hidden = process.argv.includes(HIDDEN_ARG) || app.getLoginItemSettings().wasOpenedAsHidden;
  const pw = core.hasWallet() ? rememberedPassword() : null;
  if (pw) {
    try { core.unlock(pw); if (publicSettings().runOnOpen) await core.autoStart(); } catch (e) { core.log(`Couldn't unlock automatically: ${e.message}`, "error"); }
  }
  createWindow({ show: !(hidden && core.timer) });

  updater = startUpdater({
    app, log: (m, level) => core.log(m, level),
    onState: (s) => { update = s; updateTray(); send("app:update", s); },
  });
});
