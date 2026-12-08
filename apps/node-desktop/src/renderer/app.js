// apps/node-desktop/src/renderer/app.js -- window UI. Talks to the main process only via window.inaya.
const $ = (id) => document.getElementById(id);
const api = window.inaya;
let info = null;
let mode = "create";
let refreshTimer = null;

async function call(fn, ...args) {
  const r = await api[fn](...args);
  if (!r.ok) throw new Error(r.error);
  return r.data;
}
function toast(msg) { const t = $("toast"); t.textContent = msg; t.classList.remove("hidden"); clearTimeout(t._h); t._h = setTimeout(() => t.classList.add("hidden"), 2600); }
function show(screen) { for (const s of ["setup", "unlock", "dash"]) $(s).classList.toggle("hidden", s !== screen); }
function short(a) { return a ? `${a.slice(0, 6)}…${a.slice(-4)}` : ""; }
function ago(ts) {
  if (!ts) return "never";
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return "just now"; if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`; return new Date(ts).toLocaleDateString();
}
const fmt = (n, d = 4) => Number(n).toLocaleString(undefined, { maximumFractionDigits: d });
async function busy(btn, fn) { btn.disabled = true; try { return await fn(); } finally { btn.disabled = false; } }

// ---------- boot ----------
async function boot() {
  info = await call("info");
  $("ver").textContent = info.version;
  $("topAddr").textContent = short(info.address);
  $("topAddr").classList.toggle("hidden", !info.address);
  $("lockBtn").classList.toggle("hidden", !info.unlocked);
  $("log").replaceChildren();
  for (const e of info.logs) addLog(e);
  if (!info.hasWallet) {
    $("setupRemember").checked = info.settings.canRemember;
    $("setupRemember").disabled = !info.settings.canRemember;
    show("setup"); return;
  }
  if (!info.unlocked) {
    $("unlockAddr").textContent = short(info.address);
    $("unlockRemember").checked = info.settings.remember;
    $("unlockRemember").disabled = !info.settings.canRemember;
    show("unlock"); $("unlockPw").focus(); return;
  }
  openDash();
}

// ---------- setup ----------
document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => {
  mode = t.dataset.tab;
  document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === t));
  $("keyRow").classList.toggle("hidden", mode !== "import");
  $("setupBtn").textContent = mode === "import" ? "Save wallet" : "Create wallet";
}));
$("setupForm").addEventListener("submit", (e) => {
  e.preventDefault(); $("setupErr").textContent = "";
  const pw = $("setupPw").value;
  if (pw !== $("setupPw2").value) { $("setupErr").textContent = "The two passwords don't match."; return; }
  busy($("setupBtn"), async () => {
    try {
      const remember = $("setupRemember").checked;
      if (mode === "import") await call("importWallet", $("setupKey").value, pw, remember);
      else await call("createWallet", pw, remember);
      $("setupKey").value = $("setupPw").value = $("setupPw2").value = "";
      toast(mode === "import" ? "Wallet saved." : "Wallet created. Back up your key from Settings.");
      await boot();
    } catch (err) { $("setupErr").textContent = err.message; }
  });
});

// ---------- unlock ----------
$("unlockForm").addEventListener("submit", (e) => {
  e.preventDefault(); $("unlockErr").textContent = "";
  busy(e.submitter || $("unlockForm").querySelector("button"), async () => {
    try { await call("unlock", $("unlockPw").value, $("unlockRemember").checked); $("unlockPw").value = ""; await boot(); }
    catch (err) { $("unlockErr").textContent = /Wrong daemon password/.test(err.message) ? "Wrong password. Try again." : err.message; }
  });
});
$("lockBtn").addEventListener("click", async () => { await call("lock"); clearInterval(refreshTimer); await boot(); });
$("topAddr").addEventListener("click", async () => { await call("copyAddress"); toast("Wallet address copied."); });

// ---------- dashboard ----------
function openDash() {
  show("dash");
  const s = info.settings;
  $("optRun").checked = s.runOnOpen; $("optRemember").checked = s.remember; $("optRemember").disabled = !s.canRemember && !s.remember;
  $("optLogin").checked = s.startAtLogin;
  $("optLoginRow").classList.toggle("hidden", info.platform === "linux");
  $("settingsHint").textContent = s.canRemember ? "" : "This computer has no secure password store, so the password can't be remembered.";
  refresh();
  clearInterval(refreshTimer);
  refreshTimer = setInterval(refresh, 30000);
}

async function refresh() {
  let o;
  try { o = await call("overview"); } catch (e) { toast(e.message); return; }
  const running = o.running, c = o.chain, srv = o.server;
  const failing = running && o.lastBeat && !o.lastBeat.ok;
  $("statePill").textContent = running ? (failing ? "Needs attention" : "Running") : "Stopped";
  $("statePill").className = "pill" + (running ? (failing ? " warn" : " on") : "");
  $("stateTitle").textContent = running ? (failing ? "Your node can't check in" : "Your node is running") : "Your node is stopped";
  $("stateSub").textContent = running
    ? (failing ? o.lastBeat.error : `Checking in every ${Math.round(o.intervalMs / 60000)} min. You can close this window; it keeps running in the tray.`)
    : "Start it to check in with Inaya every 5 minutes.";
  $("runBtn").textContent = running ? "Stop node" : "Start node";
  $("runBtn").className = running ? "primary big danger" : "primary big";
  $("runBtn").disabled = !!c && !c.registered && !running;
  $("beatBtn").classList.toggle("hidden", !running);

  $("registerCard").classList.toggle("hidden", !c || c.registered);
  if (c) {
    $("sReg").textContent = c.registered ? "Registered" : "Not yet";
    $("sRegSub").textContent = c.registered ? `${fmt(c.capacityGB, 0)} GB offered` : "Register below to start";
    $("sEarn").textContent = fmt(c.totalEarnedUsdt, 2);
    $("sBal").textContent = fmt(c.bnb, 4);
    $("sTier").textContent = c.registered ? (["Entry", "Mid", "Enterprise"][c.tier] || `Tier ${c.tier}`) : "—";
    $("sCap").textContent = c.registered ? `On-chain uptime ${(c.uptimeScore / 100).toFixed(1)}%` : "";
  } else if (o.errors.chain) {
    $("sReg").textContent = "—"; $("sRegSub").textContent = o.errors.chain;
  }
  if (srv?.known) {
    $("sUptime").textContent = srv.uptimeScoreBps == null ? "—" : `${(srv.uptimeScoreBps / 100).toFixed(1)}%`;
    $("sUptimeSub").textContent = "as measured by Inaya";
    const last = srv.lastHeartbeatAt ? new Date(srv.lastHeartbeatAt).getTime() : o.lastBeat?.at;
    $("sBeat").textContent = ago(last);
    $("sBeatSub").textContent = srv.daemonVersion ? `from v${srv.daemonVersion}` : "";
  } else {
    $("sUptime").textContent = "—"; $("sUptimeSub").textContent = o.errors.server || "after your first check-in";
    $("sBeat").textContent = ago(o.lastBeat?.at); $("sBeatSub").textContent = "";
  }
}

$("runBtn").addEventListener("click", () => busy($("runBtn"), async () => {
  try { await call(info && (await call("info")).running ? "stop" : "start"); } catch (e) { toast(e.message); }
  await refresh();
}));
$("beatBtn").addEventListener("click", () => busy($("beatBtn"), async () => { await call("beatNow"); await refresh(); }));
$("registerForm").addEventListener("submit", (e) => {
  e.preventDefault(); $("registerErr").textContent = "";
  busy($("registerBtn"), async () => {
    $("registerBtn").textContent = "Registering…";
    try { await call("register", $("capacity").value); toast("Node registered."); }
    catch (err) { $("registerErr").textContent = err.message; }
    $("registerBtn").textContent = "Register";
    await refresh();
  });
});
$("faucetLink").addEventListener("click", (e) => { e.preventDefault(); call("open", "https://testnet.bnbchain.org/faucet-smart"); });
$("siteLink").addEventListener("click", (e) => { e.preventDefault(); call("open", "https://www.inayanetwork.com/"); });

// settings
async function setSetting(patch) { try { info.settings = await call("setSettings", patch); } catch (e) { toast(e.message); } }
$("optRun").addEventListener("change", (e) => setSetting({ runOnOpen: e.target.checked }));
$("optLogin").addEventListener("change", (e) => setSetting({ startAtLogin: e.target.checked }));
$("optRemember").addEventListener("change", async (e) => {
  if (!e.target.checked) { await setSetting({ remember: false }); toast("Password forgotten. You'll be asked to unlock next time."); return; }
  e.target.checked = false;
  toast("Lock and unlock with \"Remember password\" ticked to turn this on.");
});

// backup
$("exportBtn").addEventListener("click", () => { $("exportBox").classList.toggle("hidden"); $("exportPw").focus(); });
$("exportForm").addEventListener("submit", async (e) => {
  e.preventDefault(); $("exportErr").textContent = "";
  try {
    const key = await call("exportKey", $("exportPw").value);
    $("exportPw").value = ""; $("exportKey").textContent = key; $("exportKey").classList.remove("hidden");
    setTimeout(() => { $("exportKey").textContent = ""; $("exportKey").classList.add("hidden"); }, 60000);
  } catch { $("exportErr").textContent = "Wrong password."; }
});

// live updates
function addLog(entry) {
  const li = document.createElement("li");
  li.className = entry.level;
  const t = document.createElement("time"); t.textContent = new Date(entry.at).toLocaleTimeString();
  const s = document.createElement("span"); s.textContent = entry.text;
  li.append(t, s);
  $("log").prepend(li);
  while ($("log").children.length > 200) $("log").lastChild.remove();
}
api.onLog(addLog);
api.onChange(() => { if (!$("dash").classList.contains("hidden")) refresh(); });

boot();
