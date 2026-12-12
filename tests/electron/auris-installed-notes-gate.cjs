"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { _electron } = require(path.resolve("node_modules/playwright"));
const { expect } = require(path.resolve("node_modules/@playwright/test"));

async function main() {
  const exe = path.resolve(process.argv[2]);
  const nsis = path.resolve(process.argv[3]);
  const out = path.resolve(process.argv[4]);
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "auris-notes-accept-"));
  const vault = path.join(temporary, "vault");
  const userData = path.join(temporary, "user-data");
  const evidence = { app: exe, expected: "1.0.57", files: 10000, checks: [], rendererErrors: [],
    installerSha256: crypto.createHash("sha256").update(await fs.readFile(nsis)).digest("hex") };
  const exists = target => fs.access(target).then(() => true, () => false);
  const wait = (fn, limit = 45000) => expect.poll(fn, { timeout: limit, intervals: [100, 250, 500, 1000] });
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
  const env = { ...process.env, AURIS_PACKAGED_SMOKE: "1", AURIS_PACKAGED_SMOKE_USER_DATA: userData };
  for (const k of ["SHADOWING_DESKTOP_URL","ELECTRON_RUN_AS_NODE","NODE_OPTIONS","NODE_PATH","GH_TOKEN","GITHUB_TOKEN"]) delete env[k];
  let app, page;
  const rowLocator = p => page.locator('button[title$=" · ' + p + '"]');
  const check = (name, start) => { evidence.checks.push({ name, elapsedMs: Date.now() - start }); console.log("PASS", name, Date.now() - start); };
  try {
    app = await _electron.launch({ executablePath: exe, args: ["--user-data-dir=" + userData], env, timeout: 90000 });
    const runtime = await app.evaluate(({ app }) => ({ version: app.getVersion(), isPackaged: app.isPackaged, profile: app.getPath("userData") }));
    assert.equal(runtime.version, "1.0.57");
    assert.equal(runtime.isPackaged, true);
    assert.equal(path.resolve(runtime.profile).toLowerCase(), userData.toLowerCase());
    page = await app.firstWindow({ timeout: 90000 });
    page.on("pageerror", error => evidence.rendererErrors.push(String(error)));
    page.setDefaultTimeout(35000);
    let started = Date.now();
    if (!new URL(page.url()).pathname.startsWith("/notes")) {
      await page.getByRole("link", { name: "本地笔记" }).click({ timeout: 75000 });
    }
    const sidebar = page.getByRole("complementary", { name: "笔记文件栏" });
    const currentPath = page.locator(".notes-v2__document-path");
    await expect(currentPath).toHaveText("aaa-original.md", { timeout: 100000 });
    await expect(rowLocator("aaa-original.md")).toBeInViewport({ timeout: 60000 });
    check("published-shape packaged executable opens 10000-note Vault", started);

    await sidebar.getByRole("button", { name: "筛选文件", exact: true }).click();
    await sidebar.getByPlaceholder("筛选文件…").fill("hidden-by-filter");
    await sidebar.getByRole("button", { name: "新建文件夹", exact: true }).click();
    const folder = "验收空文件夹";
    const input = page.getByRole("dialog").getByRole("textbox");
    await input.fill(folder);
    started = Date.now();
    await input.press("Enter");
    await expect(sidebar.getByText(folder, { exact: true })).toBeInViewport({ timeout: 35000 });
    assert.deepEqual(await fs.readdir(path.join(vault, folder)), []);
    await expect(currentPath).toHaveText("aaa-original.md");
    check("creates and reveals empty folder without moving editor", started);

    started = Date.now();
    await sidebar.getByRole("button", { name: "新建 Markdown 文件", exact: true }).click();
    await expect(currentPath).toHaveText(/^study-note-\d+\.md$/, { timeout: 35000 });
    const first = (await currentPath.textContent()).trim();
    await expect(rowLocator(first)).toBeInViewport();
    assert.equal(await fs.readFile(path.join(vault, first), "utf8"), "");
    check("creates blank note on disk and reveals row", started);

    started = Date.now();
    const title = "Native Title Check";
    const inputTitle = page.getByRole("textbox", { name: "Note title", exact: true });
    await inputTitle.fill(title);
    await inputTitle.press("Enter");
    await expect(sidebar.getByText(title, { exact: true })).toBeVisible({ timeout: 35000 });
    const canonical = "native-title-check.md";
    await wait(() => exists(path.join(vault, canonical)), 120000).toBe(true);
    await expect(currentPath).toHaveText(canonical, { timeout: 120000 });
    const saved = await fs.readFile(path.join(vault, canonical), "utf8");
    assert.match(saved, /^# Native Title Check/);
    check("title updates in tree and persists to renamed file", started);

    started = Date.now();
    await rowLocator(canonical).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    const alert = page.getByRole("alertdialog");
    await expect(alert).toContainText("回收站");
    await alert.getByRole("button", { name: "删除", exact: true }).click();
    await wait(() => exists(path.join(vault, canonical))).toBe(false);
    await expect(rowLocator(canonical)).toHaveCount(0);
    await expect(currentPath).not.toHaveText(canonical);
    check("trash removes file and sidebar row", started);

    started = Date.now();
    await page.getByRole("button", { name: "More note actions", exact: true }).click();
    await page.getByRole("button", { name: "恢复最近删除", exact: true }).click();
    await wait(async () => fs.readFile(path.join(vault, canonical), "utf8").catch(() => null)).toBe(saved);
    await expect(currentPath).toHaveText(canonical, { timeout: 45000 });
    assert.equal(await fs.readFile(path.join(vault, "aaa-original.md"), "utf8"), "# Original note\n\nkeep this original\n");
    check("restore roundtrip preserves exact bytes and original note", started);
    await page.screenshot({ path: path.join(out, "notes-restored.png") });
    evidence.result = "passed";
  } catch (error) {
    evidence.result = "failed";
    evidence.error = String(error.stack || error);
    if (page) await page.screenshot({ path: path.join(out, "failure.png"), timeout: 4000 }).catch(() => {});
    throw error;
  } finally {
    await fs.writeFile(path.join(out, "result.json"), JSON.stringify(evidence, null, 2));
    for (const f of ["electron-startup.log", "electron-next.log"]) await fs.copyFile(path.join(userData, f), path.join(out, f)).catch(() => {});
    if (app) await app.close().catch(() => {});
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
