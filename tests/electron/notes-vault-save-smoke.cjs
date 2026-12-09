"use strict";

// Source Electron on an isolated profile and generated Vault. No user data.
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");

if (process.versions.electron) {
  const vault = process.env.AURIS_VAULT_SMOKE_DIR;
  if (!vault || process.env.AURIS_PACKAGED_SMOKE !== "1") throw new Error("Missing isolated smoke profile.");
  const counts = globalThis.aurisVaultSmoke = { readdir: 0, stat: 0, lstat: 0, realpath: 0, readFile: 0 };
  const initialBody = Promise.withResolvers();
  globalThis.aurisVaultBlockedInitialReads = 0;
  globalThis.aurisVaultReleaseInitialBody = initialBody.resolve;
  for (const method of Object.keys(counts)) {
    const original = fsp[method];
    fsp[method] = function(file, ...args) {
      if (typeof file === "string") {
        const relative = path.relative(vault, file);
        if (!relative || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative))) {
          counts[method]++;
          // Simulate a slow first note on a synced Vault. Its body must not
          // gate the complete file tree. No real files are held or modified.
          if (method === "readFile" && relative === "aaa-vault-save.md") {
            globalThis.aurisVaultBlockedInitialReads++;
            return initialBody.promise.then(() => original.call(this, file, ...args));
          }
        }
      }
      return original.call(this, file, ...args);
    };
  }
  // Failure evidence for this synthetic Vault only; do not alter or suppress
  // watcher behavior. Keep only recent event names, never note contents.
  const events = globalThis.aurisVaultWatchEvents = [];
  const originalWatch = fs.watch;
  fs.watch = function(file, ...args) {
    const watcher = originalWatch.call(this, file, ...args);
    if (typeof file === "string" && path.resolve(file) === path.resolve(vault)) {
      watcher.on("change", (event, name) => {
        events.push({ event, path: name == null ? null : String(name) });
        if (events.length > 64) events.shift();
      });
    }
    return watcher;
  };
  require("../../electron/main.cjs");
} else {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}

