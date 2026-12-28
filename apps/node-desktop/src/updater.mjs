// apps/node-desktop/src/updater.mjs
//
// Automatic updates for the Inaya Node desktop app (29 Dec 2026).
// Windows (.exe) and Linux (.AppImage, .deb): electron-updater checks the rolling GitHub release
// "node-desktop-latest" every 6 hours, downloads a newer version in the background, checks its SHA-512 against
// the release's latest*.yml, and installs it when the app quits (or right away from the tray: "Restart to update").
// Mac: Apple only lets signed apps replace themselves, and this app isn't signed yet, so on a Mac we only say
// that a new version is out and open the download page.
// The node keeps running while an update downloads; the bundled node daemon updates together with the app.

import { createRequire } from "node:module";

// INAYA_UPDATE_FEED_URL is only for testing an update end to end against a local copy of the release files.
export const FEED_URL = process.env.INAYA_UPDATE_FEED_URL || "https://github.com/Talhawaqas/custody-sdk/releases/download/node-desktop-latest";
export const DOWNLOAD_PAGE = "https://github.com/Talhawaqas/custody-sdk/releases/tag/node-desktop-latest";
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

/** Is `latest` newer than `current`? Plain x.y.z only; anything else is "no". */
export function isNewer(current, latest) {
  const p = (v) => (/^\d+\.\d+\.\d+$/.test(String(v || "")) ? String(v).split(".").map(Number) : null);
  const a = p(current), b = p(latest);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return b[i] > a[i];
  return false;
}

/**
 * Starts the checks. `onState({ state, version, error })` reports: "checking", "none", "downloading", "ready",
 * "available-manual" (Mac), "error". Returns { checkNow, installNow }.
 */
export function startUpdater({ app, log, onState = () => {}, platform = process.platform, fetchJson = defaultFetchJson, loadUpdater = defaultLoadUpdater }) {
  const current = app.getVersion();
  let timer = null;

  if (!app.isPackaged) {
    log("Automatic updates are off while running from source.");
    return { checkNow: async () => {}, installNow: () => {}, stop: () => {} };
  }

  if (platform === "darwin") {
    const checkNow = async () => {
      try {
        onState({ state: "checking" });
        const v = (await fetchJson(`${FEED_URL}/version.json`))?.version;
        if (isNewer(current, v)) {
          log(`Inaya Node ${v} is available. Download it from the release page.`);
          onState({ state: "available-manual", version: v, url: DOWNLOAD_PAGE });
        } else onState({ state: "none" });
      } catch (e) {
        onState({ state: "error", error: e.message });
      }
    };
    timer = setInterval(checkNow, CHECK_EVERY_MS);
    setTimeout(checkNow, 60_000);
    return { checkNow, installNow: () => {}, stop: () => clearInterval(timer) };
  }

  const autoUpdater = loadUpdater();
  autoUpdater.setFeedURL({ provider: "generic", url: FEED_URL });
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowDowngrade = false;
  autoUpdater.logger = null;
  autoUpdater.on("checking-for-update", () => onState({ state: "checking" }));
  autoUpdater.on("update-not-available", () => onState({ state: "none" }));
  autoUpdater.on("update-available", (info) => { log(`Downloading Inaya Node ${info.version} ...`); onState({ state: "downloading", version: info.version }); });
  autoUpdater.on("update-downloaded", (info) => {
    log(`Inaya Node ${info.version} is ready. It installs when you quit the app, or choose "Restart to update" in the tray menu.`);
    onState({ state: "ready", version: info.version });
  });
  autoUpdater.on("error", (e) => { log(`Update check failed: ${e?.message || e}`, "error"); onState({ state: "error", error: e?.message || String(e) }); });

  const checkNow = () => autoUpdater.checkForUpdates().catch(() => {}); // failures arrive through "error"
  timer = setInterval(checkNow, CHECK_EVERY_MS);
  setTimeout(checkNow, 60_000);
  return { checkNow, installNow: () => autoUpdater.quitAndInstall(false, true), stop: () => clearInterval(timer) };
}

function defaultLoadUpdater() {
  const require = createRequire(import.meta.url);
  return require("electron-updater").autoUpdater;
}

async function defaultFetchJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: "follow" });
  if (!res.ok) throw new Error(`${res.status} from the update server`);
  return res.json();
}
