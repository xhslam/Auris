
"use strict";
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createReadStream } = require("node:fs");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { setTimeout: sleep } = require("node:timers/promises");
const { _electron } = require("playwright");
const { seed } = require("./desktop-startup-benchmark.cjs");
const out = path.resolve("update-migration-evidence");
const sha = (file) => new Promise((resolve, reject) => {
  const h = crypto.createHash("sha256");
  createReadStream(file).on("data", bytes => h.update(bytes)).on("error", reject).on("end", () => resolve(h.digest("hex")));
});
async function inspectVersion(exe, data, root, expectedVersion) {
  const app = await _electron.launch({ executablePath: exe, cwd: root, env: data.env, args: ["--user-data-dir=" + data.userData], timeout: 90_000 });
  const evidence = await app.evaluate(({ app }) => [app.isPackaged, app.getVersion(), app.getPath("userData")]);
  assert.equal(evidence[0], true);
  assert.equal(evidence[1], expectedVersion);
  assert.equal(path.resolve(evidence[2]).toLowerCase(), path.resolve(data.userData).toLowerCase());
  const page = await app.firstWindow({ timeout: 90_000 });
  await page.waitForURL(url => url.protocol === "http:" && url.hostname === "127.0.0.1" && url.pathname === "/", { waitUntil: "domcontentloaded", timeout: 90_000 });
  return { app, page, origin: new URL(page.url()).origin };
}
async function openNote(page) {
  await page.getByRole("link", { name: "本地笔记", exact: true }).click({ timeout: 60_000 });
  const tree = page.getByRole("tree").first();
  const group = tree.getByRole("button", { name: "group-0", exact: true });
  await group.waitFor({ state: "visible", timeout: 30_000 });
  if (await group.getAttribute("aria-expanded") !== "true") await group.click();
  await tree.getByRole("button", { name: "note-0.md", exact: true }).click({ timeout: 15_000 });
  const editor = page.locator('.ProseMirror[contenteditable="true"]').first();
  await editor.waitFor({ state: "visible", timeout: 30_000 });
  return editor;
}
async function main() {
  console.log('START real Windows packaged update test');
  const root = await fs.mkdtemp(path.join(process.env.RUNNER_TEMP, "auris-update-"));
  const installation = path.join(root, "installation"), exe = path.join(installation, "Auris.exe");
  const data = await seed(root, 1);
  const note = path.join(root, "vault", "group-0", "note-0.md");
  const marker = "Windows version update preservation marker 771";
  const installer = path.resolve("release/Auris-1.0.56-win-x64.exe");
  const asar = path.join(installation, "resources", "app.asar");
  const candidateHash = await sha("release/win-unpacked/resources/app.asar");
  const size = (await fs.stat(installer)).size;
  const artifactDigest = await new Promise((resolve, reject) => {
    const h = crypto.createHash("sha512");
    createReadStream(installer).on("data", b => h.update(b)).on("error", reject).on("end", () => resolve(h.digest("base64")));
  });
  const filename = path.basename(installer);
  const yaml = require("yaml");
  const manifest = yaml.stringify({ version: "1.0.56", files: [{ url: filename, sha512: artifactDigest, size }], path: filename, sha512: artifactDigest, releaseDate: new Date().toISOString(), releaseNotes: "Private synthetic migration" });
  const evidence = { phases: [], requests: [], candidateHash, timings: {} };
  const phase = (name) => { const at = Date.now(); evidence.phases.push({ name, at }); console.log(at, name); };
  const hardDeadline = setTimeout(() => { console.error("Migration harness hard deadline expired"); process.exit(1); }, 720_000);
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    evidence.requests.push([req.method, pathname, Boolean(req.headers.range)]);
    if (pathname === "/latest.yml") { res.setHeader("Content-Type", "text/yaml"); return res.end(manifest); }
    if (pathname !== "/" + filename) { res.statusCode = 404; return res.end(); }
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
    const start = range ? Number(range[1]) : 0, end = range && range[2] ? Number(range[2]) : size - 1;
    if (range) { res.statusCode = 206; res.setHeader("Content-Range", "bytes " + start + "-" + end + "/" + size); }
    res.setHeader("Content-Length", end - start + 1);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Type", "application/octet-stream");
    if (req.method === "HEAD") return res.end();
    createReadStream(installer, { start, end }).on("error", e => res.destroy(e)).pipe(res);
  });
  let session;
  await fs.mkdir(out, { recursive: true });
  try {
    phase("silent install verified original release");
    assert(!installation.includes(" "));
    execFileSync(path.resolve("baseline/Auris-1.0.55-win-x64.exe"), ["/S", "/D=" + installation], { timeout: 120_000, stdio: "inherit" });
    await fs.stat(exe);
    assert.notEqual(await sha(asar), candidateHash);
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const feedConfig = path.join(installation, "resources", "app-update.yml");
    const original = yaml.parse(await fs.readFile(feedConfig, "utf8"));
    assert.equal(original.provider, "github");
    // Only this disposable installed copy points to loopback; no artifact we ship changes feeds.
    await fs.writeFile(feedConfig, yaml.stringify({ ...original, owner: undefined, repo: undefined, provider: "generic", url: "http://127.0.0.1:" + server.address().port, useMultipleRangeRequest: false }));
    phase("run packaged 1.0.55 and edit+save real synthetic note");
    session = await inspectVersion(exe, data, root, "1.0.55");
    const editor = await openNote(session.page);
    await editor.locator("h1").click();
    await editor.press("End");
    await session.page.keyboard.insertText(" " + marker);
    await session.page.keyboard.press("Control+s");
    for (let i = 0; i < 120 && !(await fs.readFile(note, "utf8")).includes(marker); i++) await sleep(250);
    assert((await fs.readFile(note, "utf8")).includes(marker));
    phase("actual settings update discovery, download and explicit restart");
    await session.page.goto(session.origin + "/settings?section=about&check=1#updates", { waitUntil: "domcontentloaded" });
    const download = session.page.getByRole("button", { name: "下载更新", exact: true });
    await download.waitFor({ state: "visible", timeout: 60_000 });
    const before = await sha(asar);
    const downloadAt = Date.now();
    await download.click();
    const restart = session.page.getByRole("button", { name: "重启并安装", exact: true });
    await restart.waitFor({ state: "visible", timeout: 120_000 });
    evidence.timings.downloadToReadyMs = Date.now() - downloadAt;
    assert.equal(await sha(asar), before, "Download must not replace running package");
    const restartAt = Date.now();
    await restart.click({ noWaitAfter: true }).catch(e => {
      if (!/closed|destroyed/i.test(String(e))) throw e;
    });
    phase("verify actual installed bytes without manually invoking the new installer");
    let installed;
    for (let i = 0; i < 150; i++) {
      installed = await sha(asar).catch(() => null);
      if (installed === candidateHash) break;
      await sleep(1000);
    }
    assert.equal(installed, candidateHash);
    evidence.timings.restartToInstallMs = Date.now() - restartAt;
    const received = evidence.requests.some(([method, url]) => method === "GET" && url === "/" + filename);
    assert(received, "Missing actual installer request");
    // Updater may auto-run detached without Playwright flags. Stop only processes
    // whose ExecutablePath equals the disposable installed path before inspecting the new app.
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "$p = '" + exe.replace(/'/g, "''") + "'; Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $p } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"], { timeout: 30_000 });
    await sleep(1200);
    phase("reopen candidate against same disk profile and verify note");
    session = await inspectVersion(exe, data, root, "1.0.56");
    const nextEditor = await openNote(session.page);
    await nextEditor.getByText(marker, { exact: false }).waitFor({ timeout: 20_000 });
    assert.equal((await fs.readFile(note, "utf8")).split(marker).length, 2);
    evidence.timings.restartToReopenedEditableNoteMs = Date.now() - restartAt;
    evidence.success = true;
  } finally {
    console.log(JSON.stringify(evidence));
    server.closeAllConnections();
    server.close();
    await fs.writeFile(path.join(out, "result.json"), JSON.stringify(evidence, null, 2));
    await Promise.race([session?.app.close().catch(() => {}), sleep(4000)]);
    clearTimeout(hardDeadline);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
