"use strict";

// Real packaged launch, Review → Notes via user navigation, then actual edits.
// No dev server, page.goto, IPC shortcuts, mocks, external Vault, or Obsidian timings.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { setTimeout: sleep } = require("node:timers/promises");
const { seed, parseLog } = require("./desktop-startup-benchmark.cjs");
const { runRestore, restoreSummary } = require("./desktop-startup-notes-restore.cjs");
const { watchNative, watchRenderer, phases } = require("./desktop-startup-notes-phases.cjs");

const NOTES = [
  { which: "first", name: "000-first.md", seed: "Auris synthetic first body", insert: " AURIS_FIRST_EDIT_74c" },
  { which: "second", name: "001-second.md", seed: "Auris synthetic second body", insert: " AURIS_SECOND_EDIT_f18" },
];
const versions = ["v1.0.52", "candidate"];
const plan = (labels = versions) => [1, 2, 3, 4].flatMap(round =>
  (round % 2 ? labels : [...labels].reverse()).map(label => ({ label, round })));
async function fixture(root) {
  const profile = await seed(root, 10_000);
  // Replace, do not add, two files: still 10,000 Markdown files in 200 folders.
  const group = path.join(root, "vault", "group-0");
  for (const [i, n] of NOTES.entries()) {
    await fs.rename(path.join(group, `note-${i * 200}.md`), path.join(group, n.name));
    await fs.writeFile(path.join(group, n.name), `# ${n.name.slice(0, -3)}\n\n${n.seed}\n`);
  }
  return { ...profile, root, group };
}

