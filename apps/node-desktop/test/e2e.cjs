// apps/node-desktop/test/e2e.cjs -- opens the real app (Electron) and clicks through it like a user, with a
// throwaway wallet in a temporary home folder. Used on GitHub's Mac (and runnable anywhere):
//   node test/e2e.cjs [path-to-app-executable]   (default: the dev Electron + this folder)
const { _electron } = require("playwright");
const fs = require("fs"); const os = require("os"); const path = require("path");

(async () => {
  const dir = path.resolve(__dirname, "..");
  const out = path.join(dir, "e2e-shots"); fs.mkdirSync(out, { recursive: true });
  // Locally the test uses a throwaway home folder so it never touches a real wallet. CI machines are
  // brand new and wiped afterwards, so there it keeps the real home: on a Mac, moving HOME hides the login
  // keychain and macOS then blocks the app with a "Keychain Not Found" prompt.
  const isolate = !process.env.CI;
  const home = isolate ? fs.mkdtempSync(path.join(os.tmpdir(), "inaya-e2e-")) : os.homedir();
  const exe = process.argv[2] ? path.resolve(process.argv[2]) : null;
  // CI machines (Mac VMs especially) have no GPU: without --disable-gpu the window never finishes loading.
  const extra = [...(process.platform === "linux" ? ["--no-sandbox"] : []), ...(process.env.CI ? ["--disable-gpu"] : [])];
  if (process.env.E2E_DEBUG) process.env.DEBUG = "pw:browser*";
  const app = await _electron.launch({
    ...(exe ? { executablePath: exe, args: extra } : { args: [...extra, dir] }),
    env: { ...process.env, ...(isolate ? { HOME: home, USERPROFILE: home } : {}), ELECTRON_DISABLE_SECURITY_WARNINGS: "1", ELECTRON_ENABLE_LOGGING: "1" },
    timeout: 60000,
  });
  app.process().stdout?.on("data", (d) => process.stdout.write(`[app] ${d}`));
  app.process().stderr?.on("data", (d) => process.stdout.write(`[app:err] ${d}`));
  const w = await app.firstWindow({ timeout: 60000 });
  console.log("window:", await w.url());
  const errs = []; w.on("pageerror", (e) => errs.push(e.message)); w.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
  const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"} ${msg}`); if (!cond) process.exitCode = 1; };

  await w.waitForLoadState("domcontentloaded", { timeout: 60000 });
  await w.setViewportSize({ width: 980, height: 720 });
  await w.waitForSelector("#setup:not(.hidden)");
  await w.screenshot({ path: path.join(out, "1-setup.png") });
  await w.uncheck("#setupRemember").catch(() => {});
  await w.fill("#setupPw", "testpass123"); await w.fill("#setupPw2", "different1"); await w.click("#setupBtn");
  await w.waitForTimeout(300);
  check(/don't match/.test(await w.textContent("#setupErr")), "mismatched passwords are refused");
  await w.fill("#setupPw2", "testpass123"); await w.click("#setupBtn");
  await w.waitForSelector("#dash:not(.hidden)", { timeout: 30000 });
  await w.waitForFunction(() => document.getElementById("sReg").textContent !== "—", null, { timeout: 45000 }).catch(() => {});
  await w.screenshot({ path: path.join(out, "2-dashboard.png") });
  check((await w.textContent("#sReg")) === "Not yet", "new wallet shows as not registered (live blockchain read)");
  check(await w.isVisible("#registerCard"), "register card is shown");
  check(await w.isDisabled("#runBtn"), "start is disabled until registered");

  await w.click("#exportBtn"); await w.fill("#exportPw", "nope"); await w.click("#exportForm button"); await w.waitForTimeout(400);
  check(/Wrong password/.test(await w.textContent("#exportErr")), "key backup refuses a wrong password");
  await w.fill("#exportPw", "testpass123"); await w.click("#exportForm button"); await w.waitForTimeout(400);
  check((await w.textContent("#exportKey")).length === 66, "key backup shows the key with the right password");

  await w.click("#lockBtn"); await w.waitForSelector("#unlock:not(.hidden)");
  await w.fill("#unlockPw", "bad"); await w.click("#unlockForm button"); await w.waitForTimeout(1000);
  check(/Wrong password/.test(await w.textContent("#unlockErr")), "unlock refuses a wrong password");
  await w.screenshot({ path: path.join(out, "3-unlock.png") });
  await w.fill("#unlockPw", "testpass123"); await w.click("#unlockForm button");
  await w.waitForSelector("#dash:not(.hidden)", { timeout: 30000 });
  check(true, "unlock with the right password opens the dashboard");
  check(errs.length === 0, `no errors in the window${errs.length ? ": " + errs.join(" | ") : ""}`);
  await app.close();
})().catch((e) => { console.error("FAIL", e.message); process.exit(1); });
