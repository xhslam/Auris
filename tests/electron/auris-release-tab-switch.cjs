"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { _electron } = require(path.resolve("node_modules/playwright"));
const { expect } = require(path.resolve("node_modules/@playwright/test"));

async function main() {
  const exe = path.resolve(process.argv[2]);
  const nsis = path.resolve(process.argv[3]);
  const out = path.resolve(process.argv[4]);
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "auris-notes-accept-"));
  const vault = path.join(temporary, "vault");
  const userData = path.join(temporary, "user-data");
  const evidence = { app: exe, expected: "1.0.59", files: 10000, checks: [], rendererErrors: [], platform: process.platform, runner: process.env.RUNNER_OS, memory: {},
    installerSha256: crypto.createHash("sha256").update(await fs.readFile(nsis)).digest("hex") };
  const exists = target => fs.access(target).then(() => true, () => false);
  const wait = (fn, limit = 45000) => expect.poll(fn, { timeout: limit, intervals: [100, 250, 500, 1000] });
  const waitForSavedBytes = async (file, text, maxMs = 20000) => {
    const start = performance.now();
    while (performance.now() - start < maxMs) {
      if ((await fs.readFile(file, "utf8").catch(() => "")).includes(text)) return;
      await new Promise(r => setTimeout(r, 8));
    }
    throw new Error("Timed out waiting for the expected Markdown text on disk");
  };
  await fs.mkdir(out, { recursive: true });
  await fs.mkdir(userData, { recursive: true });
  await fs.mkdir(path.join(vault, ".shadowing", "plugins"), { recursive: true });
  await fs.writeFile(path.join(vault, "aaa-original.md"), "# Original note\n\nkeep this original\n");
  await fs.writeFile(path.join(vault, "aab-switch.md"), "# Switching note\n\nOutgoing-body\n");
  const buckets = Array.from({ length: 20 }, (_, i) => path.join(vault, "archive", "bucket-" + i));
  await Promise.all(buckets.map(p => fs.mkdir(p, { recursive: true })));
  for (let start = 1; start < 9999; start += 125) {
    await Promise.all(Array.from({ length: Math.min(125, 9999 - start) }, (_, i) => {
      const n = start + i;
      return fs.writeFile(path.join(buckets[n % 20], "note-" + n + ".md"), "# Archived " + n + "\n");
    }));
  }
  await fs.writeFile(path.join(userData, "shadowing-desktop-config.json"), JSON.stringify({
    vaultPath: vault, knownVaultRoots: [vault], pluginsEnabled: {}, mcp: { enabled: false, startOnLaunch: false },
  }));
  const recovery = path.join(userData, "notes-recovery");
  await fs.mkdir(recovery, { recursive: true });
  const history = Array.from({ length: 20 }, (_, i) => JSON.stringify({
    type: "version", id: "warmup-" + i, savedAt: new Date(1700000000000 + i).toISOString(),
    path: "history-" + i + ".md", vaultRoot: vault, rawSource: "x".repeat(440 * 1024),
  }));
  await fs.writeFile(path.join(recovery, "notes-history.jsonl"), history.join("\n") + "\n", "utf8");
  const env = { ...process.env, AURIS_PACKAGED_SMOKE: "1", AURIS_PACKAGED_SMOKE_USER_DATA: userData };
  for (const k of ["SHADOWING_DESKTOP_URL","ELECTRON_RUN_AS_NODE","NODE_OPTIONS","NODE_PATH","GH_TOKEN","GITHUB_TOKEN"]) delete env[k];
  let app, page;
  const rowLocator = p => page.locator('button[title$=" · ' + p + '"]');
  const check = (name, start) => { const elapsedMs = +(performance.now() - start).toFixed(2); evidence.checks.push({ name, elapsedMs }); console.log("PASS", name, elapsedMs); };
  const sampleMemory = async () => app.evaluate(({ app }) => app.getAppMetrics().map(({ type, pid, memory }) => ({ type, pid, ...memory })));
  const editor = () => page.locator('.ProseMirror[contenteditable="true"]').first();
  try {
    const startup = performance.now();
    app = await _electron.launch({ executablePath: exe, args: ["--user-data-dir=" + userData], env, timeout: 90000 });
    const runtime = await app.evaluate(({ app }) => ({ version: app.getVersion(), isPackaged: app.isPackaged, profile: app.getPath("userData") }));
    assert.equal(runtime.version, "1.0.59");
    assert.equal(runtime.isPackaged, true);
    assert.equal(path.resolve(runtime.profile).toLowerCase(), userData.toLowerCase());
    page = await app.firstWindow({ timeout: 90000 });
    check("process launch to first window", startup);
    page.on("pageerror", error => evidence.rendererErrors.push(String(error)));
    page.setDefaultTimeout(35000);
    if (!new URL(page.url()).pathname.startsWith("/notes")) {
      await page.getByRole("link", { name: "本地笔记" }).click({ timeout: 75000 });
    }
    const sidebar = page.getByRole("complementary", { name: "笔记文件栏" });
    const currentPath = page.locator(".notes-v2__document-path");
    await expect(currentPath).toHaveText("aaa-original.md", { timeout: 100000 });
    await expect(rowLocator("aaa-original.md")).toBeInViewport({ timeout: 60000 });
    await expect(editor()).toContainText("keep this original", { timeout: 100000 });
    await editor().locator("p").filter({ hasText: "keep this original" }).click();
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    check("process launch to original note editable and painted", startup);
    evidence.memory.ready = await sampleMemory();
    const original = path.join(vault, "aaa-original.md");
    const originalBytes = await fs.readFile(original, "utf8");
    const outgoing = path.join(vault, "aab-switch.md");
    const initialOutgoing = await fs.readFile(outgoing, "utf8");
    await sidebar.getByRole("button", { name: "筛选文件", exact: true }).click();
    await sidebar.getByPlaceholder("筛选文件…").fill("aab-switch");
    await rowLocator("aab-switch.md").click();
    await expect(currentPath).toHaveText("aab-switch.md");
    await expect(editor()).toContainText("Outgoing-body");
    await editor().locator("p").filter({ hasText: "Outgoing-body" }).click();
    await page.keyboard.press("End");
    await page.evaluate(() => {
      window.__aurisSwitchTrusted = [];
      document.addEventListener("input", e => {
        if (e.isTrusted && e.target.closest?.(".ProseMirror")) {
          window.__aurisSwitchTrusted.push({data: e.data, at: performance.now()});
        }
      }, true);
      window.addEventListener("keydown", e => {
        if (e.isTrusted && e.key === "Tab" && e.ctrlKey) {
          window.__aurisSwitchTrusted.push({data: "Ctrl+Tab", at: performance.now()});
        }
      }, true);
    });
    const switchStarted = performance.now();
    await page.keyboard.type("A");
    await page.keyboard.press("Control+Tab");
    await expect(currentPath).toHaveText("aaa-original.md", { timeout: 15000 });
    await expect(editor()).toContainText("keep this original");
    const trusted = await page.evaluate(() => window.__aurisSwitchTrusted);
    assert.equal(trusted.filter(x => x.data === "A").length, 1);
    const inputAt = trusted.find(x => x.data === "A").at;
    const switchAt = trusted.find(x => x.data === "Ctrl+Tab")?.at;
    // A captured trusted keyboard event should occur before the 2s autosave.
    assert.ok(switchAt >= inputAt && switchAt - inputAt < 500, JSON.stringify(trusted));
    await page.keyboard.press("Control+Shift+s");
    const wasSaved = await waitForSavedBytes(outgoing, "Outgoing-bodyA", 8000).then(() => true, () => false);
    const savedOutgoing = (await fs.readFile(outgoing, "utf8")).replace(/\r\n/g, "\n").trimEnd();
    assert.equal(savedOutgoing, "# Switching note\n\nOutgoing-body" + (wasSaved ? "A" : ""));
    assert.equal(await fs.readFile(original, "utf8"), originalBytes);
    assert.equal(initialOutgoing, "# Switching note\n\nOutgoing-body\n");
    await rowLocator("aab-switch.md").click();
    await expect(editor()).toContainText(wasSaved ? "Outgoing-bodyA" : "Outgoing-body");
    await page.screenshot({ path: path.join(out, "switch-reopened.png") });
    const variant = path.basename(path.dirname(out));
    evidence.quickSwitch = { variant, wasSaved, savedOutgoing, keyGapMs: switchAt - inputAt };
    console.log("AURIS_CTRL_TAB " + JSON.stringify(evidence.quickSwitch));
    if (variant === "candidate") assert.ok(wasSaved, "candidate dropped user input after Ctrl+Tab");
    check("trusted quick switch, byte check and reopening", switchStarted);
    evidence.result = "passed";
  } catch (error) {
    evidence.result = "failed";
    evidence.error = String(error.stack || error);
    if (page) await page.screenshot({ path: path.join(out, "failure.png"), timeout: 4000 }).catch(() => {});
    throw error;
  } finally {
    await fs.writeFile(path.join(out, "result.json"), JSON.stringify(evidence, null, 2));
    console.log("AURIS_PERF_RESULT " + JSON.stringify({
      trial: path.basename(path.dirname(out)) + "/" + path.basename(out),
      result: evidence.result, installerSha256: evidence.installerSha256,
      checks: evidence.checks, memory: evidence.memory, inputSamples: evidence.inputSamples,
      manualSaveSamples: evidence.manualSaveSamples, rendererErrors: evidence.rendererErrors,
    }));
    for (const f of ["electron-startup.log", "electron-next.log"]) await fs.copyFile(path.join(userData, f), path.join(out, f)).catch(() => {});
    if (app) await app.close().catch(() => {});
    await fs.rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 }).catch(() => {});
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
