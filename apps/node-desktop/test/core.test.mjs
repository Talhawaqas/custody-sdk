// Tests for the desktop app's node logic (no Electron, no network: chain and Inaya API are faked).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ethers } from "ethers";

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "inaya-desktop-"));
process.env.HOME = HOME; process.env.USERPROFILE = HOME;
let NodeCore, buildNodeActionMessage;

before(async () => {
  ({ NodeCore } = await import("../src/core.mjs"));
  ({ buildNodeActionMessage } = await import("@inaya-network/node-daemon/src/nodeAuth.js"));
});

function fakes({ registered = false, balance = 10n ** 17n, api = {} } = {}) {
  const calls = [];
  const node = { isRegistered: registered, capacityGB: 100n, uptimeScore: 9500n, tier: 0n, totalEarnedUsdt: 0n };
  const registry = {
    nodes: async () => ({ ...node }),
    registerNode: async (gb) => { node.isRegistered = true; node.capacityGB = BigInt(gb); return { hash: "0xabc", wait: async () => ({}) }; },
  };
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, body: opts.body ? JSON.parse(opts.body) : null });
    const key = new URL(url).pathname;
    const [status, body] = api[key] || [200, { success: true }];
    return { ok: status < 400, status, statusText: String(status), json: async () => body };
  };
  const core = new NodeCore({ appVersion: "9.9.9", apiBaseUrl: "https://example.test", fetchImpl, intervalMs: 60_000 });
  core.provider = () => ({ getBalance: async () => balance });
  core.registry = () => registry;
  return { core, calls, node };
}

test("create, lock, unlock with the right password only", () => {
  const { core } = fakes();
  assert.throws(() => core.createWallet("short"), /at least 8/);
  const addr = core.createWallet("correct horse");
  assert.ok(ethers.isAddress(addr));
  const cfg = JSON.parse(fs.readFileSync(path.join(HOME, ".inaya", "node-daemon", "config.json"), "utf8"));
  assert.equal(cfg.address, addr);
  assert.ok(!JSON.stringify(cfg).includes(core.wallet.privateKey.slice(2)), "key must not be stored in plain text");
  core.lock();
  assert.equal(core.isUnlocked(), false);
  assert.throws(() => core.unlock("wrong password"), /Wrong daemon password/);
  assert.equal(core.unlock("correct horse"), addr);
});

test("import accepts a key with or without 0x and rejects junk", () => {
  const { core } = fakes();
  const w = ethers.Wallet.createRandom();
  assert.equal(core.importWallet(w.privateKey.slice(2), "password123"), w.address);
  assert.throws(() => core.importWallet("not-a-key", "password123"), /valid private key/);
  assert.equal(core.exportKey("password123"), w.privateKey);
});

test("register: on-chain then signed off-chain registration", async () => {
  const { core, calls } = fakes();
  core.importWallet(ethers.Wallet.createRandom().privateKey, "password123");
  await assert.rejects(core.register("abc"), /whole number/);
  await core.register(250);
  const reg = calls.find((c) => c.url.endsWith("/api/nodes/register"));
  assert.equal(reg.body.capacityGB, 250);
  assert.equal(reg.body.nodeId, core.wallet.address.toLowerCase());
  const msg = buildNodeActionMessage({ action: "register", nodeId: reg.body.nodeId, timestamp: reg.body.timestamp });
  assert.equal(reg.body.message, msg);
  assert.equal(ethers.verifyMessage(msg, reg.body.signature), core.wallet.address);
});

test("register refuses politely when the wallet has no BNB", async () => {
  const { core } = fakes({ balance: 0n });
  core.importWallet(ethers.Wallet.createRandom().privateKey, "password123");
  await assert.rejects(core.register(100), /no BNB/);
});

test("heartbeat: signed, reports desktop version; failures are recorded, not thrown", async () => {
  const { core, calls } = fakes({ registered: true });
  core.importWallet(ethers.Wallet.createRandom().privateKey, "password123");
  core.start();
  await new Promise((r) => setTimeout(r, 50));
  core.stop();
  const hb = calls.find((c) => c.url.endsWith("/api/nodes/heartbeat"));
  assert.match(hb.body.daemonVersion, /-desktop\.9\.9\.9$/);
  assert.equal(ethers.verifyMessage(hb.body.message, hb.body.signature), core.wallet.address);
  assert.equal(core.lastBeat.ok, true);

  const bad = fakes({ registered: true, api: { "/api/nodes/heartbeat": [401, { error: "Missing auth fields" }] } });
  bad.core.importWallet(ethers.Wallet.createRandom().privateKey, "password123");
  await bad.core.beat();
  assert.equal(bad.core.lastBeat.ok, false);
  assert.match(bad.core.lastBeat.error, /Missing auth fields/);
});

test("start needs an unlocked, and heartbeat says when not registered", async () => {
  const { core } = fakes({ registered: false });
  core.lock();
  assert.throws(() => core.start(), /Unlock/);
  core.importWallet(ethers.Wallet.createRandom().privateKey, "password123");
  await core.beat();
  assert.match(core.lastBeat.error, /Not registered/);
});

test("overview combines chain and server, and survives either failing", async () => {
  const { core } = fakes({ registered: true, api: { "/api/nodes/status": [200, { nodeId: "x", uptimeScoreBps: 9900 }] } });
  core.importWallet(ethers.Wallet.createRandom().privateKey, "password123");
  let o = await core.overview();
  assert.equal(o.chain.registered, true);
  assert.equal(o.server.uptimeScoreBps, 9900);
  core.registry = () => ({ nodes: async () => { throw new Error("could not detect network"); } });
  o = await core.overview();
  assert.equal(o.chain, null);
  assert.match(o.errors.chain, /internet/);
});

test("chain reads switch to the next endpoint when one is down", async () => {
  const used = [];
  const core = new NodeCore({ rpcUrl: "https://dead.example", fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    providerFactory: (url) => { used.push(url); return { getBalance: async () => { if (url.includes("dead")) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }); return 5n; } }; } });
  core.registry = () => ({ nodes: async () => ({ isRegistered: false, capacityGB: 0n, uptimeScore: 0n, tier: 0n, totalEarnedUsdt: 0n }) });
  core.importWallet(ethers.Wallet.createRandom().privateKey, "password123");
  const o = await core.overview();
  assert.equal(o.chain.bnb, ethers.formatEther(5n));
  assert.ok(used[0].includes("dead") && !used.at(-1).includes("dead"));
});

test("autoStart waits for registration", async () => {
  const { core, node } = fakes({ registered: false });
  core.importWallet(ethers.Wallet.createRandom().privateKey, "password123");
  await core.autoStart();
  assert.equal(!!core.timer, false);
  node.isRegistered = true;
  await core.autoStart();
  assert.equal(!!core.timer, true);
  core.stop();
});