// Installed only into this test's fresh loopback pages. A private sessionStorage
// key keeps the original trusted click timestamps across SPA or full navigation.
function observe(notes) {
  if (window !== top || location.protocol !== "http:" || location.hostname !== "127.0.0.1" || window.__aurisNotesBench) return;
  const k = "__aurisNotesBenchEpochs_v1", marks = JSON.parse(sessionStorage.getItem(k) || "{}");
  const mark = name => {
    if (!Object.hasOwn(marks, name)) {
      marks[name] = performance.timeOrigin + performance.now();
      sessionStorage.setItem(k, JSON.stringify(marks));
    }
  };
  const visible = el => {
    if (!el || document.visibilityState !== "visible" || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const r = el.getBoundingClientRect(); return r.height > 0 && r.width > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  };
  document.addEventListener("click", e => {
    if (!e.isTrusted) return;
    const a = e.target.closest?.("a[href]");
    if (a && a.origin === location.origin && a.pathname === "/notes") mark("nav");
    const b = e.target.closest?.('[role="tree"] button');
    for (const n of notes) if (b?.getAttribute("aria-label") === n.name) mark(n.which + "Select");
  }, true);
  const typed = e => {
    if (!e.isTrusted || !e.target.closest?.('.ProseMirror[contenteditable="true"]')) return;
    for (const n of notes) if (e.data === n.insert) mark(n.which + "Input");
  };
  document.addEventListener("beforeinput", typed, true);
  document.addEventListener("input", typed, true);
  function frame() {
    if (marks.nav && location.pathname === "/notes") {
      if (!marks.tree && visible(document.querySelector('[role="tree"]'))) mark("tree");
      const ed = document.querySelector('.ProseMirror[contenteditable="true"]');
      if (visible(ed)) for (const n of notes) {
        if (!ed.textContent.includes(n.seed)) continue;
        mark(n.which + "Body");
        if (marks[n.which + "Input"] && ed.textContent.includes(n.insert.trim())) mark(n.which + "Applied");
      }
    }
    if (!marks.secondApplied) requestAnimationFrame(frame);
  }
  Object.defineProperty(window, "__aurisNotesBench", { value: marks });
  requestAnimationFrame(frame);
}

function times(start, marks, saved) {
  for (const name of ["nav","tree","firstSelect","firstBody","firstInput","firstApplied","secondSelect","secondBody","secondInput","secondApplied"]) {
    assert(Number.isFinite(marks[name]) && marks[name] >= start - 2, "Missing renderer evidence: " + name);
  }
  for (const n of NOTES) {
    const w = n.which;
    // The first body can be auto-selected before the explicit first file click.
    assert(marks.nav <= marks[w + "Body"] && marks[w + "Body"] <= marks[w + "Input"]);
    assert(marks[w + "Select"] <= marks[w + "Input"] && marks[w + "Input"] <= marks[w + "Applied"]);
    assert(Number.isFinite(saved[w]) && saved[w] >= marks[w + "Applied"] - 2);
  }
  assert(marks.firstApplied <= marks.secondSelect && marks.nav <= marks.tree);
  const diff = (a, b) => Math.max(0, Math.round(a - b));
  return { processToNavMs: diff(marks.nav, start), navToTreeMs: diff(marks.tree, marks.nav),
    navToFirstBodyMs: diff(marks.firstBody, marks.nav), navToFirstEditMs: diff(marks.firstApplied, marks.nav),
    processToFirstEditMs: diff(marks.firstApplied, start), firstInputToFrameMs: diff(marks.firstApplied, marks.firstInput),
    firstInputToDiskMs: diff(saved.first, marks.firstInput), secondSelectToEditMs: diff(marks.secondApplied, marks.secondSelect),
    secondInputToDiskMs: diff(saved.second, marks.secondInput), firstAutoOpened: marks.firstBody < marks.firstSelect };
}

async function runSample(exe, version, job, f, diagnostic = false) {
  const row = { ...job, passed: false }, start = Date.now(), left = () => Math.max(1, 120_000 - (Date.now() - start));
  let phase = "launch", app;
  const fail = (error) => {
    row.failedAt = phase;
    row.error = String(error.message || error).split(/\r?\n/)[0].replaceAll(f.root, "<fixture>").slice(0, 200);
  };
  try {
    app = await require("playwright")._electron.launch({ executablePath: exe, cwd: f.root, env: f.env,
      args: [`--user-data-dir=${f.userData}`], timeout: left() });
    await app.context().addInitScript(observe, NOTES);
    const page = await app.firstWindow({ timeout: left() });
    await page.waitForURL(u => u.protocol === "http:" && u.hostname === "127.0.0.1" && u.pathname === "/", { waitUntil: "commit", timeout: left() });
    const origin = new URL(page.url()).origin;
    await page.evaluate(observe, NOTES); // idempotent catch-up for an already existing page
    if (diagnostic) {
      await app.context().addInitScript(watchRenderer);
      await page.evaluate(watchRenderer);
      row.nativeProbeAvailable = await app.evaluate(watchNative, f.userData);
    }
    phase = "trusted Notes navigation";
    await page.getByRole("link", { name: "本地笔记", exact: true }).click({ timeout: left() });
    await page.waitForURL(u => u.origin === origin && u.pathname === "/notes", { waitUntil: "commit", timeout: left() });
    await page.evaluate(observe, NOTES);
    const tree = page.getByRole("tree").first();
    const fld = tree.getByRole("button", { name: "group-0", exact: true });
    phase = "open generated Vault folder";
    await fld.waitFor({ state: "visible", timeout: left() });
    if (await fld.getAttribute("aria-expanded") !== "true") await fld.click({ timeout: left() });
    const editor = page.locator('.ProseMirror[contenteditable="true"]').first();
    const saved = {};
    for (const n of NOTES) {
      const w = n.which, button = tree.getByRole("button", { name: n.name, exact: true });
      phase = w + " file selection";
      await button.click({ timeout: left() });
      await page.waitForFunction(key => Number.isFinite(window.__aurisNotesBench?.[key]), w + "Body", { polling: "raf", timeout: left() });
      assert.equal(await button.getAttribute("data-active"), "true");
      phase = w + " trusted edit + painted text";
      await editor.locator("p").filter({ hasText: n.seed }).click({ timeout: left() });
      await editor.press("End", { timeout: left() });
      await page.keyboard.insertText(n.insert);
      await page.waitForFunction(key => Number.isFinite(window.__aurisNotesBench?.[key]), w + "Applied", { polling: "raf", timeout: left() });
      phase = w + " persisted to original file";
      await page.keyboard.press("Control+s");
      const file = path.join(f.group, n.name);
      let text = "";
      while (left() > 1) {
        text = await fs.readFile(file, "utf8").catch(() => "");
        if (text.includes(n.insert.trim())) break;
        await sleep(25);
      }
      assert(text.includes(n.seed) && text.split(n.insert.trim()).length === 2, "Missing or duplicated edit on disk");
      saved[w] = Date.now();
    }
    // Reading only these two generated files proves session ownership across the switch.
    for (const [i, n] of NOTES.entries()) {
      const body = await fs.readFile(path.join(f.group, n.name), "utf8");
      assert(body.includes(n.seed) && body.split(n.insert.trim()).length === 2 && !body.includes(NOTES[1-i].insert.trim()), "Wrong-file edit");
    }
    phase = "validate packaged origin and integrity";
    const native = await app.evaluate(({ app: a }) => [a.isPackaged, a.getVersion(), a.getPath("userData")]);
    assert.equal(native[0], true); assert.equal(native[1], version);
    assert.equal(path.resolve(native[2]).toLowerCase(), path.resolve(f.userData).toLowerCase());
    const log = parseLog(await fs.readFile(path.join(f.userData, "electron-startup.log"), "utf8"), start);
    assert(log.some(m => m.event === "startNextServer:spawned" && m.utility));
    assert(log.some(m => m.event === "startNextServer:ready" && m.origin === origin));
    Object.assign(row, times(start, await page.evaluate(() => window.__aurisNotesBench), saved));
    if (diagnostic) {
      const trace = await page.evaluate(() => window.__aurisNotePhases?.());
      const ipc = await app.evaluate(() => globalThis.__aurisNotesDiagnosticNative);
      row.phases = trace && ipc ? phases(trace, ipc) : { available:false, reason:"probe unavailable" };
    }
    row.appVersion = native[1]; row.passed = true;
  } catch (error) { fail(error); }
  finally {
    if (app) {
      let t; const p = app.process();
      try { await Promise.race([app.close(), new Promise((_, reject) => { t = setTimeout(() => reject(new Error("quit timeout")), 8000); })]); }
      catch { if (p?.pid && p.exitCode === null && p.signalCode === null) {
        try { execFileSync("taskkill.exe", ["/pid", String(p.pid), "/T", "/F"], { timeout: 8000, stdio: "ignore" }); } catch { /* exited */ }
      } } finally { clearTimeout(t); }
    }
  }
  return row;
}

function summarize(rows, labels = versions) {
  const problems = [], summary = {};
  const metrics = ["processToNavMs","navToTreeMs","navToFirstBodyMs","navToFirstEditMs","processToFirstEditMs","firstInputToDiskMs","secondSelectToEditMs","secondInputToDiskMs"];
  for (const label of labels) {
    const group = rows.filter(x => x.label === label && x.passed);
    summary[label] = { passed: group.length };
    if (group.length !== 4) { problems.push(`${label}: ${group.length}/4 passed`); continue; }
    for (const k of metrics) {
      const v = group.map(x => x[k]).sort((a, b) => a - b);
      assert(v.every(x => Number.isFinite(x) && x >= 0)); summary[label][k] = (v[1] + v[2]) / 2;
    }
  }
  if (!problems.length) for (const key of ["processToFirstEditMs","navToFirstEditMs","secondSelectToEditMs"]) {
    const ref = summary["v1.0.52"][key];
    if (summary.candidate[key] > ref + Math.max(1000, ref * 0.25)) problems.push(`${key}: material regression vs v1.0.52`);
  }
  return { summary, problems };
}

async function main() {
  assert.equal(process.platform, "win32"); assert.equal(process.arch, "x64");
  const options = { "v1.0.52": [process.env.AURIS_EXE_52, "1.0.52"],
    candidate: [process.env.AURIS_EXE_CANDIDATE, require("../../package.json").version] };
  const labels = process.env.AURIS_EXE_53 ? ["v1.0.52", "v1.0.53", "candidate"] : versions;
  if (process.env.AURIS_EXE_53) options["v1.0.53"] = [process.env.AURIS_EXE_53, "1.0.53"];
  for (const [exe] of Object.values(options)) {
    assert(exe && path.isAbsolute(exe) && path.basename(exe).toLowerCase() === "auris.exe"); await fs.access(exe);
  }
  const out = path.resolve("startup-verify-evidence"); await fs.mkdir(out, { recursive: true });
  const report = { candidateSha: process.env.GITHUB_SHA || null, files: 10000, dirs: 200, rows: [],
    methodology: "Fresh process/profile/Vault, shared Windows runner and published baseline(s), alternated per round. Actual Notes navigation + file selections + trusted text entry + saved-to-disk proofs; not a machine reboot. No Obsidian timings." };
  const save = () => fs.writeFile(path.join(out, "packaged-notes.json"), JSON.stringify(report, null, 2) + "\n");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "auris-notes-native-"));
  try {
    const work = [];
    for (const [i, job] of plan(labels).entries()) work.push([job, await fixture(path.join(root, String(i)))]);
    await sleep(2000);
    for (const [job, f] of work) {
      const row = await runSample(...options[job.label], job, f);
      report.rows.push(row); await save(); console.log(JSON.stringify(row));
    }
    Object.assign(report, summarize(report.rows, labels)); await save(); console.table(report.summary);
    // Leave the original fresh-profile comparison (and its complete run order) intact. Reuse
    // the exact real profiles it prepared, including the nondefault last-file choice and save.
    report.restoreRows = [];
    for (const [job, f] of work) {
      const prior = report.rows.find(r => r.label === job.label && r.round === job.round);
      const row = prior?.passed ? await runRestore(...options[job.label], job, f) :
        { ...job, passed: false, failedAt: "real nondefault predecessor not verified" };
      report.restoreRows.push(row); await save(); console.log("restored", JSON.stringify(row));
    }
    report.restore = restoreSummary(report.restoreRows, labels); await save(); console.table(report.restore.summary);
    // Separate instrumented launches so the formal fresh-profile and
    // restored-profile tests have no extra IPC wrappers, tracing waits or prefetch time.
    report.routeDiagnostics = []; report.restoreDiagnostics = [];
    for (const label of labels) {
      // Even diagnostic fixture construction happens only AFTER all formal samples.
      const job = {label,round:0}, f = await fixture(path.join(root,"diagnostic-"+label));
      const predecessor = await runSample(...options[label],job,f,true);
      const safeRow = r => ({label, passed:r.passed, ...(r.initialRoute ? {initialRoute:r.initialRoute} : {}),
        ...(r.passed && r.phases ? {phases:r.phases} : {unavailable:r.failedAt || "unavailable"})});
      report.routeDiagnostics.push(safeRow(predecessor)); await save();
      console.log("phases",JSON.stringify(safeRow(predecessor)));
      // Real UI selected and saved the nondefault note above. Launch a separate real process,
      // preserve natural direct versus Home fallback, type/save without selecting a tree row.
      const reopened = predecessor.passed ? await runRestore(...options[label],job,f,true) :
        {passed:false,failedAt:"unverified diagnostic predecessor"};
      report.restoreDiagnostics.push(safeRow(reopened)); await save();
      console.log("restore-phases",JSON.stringify(safeRow(reopened)));
    }
    const allProblems = [...report.problems, ...report.restore.problems];
    if (allProblems.length) throw new Error(allProblems.join("; "));
  } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
module.exports = { plan, times, summarize };
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
