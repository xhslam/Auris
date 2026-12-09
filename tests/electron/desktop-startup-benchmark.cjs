"use strict";

// Measure a real unpacked Windows *package*, never source Electron + an already running Next.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { performance } = require("node:perf_hooks");
const { setTimeout: sleep } = require("node:timers/promises");
const { installFrameObserver, measureFirstReviewAction } = require("./desktop-startup-observer.cjs");
const previousObserver = require("./desktop-startup-reference.cjs");

const LABELS = ["v1.0.51", "v1.0.52", "candidate"];
const TIMEOUT = 115_000; // Includes the previous release's 90s failure path.
const MILESTONES = new Set(["app:ready", "app:startup-phases", "app:post-window-phases", "app:handlers-registered", "createMainWindow:start",
  "startNextServer:start", "startNextServer:spawned", "startNextServer:ready", "createMainWindow:ready-to-show",
  "createMainWindow:loaded", "startNextServer:renderer-exit", "app:startup-error", "app:second-instance:recovery-failed"]);

function plan() {
  // In each size, each build gets each position exactly once, on the very same runner.
  return [0, 1, 2].flatMap(round => (round % 2 ? [10_000, 10] : [10, 10_000]).flatMap(files =>
    LABELS.map((_, i) => ({ round: round + 1, files, label: LABELS[(i + round) % LABELS.length] }))));
}
function parseLog(log, start) {
  return log.split(/\r?\n/).flatMap(line => {
    const m = line.match(/^\[([^\]]+)\] (\S+)(?:\s+(.*))?$/);
    if (!m || !MILESTONES.has(m[2]) || !Number.isFinite(Date.parse(m[1]))) return [];
    // Never publish raw logs, filesystem paths, credentials, or renderer content.
    const row = { event: m[2], ms: Date.parse(m[1]) - start };
    if (m[2] === "startNextServer:ready" || m[2] === "createMainWindow:loaded") {
      const url = m[3]?.match(/^http:\/\/127\.0\.0\.1:\d+(?=\/|$)/)?.[0];
      if (url) row.origin = url;
    }
    if (m[2] === "app:startup-phases" || m[2] === "app:post-window-phases") {
      try {
        const phases = JSON.parse(m[3] ?? "{}");
        row.phases = Object.fromEntries(["shellPathMs", "configMs", "desktopIslandMs", "repositoriesMs", "vaultWatchMs", "handlersMs", "browserMs", "niaMs", "workflowAndMenuMs"]
          .filter(key => Number.isFinite(phases[key])).map(key => [key, phases[key]]));
      } catch { /* A truncated log line is optional evidence. */ }
    }
    if (m[2] === "startNextServer:spawned") row.utility = /\btype=utility\b/.test(m[3]);
    if (m[2] === "app:startup-error" || m[2] === "app:second-instance:recovery-failed")
      row.timedOut = /timed?\s*out/i.test(m[3] || "");
    return [row];
  });
}
async function seed(root, count) {
  const userData = path.join(root, "profile"), vault = path.join(root, "vault");
  const home = path.join(root, "home"), appData = path.join(home, "Roaming"), local = path.join(home, "Local"), tmp = path.join(root, "tmp");
  await Promise.all([userData, vault, appData, local, tmp].map(p => fs.mkdir(p, { recursive: true })));
  // Spread files across directories to exercise the Windows watcher path too.
  const dirs = Math.min(count, 200);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(dirs, 12) }, async () => {
    while (next < dirs) {
      const folder = next++, dir = path.join(vault, `group-${folder}`);
      await fs.mkdir(dir);
      for (let i = folder; i < count; i += dirs)
        await fs.writeFile(path.join(dir, `note-${i}.md`), `# Synthetic startup note ${i}\n`);
    }
  }));
  await fs.writeFile(path.join(userData, "shadowing-desktop-config.json"), JSON.stringify({
    vaultPath: vault, knownVaultRoots: [vault], pluginsEnabled: {}, mcp: { enabled: false, startOnLaunch: false },
  }));
  // No access tokens, real profiles, dev URL override or inherited NODE_OPTIONS.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|systemroot|windir|comspec|pathext|systemdrive|programfiles(?:\(x86\))?|commonprogramfiles(?:\(x86\))?|processor_architecture|number_of_processors)$/i.test(key)));
  Object.assign(env, { USERPROFILE: home, HOME: home, APPDATA: appData, LOCALAPPDATA: local, TEMP: tmp, TMP: tmp,
    AURIS_PACKAGED_SMOKE: "1", AURIS_PACKAGED_SMOKE_USER_DATA: userData, NEXT_TELEMETRY_DISABLED: "1" });
  return { env, userData };
}
async function bounded(promise, ms, label) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("Timed out: " + label)), ms);
  })]); } finally { clearTimeout(timer); }
}

