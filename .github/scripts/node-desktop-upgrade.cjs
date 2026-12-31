// Opens an installed "Inaya Node" app. Step 1 (old version): create a throwaway wallet. Step 2 (after installing the
// new version over it): the same wallet must still be there. Usage: node node-desktop-upgrade.cjs <exe> <1|2>
const { _electron } = require("playwright");
const { execSync } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path");
const [, , exe, step] = process.argv;
const remember = process.platform === "win32"; // on a Mac runner the keychain would ask a person
const note = path.join(os.tmpdir(), "inaya-upgrade.json");
const check = (c, m) => { console.log(`${c ? "PASS" : "FAIL"} ${m}`); if (!c) process.exitCode = 1; };
const shot = (n) => { if (process.platform === "darwin") try { fs.mkdirSync("shots", { recursive: true }); execSync(`screencapture -x shots/${process.env.LABEL || step}-${n}.png`); } catch (e) { console.log("no screen photo:", e.message); } };
(async () => {
  const late = setTimeout(() => { shot("after-20s"); try { console.log(execSync("ps -axo pid,etime,command | grep -iE 'SecurityAgent|UserNotificationCenter|Inaya Node' | grep -v grep | cut -c1-160").toString()); } catch {} }, 20000);
  const app = await _electron.launch({ executablePath: exe, args: ["--disable-gpu"], timeout: 90000 });
  const w = await app.firstWindow({ timeout: 90000 });
  await w.waitForLoadState("domcontentloaded");
  if (step === "1") {
    await w.waitForSelector("#setup:not(.hidden)", { timeout: 60000 });
    if (!remember) await w.uncheck("#setupRemember").catch(() => {});
    await w.fill("#setupPw", "testpass123"); await w.fill("#setupPw2", "testpass123"); await w.click("#setupBtn");
    await w.waitForSelector("#dash:not(.hidden)", { timeout: 60000 });
    fs.writeFileSync(note, JSON.stringify({ addr: await w.textContent("#topAddr") }));
  } else {
    if (remember) { await w.waitForSelector("#dash:not(.hidden)", { timeout: 60000 }); check(true, "opens unlocked: the remembered password survived the update"); }
    else { await w.waitForSelector("#unlock:not(.hidden)", { timeout: 60000 }); await w.fill("#unlockPw", "testpass123"); await w.click("#unlockForm button"); await w.waitForSelector("#dash:not(.hidden)", { timeout: 60000 }); check(true, "the old password opens the wallet"); }
    check((await w.textContent("#topAddr")) === JSON.parse(fs.readFileSync(note)).addr, "same wallet as before the update");
  }
  clearTimeout(late);
  console.log("app version shown:", await w.textContent("#ver"));
  check((await w.textContent("#ver")).includes(process.env.EXPECT), `version is ${process.env.EXPECT}`);
  await app.evaluate(({ app: a }) => a.quit()).catch(() => {});
  setTimeout(() => process.exit(), 4000);
})().catch((e) => { console.error("FAIL", e.message); process.exit(1); });
