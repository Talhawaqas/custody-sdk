// apps/node-desktop/src/core.mjs
//
// Node-operator logic for the desktop app, kept free of Electron so it can be tested with plain Node.
// It reuses @inaya-network/node-daemon's own modules (wallet file, encryption, signed node actions,
// local telemetry state), so the app and the command-line daemon share one wallet file
// (~/.inaya/node-daemon/config.json) and behave identically: someone who already ran
// "inaya-node-daemon login" just unlocks with the same password.
//
// The private key only ever lives in this (main) process. The window never sees it.

import { EventEmitter } from "node:events";
import { ethers } from "ethers";
import { readConfig, writeConfig } from "@inaya-network/node-daemon/src/config.js";
import { encryptSecret, decryptSecret } from "@inaya-network/node-daemon/src/secretCrypto.js";
import { signNodeAction } from "@inaya-network/node-daemon/src/nodeAuth.js";
import { recordRestart, recordError, getState } from "@inaya-network/node-daemon/src/state.js";
import { getDaemonVersion } from "@inaya-network/node-daemon/src/version.js";
import {
  RPC_URL, NODE_REGISTRY_ADDRESS, NODE_REGISTRY_ABI, API_BASE_URL, HEARTBEAT_INTERVAL_MS,
} from "@inaya-network/node-daemon/src/constants.js";

const MIN_PASSWORD = 8;
// Public BSC testnet endpoints tried in order when one is down (same idea as the website's fallback list).
const RPC_FALLBACKS = [
  "https://data-seed-prebsc-1-s1.binance.org:8545",
  "https://data-seed-prebsc-2-s1.binance.org:8545",
  "https://bsc-testnet-rpc.publicnode.com",
];
const LOG_LIMIT = 200;

export class NodeCore extends EventEmitter {
  constructor({ appVersion = "0.0.0", apiBaseUrl = API_BASE_URL, rpcUrl = RPC_URL, fetchImpl = globalThis.fetch,
    providerFactory = (url) => new ethers.JsonRpcProvider(url, 97, { staticNetwork: true }), intervalMs = HEARTBEAT_INTERVAL_MS } = {}) {
    super();
    Object.assign(this, { appVersion, apiBaseUrl, fetchImpl, providerFactory, intervalMs });
    this.rpcUrls = [...new Set([rpcUrl, ...RPC_FALLBACKS])];
    this.rpcIndex = 0;
    this.wallet = null;
    this.timer = null;
    this.startedAt = null;
    this.lastBeat = null;
    this.logs = [];
  }

  // ---------- wallet ----------
  hasWallet() { return !!readConfig()?.encryptedKey; }
  address() { return readConfig()?.address || null; }
  isUnlocked() { return !!this.wallet; }

