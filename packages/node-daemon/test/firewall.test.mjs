// Threat watch and automatic updates (29 Dec 2026). No network: the list, the server and npm are stand-ins.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "inaya-daemon-test-"));
process.env.HOME = home; process.env.USERPROFILE = home;
const { ethers } = await import("ethers");
const { parseFeodo, publicIpv4, runThreatWatch, MAX_REPORTS_PER_RUN } = await import("../src/threatWatch.js");
const { shouldUpdate, checkForUpdate, autoUpdateTick, RESTART_EXIT_CODE } = await import("../src/autoUpdate.js");
const { buildSecurityReportMessage } = await import("../src/commands/report.js");

const NOW = Date.parse("2026-12-29T00:00:00Z");
const feed = (rows) => JSON.stringify(rows);
const row = (ip, extra = {}) => ({ ip_address: ip, port: 443, status: "online", malware: "QakBot", last_online: "2026-12-28", ...extra });

test("only public IPv4 addresses are reported", () => {
  assert.equal(publicIpv4("50.16.16.211"), "50.16.16.211");
  for (const bad of ["10.1.1.1", "127.0.0.1", "192.168.0.9", "172.20.1.1", "169.254.3.3", "100.64.1.1", "0.1.2.3", "224.0.0.1", "999.1.1.1", "evil.test", ""]) {
    assert.equal(publicIpv4(bad), null, bad);
  }
});

test("parseFeodo: online, recent, public, each once", () => {
  const list = parseFeodo(feed([row("50.16.16.211"), row("50.16.16.211"), row("10.0.0.5"), row("8.8.8.1", { status: "offline" }), row("1.2.3.4", { last_online: "2026-10-01" }), { nonsense: true }]), { now: NOW });
  assert.deepEqual(list.map((x) => x.indicator), ["50.16.16.211"]);
  assert.equal(list[0].category, "botnet_c2");
  assert.deepEqual(parseFeodo("not json"), []);
});

test("runThreatWatch: signed reports the server can verify, not repeated within 7 days, capped per run", async () => {
  const wallet = ethers.Wallet.createRandom();
  const rows = Array.from({ length: 60 }, (_, i) => row(`45.1.${Math.floor(i / 250)}.${(i % 250) + 1}`));
  const sent = [];
  const send = async (r) => { sent.push(r); return { ok: true, status: 200 }; };
  const first = await runThreatWatch({ wallet, address: wallet.address, fetchText: async () => feed(rows), send, now: NOW, log: () => {} });
  assert.equal(first.sent, MAX_REPORTS_PER_RUN);
  const r = sent[0];
  assert.equal(r.message, buildSecurityReportMessage(r), "message rebuilt from the fields, as the server does");
  assert.equal(ethers.verifyMessage(r.message, r.signature), wallet.address);
  assert.match(r.evidenceHash, /^[0-9a-f]{64}$/);

  const second = await runThreatWatch({ wallet, address: wallet.address, fetchText: async () => feed(rows), send, now: NOW + 60_000, log: () => {} });
  assert.equal(second.sent, 10, "the 10 left over, none of the first 50 again");
  const later = await runThreatWatch({ wallet, address: wallet.address, fetchText: async () => feed(rows), send, now: NOW + 8 * 86400_000, log: () => {} });
  assert.equal(later.sent, 50, "after 7 days they are reported again");
});

test("runThreatWatch: stops at the server's daily limit and keeps the rest for later", async () => {
  const wallet = ethers.Wallet.createRandom();
  let calls = 0;
  const send = async () => { calls += 1; return calls > 2 ? { ok: false, status: 429 } : { ok: true, status: 200 }; };
  const rows = [row("45.9.9.1"), row("45.9.9.2"), row("45.9.9.3"), row("45.9.9.4")];
  const r = await runThreatWatch({ wallet, address: wallet.address, fetchText: async () => feed(rows), send, now: NOW, log: () => {} });
  assert.deepEqual([r.sent, r.refused, calls], [2, 1, 3]);
});

test("shouldUpdate: newer, same first number only", () => {
  assert.equal(shouldUpdate("0.1.3", "0.2.0"), true);
  assert.equal(shouldUpdate("0.1.3", "0.1.4"), true);
  assert.equal(shouldUpdate("0.2.0", "0.1.9"), false);
  assert.equal(shouldUpdate("0.2.0", "0.2.0"), false);
  assert.equal(shouldUpdate("0.9.0", "1.0.0"), false, "no jump to a new major on its own");
  for (const bad of [undefined, "", "0.2", "0.2.0-beta", "0.2.0; rm -rf /"]) assert.equal(shouldUpdate("0.1.3", bad), false, String(bad));
});

test("checkForUpdate: installs only an approved version that npm really has, only when installed with -g", async () => {
  const ran = [];
  const run = (args) => { ran.push(args.join(" ")); return { status: 0, stdout: "", stderr: "" }; };
  const fetchJson = (npmHas) => async (url) => (url.includes("daemon-release") ? { version: "0.2.0" } : npmHas ? { version: "0.2.0" } : {});
  const base = { apiBaseUrl: "https://x", current: "0.1.3", run, log: () => {} };

  assert.equal((await checkForUpdate({ ...base, fetchJson: fetchJson(false), isGlobal: () => true })).action, "skipped");
  assert.equal((await checkForUpdate({ ...base, fetchJson: fetchJson(true), isGlobal: () => false })).action, "skipped");
  assert.equal(ran.length, 0, "nothing installed in either case");
  const ok = await checkForUpdate({ ...base, fetchJson: fetchJson(true), isGlobal: () => true });
  assert.equal(ok.action, "installed");
  assert.deepEqual(ran, ["install -g @inaya-network/node-daemon@0.2.0 --no-audit --no-fund"]);
  assert.equal((await checkForUpdate({ ...base, current: "0.2.0", fetchJson: fetchJson(true), isGlobal: () => true })).action, "none");
});

test("autoUpdateTick: a service restarts into the new version; a terminal keeps running; errors never crash", async () => {
  const deps = { apiBaseUrl: "https://x", current: "0.1.3", isGlobal: () => true, run: () => ({ status: 0 }), fetchJson: async () => ({ version: "0.2.0" }), log: () => {} };
  let code = null;
  process.env.INAYA_DAEMON_SERVICE = "1";
  await autoUpdateTick({ ...deps, exit: (c) => { code = c; } });
  assert.equal(code, RESTART_EXIT_CODE);
  delete process.env.INAYA_DAEMON_SERVICE; code = null;
  await autoUpdateTick({ ...deps, exit: (c) => { code = c; } });
  assert.equal(code, null);
  const r = await autoUpdateTick({ ...deps, fetchJson: async () => { throw new Error("offline"); }, exit: () => { throw new Error("must not exit"); } });
  assert.equal(r.action, "failed");
});
