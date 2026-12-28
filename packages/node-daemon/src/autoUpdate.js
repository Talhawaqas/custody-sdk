// packages/node-daemon/src/autoUpdate.js
//
// Automatic updates for node operators (29 Dec 2026). Once a day the daemon asks inayanetwork.com which version is
// approved (GET /api/nodes/daemon-release). It installs that version from npm only when:
//   - it is newer than the running one, with the same first number (0.x -> 0.y; never a jump to 1.0 on its own);
//   - npm really has that exact version (npm never lets a published version be changed, so an approved version is
//     exactly the code we released and tested);
//   - this copy was installed with `npm install -g` (a copy inside the Inaya Node desktop app updates with the app).
// After installing: running as a background service, the daemon stops with code 75 so the service manager starts
// the new version; in a terminal, it keeps running and says to restart.
// Turn it off with INAYA_AUTO_UPDATE=off or `start --no-auto-update`.

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getDaemonVersion } from "./version.js";
import { getState, saveState } from "./state.js";

export const PACKAGE = "@inaya-network/node-daemon";
export const AUTO_UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const RESTART_EXIT_CODE = 75;
const PACKAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const parse = (v) => (/^\d+\.\d+\.\d+$/.test(String(v || "")) ? String(v).split(".").map(Number) : null);

/** Should `current` move to `approved`? Same major version, strictly newer. */
export function shouldUpdate(current, approved) {
  const a = parse(current), b = parse(approved);
  if (!a || !b || a[0] !== b[0]) return false;
  for (let i = 0; i < 3; i++) if (b[i] !== a[i]) return b[i] > a[i];
  return false;
}

function npm(args) {
  const win = process.platform === "win32";
  return spawnSync(win ? "npm.cmd" : "npm", args, { encoding: "utf-8", shell: win, timeout: 5 * 60_000 });
}

/** True when this package lives under npm's global folder. */
export function installedGlobally({ packageDir = PACKAGE_DIR, run = npm } = {}) {
  const r = run(["root", "-g"]);
  if (r.status !== 0 || !r.stdout) return false;
  const root = path.resolve(r.stdout.trim());
  return path.resolve(packageDir).toLowerCase().startsWith(root.toLowerCase() + path.sep);
}

/**
 * One check. Returns { action: "none"|"skipped"|"installed"|"failed", ... }.
 * fetchJson(url), run(args) and installedGlobally are passed in by the tests.
 */
export async function checkForUpdate({ apiBaseUrl, fetchJson = defaultFetchJson, run = npm, isGlobal = () => installedGlobally({ run }), current = getDaemonVersion(), log = console.log } = {}) {
  const release = await fetchJson(`${apiBaseUrl}/api/nodes/daemon-release`);
  const approved = release?.version;
  if (!shouldUpdate(current, approved)) return { action: "none", current, approved: approved || null };
  const onNpm = await fetchJson(`https://registry.npmjs.org/${PACKAGE.replace("/", "%2f")}/${approved}`);
  if (onNpm?.version !== approved) return { action: "skipped", reason: `version ${approved} is not on npm`, current, approved };
  if (!isGlobal()) return { action: "skipped", reason: "not installed with npm install -g", current, approved };

  log(`[${new Date().toISOString()}] Updating the node daemon ${current} -> ${approved} ...`);
  const r = run(["install", "-g", `${PACKAGE}@${approved}`, "--no-audit", "--no-fund"]);
  const out = { action: r.status === 0 ? "installed" : "failed", current, approved, error: r.status === 0 ? null : (r.stderr || r.error?.message || "npm failed").slice(-500) };
  saveState({ ...getState(), autoUpdate: { lastCheckAt: Date.now(), ...out } });
  return out;
}

/** The loop step used by `start`: check, and restart into the new version when running as a service. */
export async function autoUpdateTick({ apiBaseUrl, exit = process.exit, log = console.log, ...rest } = {}) {
  try {
    const r = await checkForUpdate({ apiBaseUrl, log, ...rest });
    if (r.action === "installed") {
      if (process.env.INAYA_DAEMON_SERVICE === "1") {
        log(`Updated to ${r.approved}. Restarting the service to use it.`);
        exit(RESTART_EXIT_CODE);
      } else {
        log(`Updated to ${r.approved}. Stop and start the daemon to use the new version.`);
      }
    } else if (r.action === "failed") {
      log(`Automatic update to ${r.approved} failed: ${r.error}. Update by hand: npm install -g ${PACKAGE}@${r.approved}`);
    } else if (r.action === "skipped") {
      log(`Version ${r.approved} is available (${r.reason}).`);
    }
    return r;
  } catch (err) {
    log(`Update check failed: ${err.message}`);
    return { action: "failed", error: err.message };
  }
}

async function defaultFetchJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}