  #save(privateKey, password) {
    if (!password || password.length < MIN_PASSWORD) throw new Error(`Choose a password of at least ${MIN_PASSWORD} characters.`);
    const w = new ethers.Wallet(privateKey);
    writeConfig({ address: w.address, encryptedKey: encryptSecret(privateKey, password) });
    this.wallet = w.connect(this.provider());
    this.log(`Wallet ${w.address} saved on this computer (encrypted).`);
    return w.address;
  }

  createWallet(password) { return this.#save(ethers.Wallet.createRandom().privateKey, password); }

  importWallet(privateKey, password) {
    let key = String(privateKey || "").trim();
    if (key && !key.startsWith("0x")) key = "0x" + key;
    try { new ethers.Wallet(key); } catch { throw new Error("That doesn't look like a valid private key."); }
    return this.#save(key, password);
  }

  unlock(password) {
    const cfg = readConfig();
    if (!cfg?.encryptedKey) throw new Error("No wallet on this computer yet.");
    const key = decryptSecret(cfg.encryptedKey, password); // throws "Wrong daemon password..."
    this.wallet = new ethers.Wallet(key, this.provider());
    return this.wallet.address;
  }

  lock() { this.stop(); this.wallet = null; }

  /** Shown once, on request, after re-entering the password. */
  exportKey(password) {
    const cfg = readConfig();
    return decryptSecret(cfg.encryptedKey, password);
  }

  provider() { return (this._provider ||= this.providerFactory(this.rpcUrls[this.rpcIndex])); }

  /** Runs fn(provider); on a network failure switches to the next endpoint and retries, once per endpoint. */
  async withChain(fn) {
    let lastErr;
    for (let i = 0; i < this.rpcUrls.length; i++) {
      try { return await fn(this.provider()); } catch (e) {
        lastErr = e;
        if (!isNetworkError(e)) throw e;
        this.rpcIndex = (this.rpcIndex + 1) % this.rpcUrls.length;
        this._provider?.destroy?.();
        this._provider = null;
        if (this.wallet) this.wallet = this.wallet.connect(this.provider());
      }
    }
    throw lastErr;
  }
  registry(runner) { return new ethers.Contract(NODE_REGISTRY_ADDRESS, NODE_REGISTRY_ABI, runner || this.provider()); }
  version() { return `${getDaemonVersion()}-desktop.${this.appVersion}`; }

  // ---------- read ----------
  async overview() {
    const address = this.address();
    const out = { address, unlocked: this.isUnlocked(), running: !!this.timer, startedAt: this.startedAt,
      lastBeat: this.lastBeat, intervalMs: this.intervalMs, version: this.version(), local: getState(), chain: null, server: null, errors: {} };
    if (!address) return out;
    await Promise.all([
      (async () => {
        const [bal, n] = await this.withChain(() => Promise.all([this.provider().getBalance(address), this.registry().nodes(address)]));
        out.chain = { bnb: ethers.formatEther(bal), registered: n.isRegistered, capacityGB: Number(n.capacityGB),
          uptimeScore: Number(n.uptimeScore), tier: Number(n.tier), totalEarnedUsdt: ethers.formatUnits(n.totalEarnedUsdt, 18) };
      })().catch((e) => { out.errors.chain = shortError(e); }),
      (async () => {
        const res = await this.fetchImpl(`${this.apiBaseUrl}/api/nodes/status?nodeId=${address.toLowerCase()}`);
        const body = await res.json().catch(() => ({}));
        if (res.status === 404) { out.server = { known: false }; return; }
        if (!res.ok) throw new Error(body.error || res.statusText);
        out.server = { known: true, ...body };
      })().catch((e) => { out.errors.server = shortError(e); }),
    ]);
    return out;
  }

  // ---------- register ----------
  async register(capacityGB) {
    const capacity = Number(capacityGB);
    if (!Number.isInteger(capacity) || capacity <= 0) throw new Error("Capacity must be a whole number of GB above 0.");
    const wallet = this.#needWallet();
    const existing = await this.withChain(() => this.registry().nodes(wallet.address));
    if (existing.isRegistered) {
      this.log(`Already registered on-chain with ${existing.capacityGB} GB.`);
    } else {
      const bal = await this.withChain(() => this.provider().getBalance(wallet.address));
      if (bal === 0n) throw new Error("This wallet has no BNB (testnet) to pay the registration fee. Add a little and try again.");
      this.log(`Registering on-chain with ${capacity} GB...`);
      const tx = await this.registry(this.wallet).registerNode(capacity);
      this.log(`Transaction sent: ${tx.hash}`);
      await tx.wait();
      this.log("Confirmed on-chain.");
    }
    const nodeId = wallet.address.toLowerCase();
    const proof = await signNodeAction(wallet, { action: "register", nodeId });
    const res = await this.fetchImpl(`${this.apiBaseUrl}/api/nodes/register`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodeId, operatorWallet: wallet.address, capacityGB: existing.isRegistered ? Number(existing.capacityGB) : capacity, ...proof }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.success) throw new Error(`Inaya didn't accept the registration: ${body.error || res.statusText}. On-chain registration is kept; try again.`);
    this.log("Registration complete.");
    return true;
  }

  // ---------- heartbeat loop ----------
  start() {
    this.#needWallet();
    if (this.timer) return;
    recordRestart();
    this.startedAt = Date.now();
    this.log(`Node started. Checking in every ${Math.round(this.intervalMs / 60000) || 1} min.`);
    this.emit("change");
    this.beat();
    this.timer = setInterval(() => this.beat(), this.intervalMs);
  }

  /** Starts only if the node is registered (or if the chain can't be checked right now). */
  async autoStart() {
    if (!this.wallet || this.timer) return;
    let registered = true;
    try { registered = (await this.withChain(() => this.registry().nodes(this.wallet.address))).isRegistered; } catch { /* start anyway; beats retry */ }
    if (registered && this.wallet && !this.timer) this.start();
  }

  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
    this.startedAt = null;
    this.log("Node stopped.");
    this.emit("change");
  }

  async beat() {
    const wallet = this.wallet;
    if (!wallet) return;
    try {
      const node = await this.withChain(() => this.registry().nodes(wallet.address));
      if (!node.isRegistered) throw new Error("Not registered yet. Register this node first.");
      const state = getState();
      const nodeId = wallet.address.toLowerCase();
      const proof = await signNodeAction(wallet, { action: "heartbeat", nodeId });
      const res = await this.fetchImpl(`${this.apiBaseUrl}/api/nodes/heartbeat`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nodeId, operatorWallet: wallet.address, totalCapacityGB: Number(node.capacityGB), usedCapacityGB: 0, shardsStored: 0,
          daemonVersion: this.version(), uptimeSeconds: this.startedAt ? Math.round((Date.now() - this.startedAt) / 1000) : 0,
          restartCount: state.restartCount || 0, lastErrorAt: state.lastError?.timestamp || null,
          lastErrorMessage: state.lastError?.message || null, ...proof,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.success) throw new Error(`Check-in refused: ${body.error || res.statusText}`);
      this.lastBeat = { at: Date.now(), ok: true };
      this.log("Checked in with Inaya.");
    } catch (e) {
      const msg = shortError(e);
      recordError(msg);
      this.lastBeat = { at: Date.now(), ok: false, error: msg };
      this.log(`Check-in failed: ${msg}`, "error");
    }
    this.emit("change");
  }

  // ---------- helpers ----------
  log(text, level = "info") {
    this.logs.push({ at: Date.now(), level, text });
    if (this.logs.length > LOG_LIMIT) this.logs.shift();
    this.emit("log", this.logs.at(-1));
  }

  #needWallet() {
    if (!this.wallet) throw new Error("Unlock your wallet first.");
    return this.wallet;
  }
}

const NET_RE = /could not detect network|ECONNREFUSED|ECONNRESET|ENOTFOUND|ENETUNREACH|EAI_AGAIN|fetch failed|ETIMEDOUT|timeout|AggregateError|SERVER_ERROR|NETWORK_ERROR|socket hang up/i;

function isNetworkError(e) {
  return NET_RE.test([e?.name, e?.code, e?.message, e?.shortMessage, e?.cause?.code, ...(e?.errors || []).map((x) => x?.code)].join(" "));
}

export function shortError(e) {
  const m = e?.shortMessage || e?.reason || e?.message || String(e);
  if (isNetworkError(e)) return "Can't reach the network. Check your internet connection.";
  if (/insufficient funds/i.test(m)) return "Not enough BNB (testnet) to pay the network fee.";
  return m.slice(0, 300);
}
