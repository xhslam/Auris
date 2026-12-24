"use strict";
const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
const { parse, stringify } = require("smol-toml");
const { installMcpClient, migrateLegacyMacCodexEntry } = require("../../electron/auris-mcp-installer.cjs");

(async () => {
  assert.equal(process.platform, "darwin");
  const dmgs = fs.readdirSync("release").filter((file) => file.endsWith(".dmg"));
  assert.equal(dmgs.length, 1, "expected one candidate DMG");
  const root = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), "auris-codex-"));
  const mount = path.join(root, "volume");
  const home = path.join(root, "home");
  const config = path.join(home, ".codex", "config.toml");
  const copy = path.join(root, "Auris Verification.app");
  fs.mkdirSync(mount);
  fs.mkdirSync(home);
  let desktop, runner, mock, monitor, mounted = false;
  try {
    execFileSync("hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", mount, path.resolve("release", dmgs[0])]);
    mounted = true;
    execFileSync("ditto", [path.join(mount, "Auris.app"), copy]);
    const exe = path.join(copy, "Contents/MacOS/Auris");
    const command = path.join(copy, "Contents/Resources/auris-notes-mcp");
    const script = path.join(copy, "Contents/Resources/app.asar/electron/auris-notes-mcp-server.mjs");
    fs.accessSync(command, fs.constants.X_OK);
    const swift = path.join(root, "window.swift");
    const probe = path.join(root, "window-probe");
    fs.writeFileSync(swift, [
      'import Foundation', 'import CoreGraphics', 'import AppKit',
      'let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []',
      'let visible = windows.filter { info in',
      '  guard (info[kCGWindowOwnerName as String] as? String)?.hasPrefix("Auris") == true,',
      '        (info[kCGWindowLayer as String] as? Int) == 0,',
      '        let bounds = info[kCGWindowBounds as String] as? [String: Any],',
      '        let width = bounds["Width"] as? NSNumber, let height = bounds["Height"] as? NSNumber else { return false }',
      '  return width.intValue >= 320 && height.intValue >= 200',
      '}.count',
      'let dock = NSWorkspace.shared.runningApplications.filter { ($0.bundleIdentifier == "com.auris.desktop" || ($0.localizedName ?? "").hasPrefix("Auris")) && $0.activationPolicy == .regular }.count',
      'print(visible, dock)'
    ].join("\n"));
    execFileSync("swiftc", [swift, "-o", probe]);
    const counts = () => execFileSync(probe, [], { encoding: "utf8", timeout: 3000 }).trim().split(/\s+/).map(Number);
    const windows = () => counts().reduce((a, b) => a + b, 0);
    assert.equal(windows(), 0, "runner must start with no Auris window");
    const env = { PATH: process.env.PATH, HOME: home, CODEX_HOME: path.join(home, ".codex"), TMPDIR: root };
    desktop = spawn(exe, [], { env, cwd: home, stdio: "ignore" });
    for (let i = 0; i < 100 && counts()[0] === 0 && desktop.exitCode === null; i++) await sleep(200);
    assert.ok(counts()[0] >= 1, "positive control: normal launch must open an Auris window");
    if (desktop.exitCode === null) {
      const exited = new Promise((resolve) => desktop.once("exit", resolve));
      desktop.kill("SIGTERM");
      await Promise.race([exited, sleep(5000)]);
    }
    if (desktop.exitCode === null && desktop.signalCode === null) desktop.kill("SIGKILL");
    for (let i = 0; i < 50 && windows() !== 0; i++) await sleep(100);
    assert.equal(windows(), 0);
    const opts = { home, platform: "darwin", env, execPath: exe, serverScriptPath: script };
    await installMcpClient("codex-cli", opts);
    assert.equal(parse(fs.readFileSync(config, "utf8")).mcp_servers["auris-notes"].command, exe);
    const repaired = await migrateLegacyMacCodexEntry({ ...opts, codexStdioLauncher: command });
    assert.ok(repaired);
    const entry = parse(fs.readFileSync(config, "utf8")).mcp_servers["auris-notes"];
    assert.equal(entry.command, command);
    assert.ok(!entry.args?.length);
    // Reproduce clients dropping all arguments and the inherited Electron flag.
    delete entry.env.ELECTRON_RUN_AS_NODE;
    entry.required = true;
    let requests = 0;
    let advertised = false;
    mock = http.createServer(async (req, res) => {
      if (req.method !== "POST" || !req.url.endsWith("/responses")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end('{"data":[]}');
      }
      let input = "";
      for await (const chunk of req) input += chunk;
      requests++;
      advertised ||= input.includes("auris_session");
      const item = { id: "msg_fixture", type: "message", role: "assistant", status: "completed",
        content: [{ type: "output_text", text: "12", annotations: [] }] };
      const response = { id: "resp_fixture", object: "response", created_at: 1, status: "completed",
        model: "fixture", output: [item], usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } };
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      for (const [type, payload] of [
        ["response.created", { response: { ...response, status: "in_progress", output: [] } }],
        ["response.output_item.done", { item, output_index: 0 }],
        ["response.completed", { response }],
      ]) res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...payload }) + "\n\n");
      await sleep(800);
      res.end();
    });
    await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
    fs.writeFileSync(config, stringify({
      model: "fixture", model_provider: "fixture",
      model_providers: { fixture: { name: "Local verifier", base_url: "http://127.0.0.1:" + mock.address().port + "/v1", wire_api: "responses" } },
      mcp_servers: { "auris-notes": entry },
    }), { mode: 0o600 });
    let peak = 0;
    monitor = setInterval(() => { peak = Math.max(peak, windows()); }, 150);
    let output = "", errors = "";
    runner = spawn("codex", ["exec", "--skip-git-repo-check", "--json", "--sandbox", "read-only", "What is seven plus five?"], { cwd: home, env, stdio: ["ignore", "pipe", "pipe"] });
    runner.stdout.on("data", (d) => { output += d; });
    runner.stderr.on("data", (d) => { errors += d; });
    const result = await Promise.race([
      new Promise((resolve, reject) => { runner.once("error", reject); runner.once("exit", resolve); }),
      sleep(40000, -1, { ref: false }),
    ]);
    await sleep(1000);
    assert.equal(result, 0, (output + "\n" + errors).slice(-3200));
    assert.ok(output.includes("turn.completed") && requests > 0, "the unrelated Codex task must complete");
    assert.ok(advertised, "actual Codex must initialize MCP and expose the Auris tool");
    assert.equal(Math.max(peak, windows()), 0, "Auris window or regular Dock application appeared during Codex task");
    console.log("AURIS_CODEX_NATIVE_ACCEPTANCE", JSON.stringify({ passed: true, codex: execFileSync("codex", ["--version"], { encoding: "utf8" }).trim(), windows: peak, normalDesktopLaunch: true, toolAdvertised: advertised, mockProvider: true }));
  } finally {
    if (monitor) clearInterval(monitor);
    if (runner?.exitCode === null) runner.kill("SIGKILL");
    if (desktop?.exitCode === null) desktop.kill("SIGKILL");
    mock?.closeAllConnections();
    mock?.close();
    if (mounted) execFileSync("hdiutil", ["detach", mount]);
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
