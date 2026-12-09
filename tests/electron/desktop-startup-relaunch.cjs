"use strict";

// Two native packaged processes; no singleton bypass, separate server or injected app code.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawn, execFileSync } = require("node:child_process");
const { performance } = require("node:perf_hooks");
const { setTimeout: sleep } = require("node:timers/promises");
const { seed } = require("./desktop-startup-benchmark.cjs");

function eventsFrom(log) {
  const events = log.split(/\r?\n/).flatMap(line => {
    const m = /^\[[^\]]+\] (app:ready|app:second-instance|app:single-instance-lock-denied|app:second-instance:recovery-failed|app:startup-error|uncaughtException:|createMainWindow:loaded|startNextServer:ready)(?:\s|$)/.exec(line);
    if (!m) return [];
    const origin = m[1] === "startNextServer:ready" && /\s(http:\/\/127\.0\.0\.1:\d+)(?:\/|$)/.exec(line)?.[1];
    return [{ event: m[1], ...(origin ? { origin } : {}) }];
  });
  const at = name => events.findIndex(e => e.event === name);
  const received = at("app:second-instance"), loaded = at("createMainWindow:loaded");
  return { received: received !== -1, overlapping: received !== -1 && loaded !== -1 && received < loaded,
    denied: at("app:single-instance-lock-denied") !== -1, loaded: events.filter(e => e.event === "createMainWindow:loaded").length,
    fault: events.some(e => /failed|startup-error|uncaught/.test(e.event)), origin: events.findLast(e => e.origin)?.origin };
}
function alive(child) { return child && child.exitCode === null && child.signalCode === null; }
function killOwn(child) {
  if (alive(child) && child.pid) {
    try { execFileSync("taskkill.exe", ["/pid", String(child.pid), "/T", "/F"], { timeout: 8_000, stdio: "ignore" }); }
    catch { /* Windows may have already reaped this job. */ }
  }
}
class NoOverlap extends Error {}
async function pair(exe, stagger, out, record) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "auris-real-relaunch-"));
  let primary, secondary, page, browser, childError;
  try {
    const { env, userData } = await seed(root, 10_000);
    delete env.AURIS_PACKAGED_SMOKE; delete env.AURIS_PACKAGED_SMOKE_USER_DATA;
    const args = [`--user-data-dir=${userData}`];
    const launch = (switches, announce) => {
      const child = spawn(exe, switches, { cwd: root, env, windowsHide: false, stdio: ["ignore", "ignore", announce ? "pipe" : "ignore"] });
      child.on("error", error => { childError = error; });
      return child;
    };
    const started = performance.now(), remaining = () => Math.max(1, Math.round(115_000 - (performance.now() - started)));
    const readLog = () => fs.readFile(path.join(userData, "electron-startup.log"), "utf8").catch(() => "");
    async function until(read, name) {
      while (remaining() > 1) {
        if (childError) throw childError;
        if (primary && !alive(primary)) {
          const ev = eventsFrom(await readLog());
          if (alive(secondary) && ev.denied && !ev.fault) throw new NoOverlap("Second process won ownership; retry with fresh profile");
          throw new Error("Primary exited before " + name);
        }
        const value = await read(); if (value) return value;
        await sleep(35);
      }
      throw new Error("Timed out: " + name);
    }
    // The CDP endpoint is only for observing the primary renderer. The second
    // command is just Auris.exe + the same dedicated temporary profile.
    primary = launch([...args, "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0"], true);
    let stderr = "", endpoint;
    primary.stderr.setEncoding("utf8").on("data", s => {
      stderr = (stderr + s).slice(-4096);
      endpoint ||= /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+)\s/.exec(stderr)?.[1];
    });
    await sleep(stagger);
    secondary = launch(args, false);
    record.staggerMs = Math.round(performance.now() - started);
    const ws = await until(async () => {
      if (endpoint) return endpoint;
      const data = await fs.readFile(path.join(userData, "DevToolsActivePort"), "utf8").catch(() => "");
      const [port, socket] = data.trim().split(/\r?\n/);
      return /^[0-9]{1,5}$/.test(port) && Number(port) <= 65535 && /^\/devtools\/browser\/[\w-]+$/.test(socket || "") && `ws://127.0.0.1:${port}${socket}`;
    }, "isolated primary DevTools endpoint");
    browser = await require("playwright").chromium.connectOverCDP(ws, { timeout: remaining() });
    const pages = () => browser.contexts().flatMap(c => c.pages());
    page = await until(() => pages().find(p => /^http:\/\/127\.0\.0\.1:\d+\/$/.test(p.url())), "local Review home");
    const go = page.locator('section[aria-label="今日复习"]').getByRole("button", { name: /^全部条目/ });
    const library = page.locator('section[aria-label="全部知识点"]');
    await go.waitFor({ state: "visible", timeout: remaining() });
    await until(async () => {
      if (await library.isVisible()) return true;
      if (await go.isVisible()) await go.click({ timeout: Math.min(1500, remaining()) }).catch(() => {});
      return library.isVisible();
    }, "interactive Review response");
    await until(async () => {
      const ev = eventsFrom(await readLog());
      if (ev.fault) throw new Error("Startup/recovery error in test profile");
      return ev.received && ev.denied && ev.loaded > 0 && !alive(secondary);
    }, "one lock owner, secondary delivery and clean exit");
    record.events = eventsFrom(await readLog());
    record.secondaryExitCode = secondary.exitCode;
    assert.equal(secondary.exitCode, 0); assert.equal(record.events.loaded, 1); assert.equal(record.events.fault, false);
    assert.equal(record.events.origin, new URL(page.url()).origin);
    const reviews = await Promise.all(pages().map(p => p.locator('section[aria-label="全部知识点"], section[aria-label="今日复习"]').count().catch(() => 0)));
    assert.equal(reviews.filter(n => n > 0).length, 1, "exactly one Review window");
    assert.equal(await page.evaluate(() => document.visibilityState), "visible");
    // A normal focus after first load is not evidence of fixing the boot race.
    if (!record.events.overlapping) throw new NoOverlap("Second click after initial navigation; overlap not observed");
    await page.screenshot({ path: path.join(out, "double-launch-review.png"), timeout: 10_000 });
    record.pass = true;
  } finally {
    await Promise.race([page?.close({ runBeforeUnload: false }).catch(() => {}), sleep(2500)]);
    await Promise.race([browser?.close().catch(() => {}), sleep(2500)]);
    for (let i = 0; i < 10 && (alive(secondary) || alive(primary)); i++) await sleep(150);
    killOwn(secondary); killOwn(primary);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
async function main() {
  assert.equal(process.platform, "win32");
  // Never run a native package without its smoke guard on anyone's personal desktop.
  assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");
  const out = path.resolve("startup-verify-evidence"), exe = path.resolve("release/win-unpacked/Auris.exe");
  await fs.mkdir(out, { recursive: true }); await fs.access(exe);
  const trials = [], report = path.join(out, "double-launch.json");
  for (const stagger of [100, 30, 240]) {
    const trial = { pass: false }; trials.push(trial);
    try { await pair(exe, stagger, out, trial); }
    catch (error) {
      trial.error = String(error.message).split(/\r?\n/)[0].slice(0, 200);
      if (!(error instanceof NoOverlap)) throw error;
    } finally { await fs.writeFile(report, JSON.stringify({ sha: process.env.GITHUB_SHA, trials }, null, 2) + "\n"); }
    if (trial.pass) { console.log(JSON.stringify(trial)); return; }
  }
  throw new Error("Actual lock contention before initial window load not demonstrated; no pass claimed.");
}
module.exports = { eventsFrom };
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
