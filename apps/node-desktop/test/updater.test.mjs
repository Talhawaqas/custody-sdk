// Automatic updates (29 Dec 2026), without Electron: the updater and the app are stand-ins.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { isNewer, startUpdater, FEED_URL } from "../src/updater.mjs";

const app = (version = "0.1.0", isPackaged = true) => ({ getVersion: () => version, isPackaged });

test("isNewer", () => {
  assert.equal(isNewer("0.1.0", "0.1.1"), true);
  assert.equal(isNewer("0.1.0", "1.0.0"), true);
  assert.equal(isNewer("0.2.0", "0.1.9"), false);
  assert.equal(isNewer("0.1.0", "0.1.0"), false);
  for (const bad of [undefined, "", "0.2", "x.y.z", "0.2.0-beta"]) assert.equal(isNewer("0.1.0", bad), false);
});

test("from source: no updates at all", () => {
  let loaded = false;
  startUpdater({ app: app("0.1.0", false), log: () => {}, loadUpdater: () => { loaded = true; } });
  assert.equal(loaded, false);
});

test("Windows/Linux: generic feed, downloads automatically, installs on quit, reports each state", async () => {
  const u = Object.assign(new EventEmitter(), { checks: 0, installed: null, checkForUpdates() { this.checks++; return Promise.resolve(); }, quitAndInstall(...a) { this.installed = a; }, setFeedURL(f) { this.feed = f; } });
  const states = [];
  const up = startUpdater({ app: app(), log: () => {}, platform: "linux", onState: (s) => states.push(s.state), loadUpdater: () => u });
  assert.deepEqual(u.feed, { provider: "generic", url: FEED_URL });
  assert.equal(u.autoDownload, true);
  assert.equal(u.autoInstallOnAppQuit, true);
  assert.equal(u.allowDowngrade, false);
  await up.checkNow();
  assert.equal(u.checks, 1);
  u.emit("update-available", { version: "0.1.1" });
  u.emit("update-downloaded", { version: "0.1.1" });
  u.emit("error", new Error("offline"));
  assert.deepEqual(states, ["downloading", "ready", "error"]);
  up.installNow();
  assert.deepEqual(u.installed, [false, true]);
  up.stop();
});

test("Mac: never installs (unsigned app); says a new version is out", async () => {
  const states = [];
  const up = startUpdater({ app: app("0.1.0"), log: () => {}, platform: "darwin", onState: (s) => states.push(s), fetchJson: async () => ({ version: "0.1.1" }), loadUpdater: () => { throw new Error("must not load"); } });
  await up.checkNow();
  assert.equal(states.at(-1).state, "available-manual");
  assert.equal(states.at(-1).version, "0.1.1");
  up.stop();
});