async function sample(exe, version, job, report, fixture, conflict) {
  const { _electron } = require("playwright");
  const { root } = fixture;
  let app, profile, start, phase = "fixture";
  const row = { ...job, pass: false, conflict: Boolean(conflict) };
  report.rows.push(row);
  try {
    profile = fixture.userData;
    phase = "launch";
    start = Date.now();
    const t0 = performance.now(), ms = () => Math.round(performance.now() - t0);
    const remaining = () => Math.max(1, TIMEOUT - ms());
    // Same Playwright transport flags for every build. The release starts its own service.
    app = await _electron.launch({ executablePath: exe, cwd: root, env: fixture.env,
      args: [`--user-data-dir=${profile}`], timeout: remaining() });
    phase = "window and interactive Review";
    const visible = app.evaluate(({ app: nativeApp, BrowserWindow }) => new Promise(resolve => {
      // Capture real Electron 'show', not merely domcontentloaded or window creation.
      const seen = win => {
        if (win.isVisible()) return resolve({ at: Date.now(), method: "already-visible upper bound" });
        win.once("show", () => resolve({ at: Date.now(), method: "show event" }));
      };
      nativeApp.on("browser-window-created", (_event, win) => seen(win));
      BrowserWindow.getAllWindows().forEach(seen);
    })).then(v => { row.visibleMs = v.at - start; row.visibilityMeasurement = v.method; });
    const reviewer = (async () => {
      await app.context().addInitScript(installFrameObserver, "document-start");
      const page = await app.firstWindow({ timeout: remaining() });
      Object.assign(row, await measureFirstReviewAction(page, { start, elapsed: ms, remaining }));
      assert.equal(row.firstFrameMissed, false, "Review was already visible before the benchmark observer attached");
      const url = new URL(page.url());
      assert.equal(url.protocol, "http:"); assert.equal(url.hostname, "127.0.0.1");
      if (conflict) assert.notEqual(url.port, "3000");
      row.origin = url.origin;
    })();
    await bounded(Promise.all([visible, reviewer]), remaining(), phase);
    phase = "verify packaged app and isolated state";
    const actual = await bounded(app.evaluate(({ app: nativeApp }) => ({
      packaged: nativeApp.isPackaged, version: nativeApp.getVersion(), profile: nativeApp.getPath("userData"),
    })), 10_000, phase);
    assert.equal(actual.packaged, true);
    assert.equal(actual.version, version);
    assert.equal(path.resolve(actual.profile).toLowerCase(), path.resolve(profile).toLowerCase());
    row.appVersion = actual.version;
    phase = "verify independently logged readiness";
    const log = await fs.readFile(path.join(profile, "electron-startup.log"), "utf8");
    row.milestones = parseLog(log, start);
    assert(row.milestones.some(e => e.event === "startNextServer:spawned" && e.utility));
    assert(row.milestones.some(e => e.event === "startNextServer:ready" && e.origin === row.origin));
    if (conflict) assert.equal(conflict.documentRequests, 0, "Foreign server rendered as a document");
    row.pass = true;
  } catch (error) {
    row.failedAt = phase;
    // First line, scrub ephemeral path; retain the assertion/timeout, not environment dumps.
    row.error = String(error.message || error).split(/\r?\n/)[0].replaceAll(root, "<fixture>").slice(0, 240);
    if (start && profile) row.milestones ??= parseLog(await fs.readFile(path.join(profile, "electron-startup.log"), "utf8").catch(() => ""), start);
  } finally {
    if (app) {
      const child = app.process();
      await bounded(app.close(), 8_000, "quit").catch(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try { execFileSync("taskkill.exe", ["/pid", String(child.pid), "/T", "/F"], { timeout: 8_000, stdio: "ignore" }); }
          catch { /* PID may have exited while closing. */ }
        }
      });
    }
  }
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
function summarize(rows) {
  const problems = [], summary = [];
  for (const files of [10, 10_000]) {
    for (const label of LABELS) {
      const cluster = rows.filter(r => !r.conflict && r.files === files && r.label === label && r.pass);
      summary.push({ label, files, passed: cluster.length, trials: 3,
        visibleMs: median(cluster.map(r => r.visibleMs)), interactiveMs: median(cluster.map(r => r.interactiveMs)) });
      if (cluster.length !== 3 && label !== "v1.0.52") problems.push(`${label}/${files}: insufficient successful trials`);
    }
    const baseline = summary.find(r => r.label === "v1.0.51" && r.files === files), candidate = summary.at(-1);
    for (const key of ["visibleMs", "interactiveMs"]) {
      // Block a material regression against the version the user reported faster,
      // rather than treating noise on a hosted Windows VM as an exact SLO.
      if (baseline.passed === 3 && candidate.passed === 3 &&
          candidate[key] > baseline[key] + Math.max(1000, baseline[key] * 0.25))
        problems.push(`candidate/${files}: median ${key} regressed vs v1.0.51`);
    }
  }
  if (!rows.some(r => r.conflict && r.label === "candidate" && r.pass)) problems.push("occupied-port proof did not pass");
  return { summary, problems };
}