async function main() {
  const assert = require("node:assert/strict");
  const os = require("node:os");
  const { spawn } = require("node:child_process");
  const { _electron } = require("playwright");
  const { expect } = require("@playwright/test");
  const root = path.resolve(__dirname, "../..");
  const profile = await fsp.mkdtemp(path.join(os.tmpdir(), "auris-vault-save-"));
  const out = process.env.AURIS_VAULT_SMOKE_OUT || path.join(root, "release/notes-vault-save-smoke");
  const userData = path.join(profile, "profile");
  await fsp.mkdir(userData, { recursive: true });
  await fsp.mkdir(out, { recursive: true });
  const vault = await fsp.realpath(profile).then(real => path.join(real, "vault"));
  await fsp.mkdir(vault);
  // Isolate cold listing from the first-ever internal plugins mkdir event.
  await fsp.mkdir(path.join(vault, ".shadowing", "plugins"), { recursive: true });
  const fixture = path.join(vault, "aaa-vault-save.md");
  const beforeRename = path.join(vault, "aab-before-rename.md");
  const afterRename = path.join(vault, "aac-after-rename.md");
  const common = "vaultsmokeallentries";
  await fsp.writeFile(fixture, `# Aaa Vault Save\n\n${common} editor-line\n`);
  // A legacy filename which intentionally differs from its display title.
  await fsp.writeFile(beforeRename, `# Rename smoke\n\n${common} legacy-body\n`);
  const corpus = path.join(vault, "fixtures");
  await fsp.mkdir(corpus);
  for (let dir = 0; dir < 20; dir++) await fsp.mkdir(path.join(corpus, "fixture-" + dir));
  for (let start = 0; start < 9998; start += 100) {
    await Promise.all(Array.from({ length: Math.min(100, 9998 - start) }, (_, offset) => {
      const n = start + offset;
      return fsp.writeFile(path.join(corpus, "fixture-" + n % 20, "note-" + n + ".md"), `# Note ${n}\n\n${common}\n`);
    }));
  }
  await fsp.writeFile(path.join(userData, "shadowing-desktop-config.json"), JSON.stringify({
    vaultPath: vault, knownVaultRoots: [vault], pluginsEnabled: {}, mcp: { enabled: false, startOnLaunch: false },
  }));
  const base = "http://127.0.0.1:34887";
  const env = { ...process.env, CI: "1", AURIS_PACKAGED_SMOKE: "1", AURIS_PACKAGED_SMOKE_USER_DATA: userData,
    AURIS_VAULT_SMOKE_DIR: vault, SHADOWING_DESKTOP_URL: base };
  delete env.ELECTRON_RUN_AS_NODE;
  const log = fs.openSync(path.join(out, "server.log"), "w");
  const production = process.env.AURIS_VAULT_SMOKE_PRODUCTION === "1";
  const standalone = path.join(root, ".next", "standalone");
  if (production) {
    // Match the packaged static layout but keep the real Electron process
    // pointed at the isolated smoke profile, not any user installation.
    await fsp.cp(path.join(root, ".next", "static"), path.join(standalone, ".next", "static"), { recursive: true });
    await fsp.cp(path.join(root, "public"), path.join(standalone, "public"), { recursive: true });
  }
  const server = spawn(process.execPath, production
    ? [path.join(standalone, "server.js")]
    : [require.resolve("next/dist/bin/next"), "dev", "--webpack", "-p", "34887", "--hostname", "127.0.0.1"],
    { cwd: production ? standalone : root, env: { ...env, HOSTNAME: "127.0.0.1", PORT: "34887" }, stdio: ["ignore", log, log] });
  const evidence = { platform: process.platform, arch: process.arch,
    mode: production ? "source Electron + production Next standalone" : "source Electron + Next dev", checks: [] };
  let app; let page;
  try {
    await expect.poll(async () => {
      if (server.exitCode !== null) throw new Error("Next exited");
      try { return (await fetch(base + "/notes")).status; } catch { return 0; }
    }, { timeout: 180_000 }).toBe(200);
    const flags = process.platform === "linux" ? ["--no-sandbox"] : [];
    // Passing a Markdown filename as an Electron argument opens a separate
    // standalone-document session, even when the Vault sidebar is visible.
    app = await _electron.launch({ args: [...flags, __filename, "--dev"], env, timeout: 90_000 });
    page = await app.firstWindow({ timeout: 90_000 });
    page.setDefaultTimeout(30_000);
    const counts = () => app.evaluate(() => ({ ...globalThis.aurisVaultSmoke }));
    const zero = () => app.evaluate(() => {
      for (const method of Object.keys(globalThis.aurisVaultSmoke)) globalThis.aurisVaultSmoke[method] = 0;
    });
    await zero();
    const metadataProbes = io => io.stat + io.lstat + io.realpath;
    const coldStarted = performance.now();
    await page.goto(base + "/notes");
    const tree = page.getByRole("tree").first();
    const fixtureButton = tree.getByRole("button", { name: path.basename(fixture), exact: true });
    await expect(fixtureButton).toBeVisible({ timeout: 90_000 });
    const coldElapsed = performance.now() - coldStarted;
    const coldCounts = await counts();
    evidence.coldOpen = {
      treeVisibleMs: Math.round(coldElapsed),
      ...coldCounts,
      watcherEvents: await app.evaluate(() => globalThis.aurisVaultWatchEvents),
    };
    assert.ok(coldCounts.readdir > 0, "cold open did not enumerate the generated Vault");
    assert.ok(metadataProbes(coldCounts) < 100, "cold open must not stat 10,000 files: " + JSON.stringify(coldCounts));
    assert.ok(coldCounts.readFile < 20, "cold open must not read the whole Vault: " + JSON.stringify(coldCounts));
    evidence.checks.push("Cold file tree appeared before the blocked first note and without per-file stats");
    const editor = page.locator(".ProseMirror");
    const otherButton = tree.getByRole("button", { name: path.basename(beforeRename), exact: true });
    await fixtureButton.click();
    await expect(fixtureButton).toHaveAttribute("data-active", "true");
    await expect.poll(() => app.evaluate(() => globalThis.aurisVaultBlockedInitialReads)).toBeGreaterThan(0);
    const interactiveStarted = performance.now();
    await otherButton.click();
    await expect(editor).toContainText("legacy-body", { timeout: 15_000 });
    await expect(otherButton).toHaveAttribute("data-active", "true");
    await expect(editor).toHaveAttribute("contenteditable", "true");
    evidence.coldOpen.secondaryNoteUsableMs = Math.round(performance.now() - interactiveStarted);
    // Retain the cold budget through the first editable note, not just the
    // tree paint: native watcher events may be delivered after that paint.
    const interactiveCounts = evidence.coldOpen.throughSecondaryNote = await counts();
    assert.ok(metadataProbes(interactiveCounts) < 100, "cold interaction exceeded the stat budget: " + JSON.stringify(interactiveCounts));
    assert.ok(interactiveCounts.readFile < 20, "cold interaction exceeded the read budget: " + JSON.stringify(interactiveCounts));
    evidence.checks.push("A different note opened and became editable while the first disk read was still blocked");
    await app.evaluate(() => globalThis.aurisVaultReleaseInitialBody());
    await fixtureButton.click();
    await expect(fixtureButton).toHaveAttribute("data-active", "true");
    evidence.checks.push("Opened the note from the Vault file tree, not as a standalone document");
    await expect(editor).toContainText("editor-line", { timeout: 60_000 });
    const searchBox = page.getByPlaceholder(/搜索当前笔记库|search.*vault/i);
    if (!await searchBox.isVisible()) await page.getByRole("button", { name: /打开笔记检索面板|open.*search/i }).click();
    await searchBox.fill(common);
    await expect(page.getByText(/100\s*\/\s*(共\s*)?10,?000\s*(条|results)?/i)).toBeVisible({ timeout: 100_000 });
    evidence.checks.push("Warm full-text search returned all 10,000 notes");

    const saveMarker = "notes-smoke-marker-a";
    const externalMarker = "notes-smoke-marker-b";
    async function measureBodySave(file, marker, countsKey) {
      await editor.locator("p").last().click();
      await editor.press("End");
      await zero();
      const started = performance.now();
      await page.keyboard.insertText(" " + marker);
      await page.keyboard.press(process.platform === "darwin" ? "Meta+s" : "Control+s");
      await expect.poll(() => fsp.readFile(file, "utf8"), { timeout: 20_000 }).toContain(marker);
      const elapsed = Math.round(performance.now() - started);
      // Include the debounced title sync and the OS watcher echo.
      await new Promise(resolve => setTimeout(resolve, 1_500));
      const io = evidence[countsKey] = await counts();
      assert.equal(io.readdir, 0, "ordinary save must not enumerate the Vault");
      assert.ok(metadataProbes(io) < 50, JSON.stringify(io));
      assert.ok(io.readFile < 50, JSON.stringify(io));
      assert.ok((await fsp.readFile(file, "utf8")).includes(marker), "save must preserve the original path");
      return elapsed;
    }
    evidence.saveToDiskMs = await measureBodySave(fixture, saveMarker, "saveCounts");
    evidence.checks.push("UI save persisted and did not trigger a full Vault listing");

    const current = await fsp.readFile(fixture, "utf8");
    const metadata = await fsp.stat(fixture);
    const external = current.replace(saveMarker, externalMarker);
    assert.equal(Buffer.byteLength(external), metadata.size);
    await zero();
    await fsp.writeFile(fixture, external);
    await fsp.utimes(fixture, metadata.atimeMs / 1000, metadata.mtimeMs / 1000);
    const restored = await fsp.stat(fixture);
    assert.equal(restored.size, metadata.size);
    assert.ok(Math.abs(restored.mtimeMs - metadata.mtimeMs) < 2, "could not preserve the file fingerprint");
    try {
      await expect(editor).toContainText(externalMarker, { timeout: 25_000 });
    } finally {
      evidence.externalCounts = await counts();
    }
    assert.equal(await fsp.readFile(fixture, "utf8"), external);
    evidence.checks.push("Same-size, same-mtime external edit reached the open editor without a refresh");

    await editor.locator("p").last().click();
    await editor.press("End");
    await page.keyboard.insertText(" saved-after-external");
    await page.keyboard.press(process.platform === "darwin" ? "Meta+s" : "Control+s");
    await expect.poll(async () => {
      const source = await fsp.readFile(fixture, "utf8");
      return source.includes(externalMarker) && source.includes("saved-after-external");
    }, { timeout: 20_000 }).toBe(true);
    evidence.checks.push("Saving again uses the refreshed external content as the write baseline");

    if (await searchBox.isVisible()) await searchBox.fill("");
    await expect(fixtureButton).toHaveAttribute("data-active", "true");
    const legacyButton = tree.getByRole("button", { name: path.basename(beforeRename), exact: true });
    await expect(legacyButton).toBeVisible();
    await legacyButton.click();
    await expect(legacyButton).toHaveAttribute("data-active", "true");
    await expect(editor).toContainText("legacy-body");
    evidence.legacySaveToDiskMs = await measureBodySave(beforeRename, "body-only-save", "legacySaveCounts");
    await expect(legacyButton).toHaveAttribute("data-active", "true");
    assert.equal(fs.existsSync(path.join(vault, "rename-smoke.md")), false);
    evidence.checks.push("Body-only edit kept the legacy filename and avoided full Vault I/O");
    // Re-select the original note so this remains a test of an external rename
    // of an inactive file, independent from the new body-only edit scenario.
    await fixtureButton.click();
    await expect(fixtureButton).toHaveAttribute("data-active", "true");
    await fsp.rename(beforeRename, afterRename);
    await expect(tree.getByRole("button", { name: path.basename(afterRename) })).toBeVisible({ timeout: 25_000 });
    await expect(tree.getByRole("button", { name: path.basename(beforeRename) })).toHaveCount(0);
    evidence.checks.push("External rename reconciled the file tree");

    const conflictDialog = page.getByRole("dialog", { name: "外部编辑器冲突" });
    await expect(conflictDialog).toHaveCount(0);
    await editor.locator("p").last().click();
    await editor.press("End");
    await page.keyboard.insertText(" local-unsaved-before-conflict");
    await expect(editor).toContainText("local-unsaved-before-conflict");
    const oldDisk = await fsp.readFile(fixture, "utf8");
    assert.ok(!oldDisk.includes("local-unsaved-before-conflict"), "local fixture edit was already saved");
    const competingDisk = oldDisk + "\nexternal-dirty-conflict-marker\n";
    await fsp.writeFile(fixture, competingDisk);
    await expect(conflictDialog).toBeVisible({ timeout: 15_000 });
    await expect(editor).toContainText("local-unsaved-before-conflict");
    assert.equal(await fsp.readFile(fixture, "utf8"), competingDisk);
    evidence.checks.push("Real external write to a dirty note showed a conflict and left both versions intact");
    evidence.status = "passed";
  } catch (error) {
    evidence.status = "failed";
    evidence.error = error.stack;
    if (app) evidence.watcherEvents = await app.evaluate(() => globalThis.aurisVaultWatchEvents).catch(() => []);
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(out, "failed.png") }).catch(() => {});
    throw error;
  } finally {
    await fsp.writeFile(path.join(out, "evidence.json"), JSON.stringify(evidence, null, 2));
    if (app) {
      await app.evaluate(() => globalThis.aurisVaultReleaseInitialBody()).catch(() => {});
      await app.close().catch(() => {});
    }
    server.kill();
    fs.closeSync(log);
    await fsp.rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
  }
  console.log(JSON.stringify(evidence, null, 2));
}
