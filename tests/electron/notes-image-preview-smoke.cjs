"use strict";
// Real Electron + existing Vault IPC; never touches the user's Vault/profile.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { spawn } = require("node:child_process");
const { _electron } = require("playwright");
const { expect } = require("@playwright/test");
const root = path.resolve(__dirname, "../..");
const out = path.join(root, "release/notes-image-preview-smoke");

function crc32(buffer) {
  let crc = -1;
  for (const byte of buffer) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  return (crc ^ -1) >>> 0;
}
function png(width = 640, height = 400) {
  const chunk = (type, data) => {
    const name = Buffer.from(type); const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
    return Buffer.concat([length, name, data, crc]);
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height, 180);
  // Synthetic landscape fixture, visibly distinct from a loading placeholder.
  for (let row = 0; row < height; row++) {
    rows[row * (width * 3 + 1)] = 0;
    const y = 400 * row / height;
    for (let column = 0; column < width; column++) {
      const x = 640 * column / width;
      const hill = y > 260 + Math.sin(x / 85) * 42;
      const mountain = y > 210 + Math.sin(x / 125 + 1) * 64;
      const sun = (x - 470) ** 2 + (y - 95) ** 2 < 34 ** 2;
      const color = sun ? [255, 218, 135] : hill ? [41, 91, 76] : mountain ? [92, 139, 132] : [142 + Math.round(y / 8), 188 + Math.round(y / 12), 207];
      const pixel = row * (width * 3 + 1) + 1 + column * 3;
      for (let channel = 0; channel < 3; channel++) rows[pixel + channel] = color[channel];
    }
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
async function main() {
  fs.mkdirSync(out, {recursive: true});
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "auris-image-preview-"));
  const vault = path.join(profile, "vault");
  const userData = path.join(profile, "user-data");
  fs.mkdirSync(vault); fs.mkdirSync(userData); fs.mkdirSync(path.join(vault, "附件"));
  const fixture = path.join(vault, "查看测试.md");
  const original = "# 查看测试\n\n原笔记内容不能改变。\n\n![正文宽图](<附件/宽图.png>)\n\n[![带链接的图](<附件/宽图.png>)](https://example.invalid)\n";
  fs.writeFileSync(fixture, original);
  const imageName = "中文 %20 图片.png";
  fs.writeFileSync(path.join(vault, "附件", imageName), png());
  const wide = png(2200, 960);
  fs.writeFileSync(path.join(vault, "附件", "宽图.png"), wide);
  fs.writeFileSync(path.join(userData, "shadowing-desktop-config.json"), JSON.stringify({ vaultPath: vault, knownVaultRoots: [vault], pluginsEnabled: {}, mcp: { enabled: false, startOnLaunch: false } }));
  const env = { ...process.env, AURIS_PACKAGED_SMOKE: "1", AURIS_PACKAGED_SMOKE_USER_DATA: userData, SHADOWING_DESKTOP_URL: "http://127.0.0.1:34887" };
  delete env.ELECTRON_RUN_AS_NODE;
  const log = fs.openSync(path.join(out, "server.log"), "w");
  const server = spawn(process.execPath, [require.resolve("next/dist/bin/next"), "dev", "--webpack", "-p", "34887", "--hostname", "127.0.0.1"], {cwd: root, env, stdio: ["ignore", log, log]});
  let app; let page;
  const evidence = { checks: [], rendererErrors: [], startupWarnings: [] };
  let previewStarted = false;
  try {
    await expect.poll(async () => { if (server.exitCode !== null) throw new Error("Next exited"); try { return (await fetch(env.SHADOWING_DESKTOP_URL + "/notes")).status; } catch { return 0; } }, {timeout: 120000}).toBe(200);
    app = await _electron.launch({args: [path.join(root, "electron/main.cjs"), "--dev", ...(process.platform === "linux" ? ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", ...(process.env.AURIS_IMAGE_TEST_HEADLESS ? ["--ozone-platform=headless"] : [])] : []), fixture], env, timeout: 60000});
    page = await app.firstWindow({timeout: 60000});
    if (!/\/notes(?:[/?#]|$)/.test(page.url())) {
      await page.goto(env.SHADOWING_DESKTOP_URL + "/notes", {waitUntil: "domcontentloaded", timeout: 60000});
    }
    page.setDefaultTimeout(20000);
    page.on("pageerror", error => (previewStarted ? evidence.rendererErrors : evidence.startupWarnings).push(error.message));
    const note = page.getByRole("button", {name: "查看测试.md", exact: true});
    await note.waitFor({state: "visible"});
    await note.click();
    await page.locator(".ProseMirror").waitFor({state: "visible"});
    const editor = page.locator(".ProseMirror");
    await editor.evaluate(el => el.dataset.previewEditorIdentity = "preserved");
    const native = await app.browserWindow(page);
    await native.evaluate(window => window.setSize(1280, 820));
    const bodyImage = editor.locator('img[alt="正文宽图"]');
    await expect.poll(() => bodyImage.evaluate(img => img.naturalWidth)).toBe(2200);
    for (const size of [[1280, 820], [1160, 700]]) {
      await native.evaluate((window, dimensions) => window.setSize(...dimensions), size);
      await expect.poll(() => bodyImage.evaluate(img => {
        const rect = img.getBoundingClientRect();
        const editor = img.closest(".ProseMirror");
        const p = img.parentElement;
        return rect.width <= p.clientWidth + 1 && editor.scrollWidth <= editor.clientWidth + 1 &&
          Math.abs(rect.height / rect.width - img.naturalHeight / img.naturalWidth) < 0.004;
      })).toBe(true);
    }
    await native.evaluate(window => window.setSize(1280, 820));
    await bodyImage.scrollIntoViewIfNeeded();
    await page.screenshot({path: path.join(out, "article-image.png")});
    // A plain editor click still selects, never opens the read-only viewer.
    await bodyImage.click();
    await expect(page.getByRole("dialog", {name: "查看正文图片"})).toHaveCount(0);
    const selection = await page.evaluate(() => document.getSelection()?.toString());
    await bodyImage.click({modifiers: ["Alt"]});
    const modal = page.getByRole("dialog", {name: "查看正文图片"});
    await expect(modal).toBeVisible();
    const inspected = modal.getByRole("img");
    await expect.poll(() => inspected.evaluate(img => img.naturalWidth)).toBe(2200);
    const fit = await inspected.boundingBox();
    assert(fit && fit.width < 2200 && fit.height < 960);
    await page.screenshot({path: path.join(out, "article-inspection.png")});
    await modal.getByRole("button", {name: "200%"}).click();
    await expect.poll(async () => (await inspected.boundingBox())?.width).toBe(4400);
    const stage = modal.getByLabel("图片画布");
    const stageBounds = await stage.boundingBox();
    const imageBeforeDrag = await inspected.boundingBox();
    await page.mouse.move(stageBounds.x + stageBounds.width / 2, stageBounds.y + stageBounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(stageBounds.x + stageBounds.width / 2 + 85, stageBounds.y + stageBounds.height / 2 + 40, {steps: 5});
    await page.mouse.up();
    await expect.poll(async () => Math.round((await inspected.boundingBox()).x - imageBeforeDrag.x)).toBe(85);
    await page.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);
    assert.equal(await page.evaluate(() => document.getSelection()?.toString()), selection);
    await bodyImage.click({button: "right"});
    await page.getByRole("menuitem", {name: "查看图片…"}).click();
    await expect(modal).toBeVisible();
    await modal.getByRole("button", {name: "关闭图片"}).click();
    await expect(modal).toHaveCount(0);
    evidence.checks.push("真实 2200px 正文插图在宽/窄窗等比适宽；Alt+点击/右键、200%/拖动/Esc 均可用，未更改选区");
    previewStarted = true;
    const row = page.getByRole("button", {name: imageName, exact: true});
    await row.focus();
    await page.keyboard.press("Space");
    const quickLook = page.getByRole("dialog", {name: "快速查看图片"});
    await expect(quickLook).toBeVisible();
    await expect.poll(() => quickLook.getByRole("img").evaluate(img => img.naturalWidth)).toBe(640);
    await page.keyboard.press("Space");
    await expect(quickLook).toHaveCount(0);
    await expect(row).toBeFocused();
    evidence.checks.push("文件树空格 Quick Look 能打开/关闭，焦点返回原文件");

    await page.getByRole("button", {name: imageName, exact: true}).click();
    const panel = page.getByRole("region", {name: "图片查看", exact: true});
    const image = panel.getByRole("img");
    await expect.poll(() => image.evaluate(img => img.naturalWidth)).toBe(640);
    await expect(editor).toBeHidden();
    const tab = page.getByRole("group", {name: "已打开的图片"}).getByRole("button", {name: imageName, exact: true});
    await expect(tab).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", {name: /返回笔记/}).click();
    await expect(editor).toBeVisible();
    await tab.click();
    await expect(panel).toBeVisible();
    await expect.poll(() => image.evaluate(img => img.naturalWidth)).toBe(640);
    evidence.checks.push("独立图保留在底栏标签，可以回到原笔记再切回图片");
    evidence.checks.push("点击中文/空格/字面%20路径 PNG，安全协议实际解码 640px 图片，编辑器隐藏而非卸载");
    await panel.getByRole("button", {name: "原图", exact: true}).click();
    await expect(panel.getByText("100%", {exact: true})).toBeVisible();
    await panel.getByRole("button", {name: "放大图片"}).click();
    await expect(panel.getByText("125%", {exact: true})).toBeVisible();
    await panel.getByRole("button", {name: "适应窗口"}).click();
    const bounds = await image.boundingBox();
    assert(bounds && bounds.width > 0 && bounds.height > 0);
    await page.screenshot({path: path.join(out, "image-preview.png")});
    evidence.bounds = bounds;
    evidence.checks.push("原图/缩放/适应窗口可操作，截图确认真实可见图片");
    await panel.getByRole("button", {name: "关闭图片"}).click();
    await expect(editor).toBeVisible();
    await expect(editor).toHaveAttribute("data-preview-editor-identity", "preserved");
    assert.equal(fs.readFileSync(fixture, "utf8"), original);
    assert.deepEqual(fs.readFileSync(path.join(vault, "附件", imageName)), png());
    assert.deepEqual(fs.readFileSync(path.join(vault, "附件", "宽图.png")), wide);
    evidence.checks.push("关闭图片返回同一编辑器，Markdown 和 PNG 原文件完全未变");
    assert.deepEqual(evidence.rendererErrors, []);
    evidence.status = evidence.startupWarnings.length ? "passed-with-startup-warning" : "passed";
  } catch (error) {
    evidence.status = "failed"; evidence.error = error.stack;
    if (page && !page.isClosed()) await page.screenshot({path: path.join(out, "failed.png")});
    throw error;
  } finally {
    fs.writeFileSync(path.join(out, "evidence.json"), JSON.stringify(evidence, null, 2));
    if (app) await app.close();
    server.kill(); fs.closeSync(log);
    fs.rmSync(profile, {recursive: true, force: true});
  }
  console.log(JSON.stringify(evidence, null, 2));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