async function main() {
  assert.equal(process.platform, "win32", "Use a Windows x64 runner; no source/dev-server fallback.");
  assert.equal(process.arch, "x64");
  const out = path.resolve("startup-verify-evidence");
  await fs.mkdir(out, { recursive: true });
  const options = {
    "v1.0.51": [process.env.AURIS_EXE_51, "1.0.51"], "v1.0.52": [process.env.AURIS_EXE_52, "1.0.52"],
    candidate: [process.env.AURIS_EXE_CANDIDATE, require("../../package.json").version],
  };
  for (const [exe] of Object.values(options)) {
    assert(exe && path.isAbsolute(exe) && path.basename(exe).toLowerCase() === "auris.exe");
    await fs.access(exe);
  }
  const report = { candidateSha: process.env.GITHUB_SHA || null, osRelease: os.release(), cpus: os.cpus().length,
    observerVersion: "renderer-frame/trusted-click-v1", previousObserver,
    methodology: "Fresh process/profile/Vault; all synthetic disk fixtures built before timed launches, then cleaned together, OS disk cache not flushed. Launch through Playwright; smoke isolation bypasses singleton lock, no override/externally started Next. Visible = native show (or marked upper bound); interactive = first renderer frame showing the library after a trusted click. Button appearance, hit-test readiness, trusted input and resulting frame use the renderer clock; controller observation times are separate. Older polling observations are historical, not inputs to this run’s gate.",
    rows: [] };
  const save = () => fs.writeFile(path.join(out, "results.json"), JSON.stringify(report, null, 2) + "\n");
  const fixturePool = await fs.mkdtemp(path.join(os.tmpdir(), "auris-launch-"));
  try {
    const jobs = [...plan(), { label: "candidate", files: 10, round: 0 }];
    const prepared = [];
    for (const [index, job] of jobs.entries()) {
      const root = path.join(fixturePool, String(index));
      prepared.push({ job, fixture: { root, ...await seed(root, job.files) } });
    }
    // Avoid timing Windows background writes/scans immediately after seeding.
    await sleep(2000);
    const portTest = prepared.pop();
    for (const { job, fixture } of prepared) {
      await sample(...options[job.label], job, report, fixture);
      await save();
      const row = report.rows.at(-1);
      console.log(job.label, "round", job.round, job.files, row.pass ? [row.visibleMs, row.interactiveMs] : row.error);
    }
    const conflict = { documentRequests: 0 };
    const server = http.createServer((req, res) => {
      if (req.headers["sec-fetch-dest"] === "document" || req.headers["sec-fetch-mode"] === "navigate") conflict.documentRequests++;
      res.writeHead(200, { "Content-Type": "text/html" }).end("<title>Not Auris</title>");
    });
    try {
      await new Promise((resolve, reject) => server.once("error", reject).listen(3000, "127.0.0.1", resolve));
      await sample(...options.candidate, portTest.job, report, portTest.fixture, conflict);
    } finally {
      server.closeAllConnections();
      if (server.listening) await new Promise(resolve => server.close(resolve));
      Object.assign(report, summarize(report.rows)); await save();
      console.table(report.summary);
      if (process.env.GITHUB_STEP_SUMMARY) {
        const md = ["### Packaged Windows startup", report.methodology, "", "| Vault | Build | Passed | Median visible (ms) | Median interactive (ms) |",
          "|---:|---|---:|---:|---:|", ...report.summary.map(r => `| ${r.files} | ${r.label} | ${r.passed}/3 | ${r.visibleMs ?? "n/a"} | ${r.interactiveMs ?? "n/a"} |`),
          "", `Occupied localhost:3000: ${report.rows.some(r => r.conflict && r.pass) ? "passed" : "failed/incomplete"}.`,
          ...report.problems.map(p => "- " + p)];
        await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, md.join("\n") + "\n");
      }
    }
  } finally {
    // Delete only our own mkdtemp pool, never a supplied profile or Vault.
    await fs.rm(fixturePool, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  if (report.problems.length) throw new Error(report.problems.join("; "));
}
module.exports = { plan, parseLog, seed, summarize };
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
