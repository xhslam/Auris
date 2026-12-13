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
  const evidence = { app: exe, expected: "1.0.57", files: 10000, checks: [], rendererErrors: [], platform: process.platform, runner: process.env.RUNNER_OS, memory: {},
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
  const buckets = Array.from({ length: 20 }, (_, i) => path.join(vault, "archive", "bucket-" + i));
  await Promise.all(buckets.map(p => fs.mkdir(p, { recursive: true })));
  for (let start = 1; start < 10000; start += 125) {
    await Promise.all(Array.from({ length: Math.min(125, 10000 - start) }, (_, i) => {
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
    assert.equal(runtime.version, "1.0.57");
    assert.equal(runtime.isPackaged, true);
    assert.equal(path.resolve(runtime.profile).toLowerCase(), userData.toLowerCase());
    page = await app.firstWindow({ timeout: 90000 });
    check("process launch to first window", startup);
    page.on("pageerror", error => evidence.rendererErrors.push(String(error)));
    page.setDefaultTimeout(35000);
    let started = performance.now();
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
    await editor().press("End");
    await page.evaluate(() => {
      window.__aurisPerfInputs = [];
      document.addEventListener("input", e => {
        if (!e.isTrusted || !e.target.closest?.('.ProseMirror[contenteditable="true"]')) return;
        const at = performance.now();
        requestAnimationFrame(() => requestAnimationFrame(() => {
          window.__aurisPerfInputs.push({ data: e.data, delayMs: performance.now() - at });
        }));
      }, true);
    });
    const payload = " typing-check-42-auris";
    started = performance.now();
    for (const ch of payload) {
      await page.keyboard.insertText(ch);
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    }
    await expect(editor()).toContainText(payload.trim());
    evidence.inputSamples = await page.evaluate(() => window.__aurisPerfInputs);
    assert.equal(evidence.inputSamples.map(x => x.data).join(""), payload);
    check("trusted sustained typing and visible text", started);
    const toSave = " durable-check-7";
    started = performance.now();
    await page.keyboard.insertText(toSave);
    await waitForSavedBytes(original, toSave.trim());
    check("trusted edit to read-back of saved Markdown", started);
    const expectedBody = "keep this original typing-check-42-auris durable-check-7";
    assert.ok((await fs.readFile(original, "utf8")).includes(expectedBody));
    let expected = expectedBody;
    evidence.manualSaveSamples = [];
    for (let i = 0; i < 3; i++) {
      const addition = " manual-" + i;
      await editor().press("End");
      started = performance.now();
      await page.keyboard.insertText(addition);
      await page.keyboard.press("Control+s");
      expected += addition;
      await waitForSavedBytes(original, expected);
      evidence.manualSaveSamples.push(+(performance.now() - started).toFixed(2));
      await new Promise(r => setTimeout(r, 375));
    }
    const originalAfterEdit = await fs.readFile(original, "utf8");
    assert.ok(originalAfterEdit.includes(expected));
    await page.screenshot({ path: path.join(out, "notes-typed.png") });
    const external = "zz-external-add.md";
    started = performance.now();
    await fs.writeFile(path.join(vault, external), "# Added outside the app\n\nExternal addition bytes.\n");
    await sidebar.getByRole("button", { name: "筛选文件", exact: true }).click();
    await sidebar.getByPlaceholder("筛选文件…").fill(external);
    await expect(rowLocator(external)).toBeVisible({ timeout: 60000 });
    await rowLocator(external).click();
    await expect(editor()).toContainText("External addition bytes.", { timeout: 60000 });
    check("external add through watcher, locate and open", started);
    const switchStarted = performance.now();
    await expect(currentPath).toHaveText(external);
    await editor().locator("p").filter({ hasText: "External addition bytes." }).click();
    await page.keyboard.press("End");
    const before = await page.evaluate(() => window.__aurisPerfInputs.length);
    await page.keyboard.type("A");
    await page.keyboard.press("Control+Tab");
    await expect(currentPath).toHaveText("aaa-original.md", { timeout: 15000 });
    await expect(editor()).toContainText(expected, { timeout: 15000 });
    await page.keyboard.press("Control+Shift+s");
    await wait(() => page.evaluate(n => window.__aurisPerfInputs.slice(n).some(x => x.data === "A"), before)).toBe(true);
    const outgoingFile = path.join(vault, external);
    const savedBeforeTimeout = await waitForSavedBytes(outgoingFile, "External addition bytes.A", 6000).then(() => true, () => false);
    const savedOutgoing = (await fs.readFile(outgoingFile, "utf8")).replace(/\r\n/g, "\n").trimEnd();
    assert.ok(savedOutgoing === "# Added outside the app\n\nExternal addition bytes.A" ||
      savedOutgoing === "# Added outside the app\n\nExternal addition bytes.", "Unexpected outgoing file changes");
    assert.equal(await fs.readFile(original, "utf8"), originalAfterEdit);
    evidence.quickSwitch = { savedBeforeTimeout, savedOutgoing };
    console.log("AURIS_CTRL_TAB " + JSON.stringify({variant: path.basename(path.dirname(out)), ...evidence.quickSwitch}));
    if (path.basename(path.dirname(out)) === "candidate") assert.equal(savedBeforeTimeout, true, "candidate dropped user input after Ctrl+Tab");
    check("immediate Ctrl+Tab checked outgoing and incoming bytes", switchStarted);
    await sidebar.getByPlaceholder("筛选文件…").fill("aaa-original");
    await rowLocator("aaa-original.md").click();
    await expect(currentPath).toHaveText("aaa-original.md");
    evidence.memory.afterTypingAndOpen = await sampleMemory();

    await sidebar.getByPlaceholder("筛选文件…").fill("hidden-by-filter");
    await sidebar.getByRole("button", { name: "新建文件夹", exact: true }).click();
    const folder = "验收空文件夹";
    const input = page.getByRole("dialog").getByRole("textbox");
    await input.fill(folder);
    started = performance.now();
    await input.press("Enter");
    await expect(sidebar.getByText(folder, { exact: true })).toBeInViewport({ timeout: 35000 });
    assert.deepEqual(await fs.readdir(path.join(vault, folder)), []);
    await expect(currentPath).toHaveText("aaa-original.md");
    check("creates and reveals empty folder without moving editor", started);

    started = performance.now();
    await sidebar.getByRole("button", { name: "新建 Markdown 文件", exact: true }).click();
    await expect(currentPath).toHaveText(/^study-note-\d+\.md$/, { timeout: 35000 });
    const first = (await currentPath.textContent()).trim();
    await expect(rowLocator(first)).toBeInViewport();
    assert.equal(await fs.readFile(path.join(vault, first), "utf8"), "");
    check("creates blank note on disk and reveals row", started);

    started = performance.now();
    const title = "Native Title Check";
    const inputTitle = page.getByRole("textbox", { name: "Note title", exact: true });
    await inputTitle.fill(title);
    await inputTitle.press("Enter");
    await expect(sidebar.getByText(title, { exact: true })).toBeVisible({ timeout: 35000 });
    check("title edit to visible sidebar label", started);
    const canonical = "native-title-check.md";
    await wait(() => exists(path.join(vault, canonical)), 120000).toBe(true);
    await expect(currentPath).toHaveText(canonical, { timeout: 120000 });
    const saved = await fs.readFile(path.join(vault, canonical), "utf8");
    assert.match(saved, /^# Native Title Check/);
    check("title updates in tree and persists to renamed file", started);

    started = performance.now();
    await rowLocator(canonical).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    const alert = page.getByRole("alertdialog");
    await expect(alert).toContainText("回收站");
    const confirmed = performance.now();
    await alert.getByRole("button", { name: "删除", exact: true }).click();
    await wait(() => exists(path.join(vault, canonical))).toBe(false);
    check("trash confirm to file absent on disk", confirmed);
    await expect(rowLocator(canonical)).toHaveCount(0, { timeout: 30000 });
    await expect(currentPath).not.toHaveText(canonical);
    check("trash confirm to disk disappearance and row removal", confirmed);
    check("trash removes file and sidebar row", started);

    started = performance.now();
    await page.getByRole("button", { name: "More note actions", exact: true }).click();
    await page.getByRole("button", { name: "恢复最近删除", exact: true }).click();
    await wait(async () => fs.readFile(path.join(vault, canonical), "utf8").catch(() => null)).toBe(saved);
    await expect(currentPath).toHaveText(canonical, { timeout: 45000 });
    assert.equal(await fs.readFile(original, "utf8"), originalAfterEdit);
    evidence.memory.afterMutations = await sampleMemory();
    check("restore roundtrip preserves exact bytes and original note", started);
    await page.screenshot({ path: path.join(out, "notes-restored.png") });
    // End each fresh-profile trial with a truly competing write. Neither version
    // is allowed to be silently overwritten as the candidate saves sooner.
    const finalFilter = sidebar.getByPlaceholder("筛选文件…");
    if (!(await finalFilter.isVisible())) await sidebar.getByRole("button", { name: "筛选文件", exact: true }).click();
    await finalFilter.fill("aaa-original");
    await rowLocator("aaa-original.md").click();
    await expect(editor()).toContainText(expected, { timeout: 60000 });
    await editor().locator("p").last().click();
    await editor().press("End");
    await page.keyboard.insertText(" protected-local-draft");
    const externalVersion = originalAfterEdit.replace("# Original note", "# Original note\n\ncompeting-disk-change");
    await fs.writeFile(original, externalVersion);
    await expect(page.getByRole("dialog", { name: "外部编辑器冲突" })).toBeVisible({ timeout: 15000 });
    await expect(editor()).toContainText("protected-local-draft");
    assert.equal(await fs.readFile(original, "utf8"), externalVersion);
    await page.screenshot({ path: path.join(out, "notes-conflict-preserved.png") });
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
