// packages/node-daemon/src/threatWatch.js
//
// Inaya Firewall (29 Dec 2026): the node reports threats on its own, so the Security Layer gets reports without an
// operator typing `report` by hand. Every 6 hours the node reads a free public threat list and sends a signed report
// for each address on it that it has not reported in the last 7 days.
//
// Source: abuse.ch Feodo Tracker, the list of botnet command servers that are online now. Free, no key, public
// domain (CC0). Other free lists were left out on purpose: URLhaus and ThreatFox now need a sign-up key, and
// OpenPhish and Phishing Army restrict commercial use.
//
// The node NEVER connects to a listed server: it only reads the list. Local, private and reserved addresses on a
// list are skipped. At most 50 reports per run (the server accepts 200 per node per day). evidenceHash is the
// SHA-256 of the list as this node downloaded it, so anyone can check which copy a report came from.
// Turn it off with INAYA_THREAT_WATCH=off or `start --no-threat-watch`.

import crypto from "node:crypto";
import { getState, saveState } from "./state.js";
import { buildSecurityReportMessage } from "./commands/report.js";

export const FEODO_URL = "https://feodotracker.abuse.ch/downloads/ipblocklist.json";
export const THREAT_WATCH_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const REPORT_AGAIN_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_REPORTS_PER_RUN = 50;
const SEEN_ONLINE_WITHIN_MS = 30 * 24 * 60 * 60 * 1000;

/** A public IPv4 address, or null. */
export function publicIpv4(value) {
  const m = String(value || "").trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (m.slice(1).some((x) => Number(x) > 255)) return null;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return null; // this network, private, loopback, multicast/reserved
  if (a === 169 && b === 254) return null; // link-local
  if (a === 172 && b >= 16 && b <= 31) return null;
  if (a === 192 && b === 168) return null;
  if (a === 100 && b >= 64 && b <= 127) return null; // carrier-grade NAT
  return m.slice(1).map(Number).join(".");
}

/** The addresses on the Feodo list worth reporting now, newest first. */
export function parseFeodo(body, { now = Date.now() } = {}) {
  let rows;
  try { rows = JSON.parse(body); } catch { return []; }
  if (!Array.isArray(rows)) return [];
  const out = new Map();
  for (const r of rows) {
    const ip = publicIpv4(r?.ip_address);
    if (!ip || out.has(ip)) continue;
    if (r.status && String(r.status).toLowerCase() !== "online") continue;
    const last = Date.parse(String(r.last_online || r.first_seen || "").replace(" ", "T") + (String(r.last_online || r.first_seen || "").includes("Z") ? "" : "Z"));
    if (Number.isFinite(last) && now - last > SEEN_ONLINE_WITHIN_MS) continue;
    out.set(ip, { indicator: ip, category: "botnet_c2", malware: r.malware || null, seen: Number.isFinite(last) ? last : 0 });
  }
  return [...out.values()].sort((x, y) => y.seen - x.seen);
}

/**
 * One run. Everything outside is passed in so it can be tested without the network:
 * fetchText(url) -> string, send(report) -> { ok, error }, wallet (ethers signer), now.
 */
export async function runThreatWatch({ wallet, address, apiBaseUrl, fetchText = defaultFetchText, send = null, now = Date.now(), log = console.log } = {}) {
  const body = await fetchText(FEODO_URL);
  const evidenceHash = crypto.createHash("sha256").update(body).digest("hex");
  const candidates = parseFeodo(body, { now });
  const state = getState();
  const reported = { ...(state.threatWatch?.reported || {}) };
  for (const [k, at] of Object.entries(reported)) if (now - at > REPORT_AGAIN_AFTER_MS) delete reported[k];

  const due = candidates.filter((c) => !reported[c.indicator]).slice(0, MAX_REPORTS_PER_RUN);
  const post = send || ((report) => postReport(apiBaseUrl, report));
  let sent = 0, refused = 0;
  for (const c of due) {
    const timestamp = Date.now();
    const confidenceBps = 8000;
    const message = buildSecurityReportMessage({ indicator: c.indicator, category: c.category, confidenceBps, evidenceHash, timestamp });
    const signature = await wallet.signMessage(message);
    const r = await post({ nodeAddress: address, indicator: c.indicator, category: c.category, confidenceBps, evidenceHash, message, signature, timestamp });
    if (r.ok) { reported[c.indicator] = now; sent += 1; }
    else {
      refused += 1;
      if (r.status === 429) break; // the daily limit: stop and try again next run
    }
  }
  saveState({ ...getState(), threatWatch: { lastRunAt: now, listed: candidates.length, sent, refused, reported } });
  log(`[${new Date(now).toISOString()}] Threat watch: ${candidates.length} on the list, ${sent} reported, ${refused} refused, ${candidates.length - due.length} already reported.`);
  return { listed: candidates.length, sent, refused };
}

async function defaultFetchText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000), headers: { "user-agent": "inaya-node-daemon" } });
  if (!res.ok) throw new Error(`threat list ${res.status}`);
  return res.text();
}

async function postReport(apiBaseUrl, report) {
  try {
    const res = await fetch(`${apiBaseUrl}/api/security/report`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(report), signal: AbortSignal.timeout(20_000),
    });
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, error: body.error };
  } catch (err) {
    return { ok: false, status: 0, error: err.message };
  }
}
