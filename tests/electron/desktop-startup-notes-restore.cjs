"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { setTimeout: sleep } = require("node:timers/promises");
const { parseLog } = require("./desktop-startup-benchmark.cjs");

function observeRestore({ key, inserted }) {
  if (window !== top || location.protocol !== "http:" || location.hostname !== "127.0.0.1" || window[key]) return;
  const m = JSON.parse(sessionStorage.getItem(key) || "{}");
  const mark = k => { if (!Object.hasOwn(m, k)) {
    m[k] = performance.timeOrigin + performance.now(); sessionStorage.setItem(key, JSON.stringify(m));
  } };
  document.addEventListener("click", e => {
    if (!e.isTrusted) return;
    const a = e.target.closest?.("a[href]");
    if (a?.origin === location.origin && a.pathname === "/notes") mark("nav");
    if (e.target.closest?.('[role="tree"]')) mark("treeClick");
  }, true);
  const typed = e => {
    if (e.isTrusted && e.data === inserted && e.target.closest?.('.ProseMirror[contenteditable="true"]')) mark("input");
  };
  document.addEventListener("beforeinput", typed, true); document.addEventListener("input", typed, true);
  const visible = el => el?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    el.getBoundingClientRect().height > 0 && document.visibilityState === "visible";
  function frame() {
    if (location.pathname === "/notes") {
      mark("routeFrame");
      // Tree is passively timestamped if present, NEVER awaited or used to select a note.
      if (!m.tree && visible(document.querySelector('[role="tree"]'))) mark("tree");
      const ed = document.querySelector('.ProseMirror[contenteditable="true"]');
      if (visible(ed)) {
        if (ed.textContent.includes("Auris synthetic first body") && !m.body) mark("flashedDefault");
        if (ed.textContent.includes("Auris synthetic second body") && ed.textContent.includes("AURIS_SECOND_EDIT_f18")) {
          mark("body");
          if (m.input && ed.textContent.includes(inserted.trim())) mark("applied");
        }
      }
    }
    if (!m.applied) requestAnimationFrame(frame);
  }
  Object.defineProperty(window, key, { value: m }); requestAnimationFrame(frame);
}

function restoreTiming(start, initial, m, saved) {
  assert(initial === "/" || initial === "/notes");
  assert(!m.treeClick, "Restore must not click the tree");
  assert([m.routeFrame, m.body, m.input, m.applied, saved].every(Number.isFinite), "Restore lacks real nondefault body, trusted input, frame or disk proof");
  assert(m.routeFrame >= start - 2 && m.body >= m.routeFrame && m.input >= m.body && m.applied >= m.input && saved >= m.applied - 2);
  if (initial === "/") assert(Number.isFinite(m.nav) && m.nav <= m.input, "Home fallback lacks trusted Notes click");
  else assert(!m.nav, "Direct restore should not need a navigation click");
  const d = (x, y) => Math.max(0, Math.round(x-y));
  return { initialRoute: initial, method: initial === "/" ? "home-link-then-auto-restore" : "direct-auto-restore",
    processToRestoredEditMs: d(m.applied, start), processToRestoredBodyMs: d(m.body, start),
    linkToRestoredEditMs: initial === "/" ? d(m.applied, m.nav) : null,
    routeFrameToBodyMs: d(m.body, m.routeFrame), typedToFrameMs: d(m.applied, m.input), typedToDiskMs: d(saved, m.input),
    treeSeenBeforeBody: Number.isFinite(m.tree) && m.tree <= m.body, defaultFlashed: Boolean(m.flashedDefault) };
}

async function runRestore(exe, version, job, f, diagnostic = false) {
  const row = { ...job, passed: false }, first = path.join(f.group, "000-first.md"), target = path.join(f.group, "001-second.md");
  const key = "__aurisRestoreBench_" + randomUUID(), inserted = " AURIS_RESUME_" + randomUUID();
  const traceKey = key + "_phases";
  let app, phase = "verify prior UI save", page, tracing, nativeProbe;
  try {
    // The predecessor selected, edited, and saved the second (nondefault) file using the real app.
    // No storage or preferences are injected to manufacture a successful restore.
    const prev = await fs.readFile(target, "utf8"), firstBefore = await fs.readFile(first, "utf8");
    assert(prev.includes("AURIS_SECOND_EDIT_f18") && !prev.includes(inserted));
    assert(firstBefore.includes("AURIS_FIRST_EDIT_74c") && !firstBefore.includes("AURIS_SECOND_EDIT_f18"));
    phase = "launch";
    const start = Date.now(), left = () => Math.max(1, 60_000 - (Date.now()-start));
    app = await require("playwright")._electron.launch({ executablePath: exe, cwd: f.root, env: f.env, args: [`--user-data-dir=${f.userData}`], timeout: left() });
    if (diagnostic) {
      tracing = require("./desktop-startup-notes-restore-phases.cjs");
      nativeProbe = require("./desktop-startup-notes-phases.cjs").watchNative;
      await Promise.all([
        app.context().addInitScript(observeRestore, { key, inserted }),
        app.context().addInitScript(tracing.watchRestoreRenderer, { key:traceKey, source:"document-start" }),
        app.evaluate(nativeProbe, f.userData).catch(() => false),
      ]);
    } else {
      await app.context().addInitScript(observeRestore, { key, inserted });
    }
    page = await app.firstWindow({ timeout: left() });
    await page.waitForURL(u => u.protocol === "http:" && u.hostname === "127.0.0.1" && (u.pathname === "/" || u.pathname === "/notes"),
      { waitUntil: "commit", timeout: left() });
    const u = new URL(page.url()); row.initialRoute = u.pathname;
    await page.evaluate(observeRestore, { key, inserted });
    if (diagnostic) await Promise.all([
      page.evaluate(tracing.watchRestoreRenderer, { key:traceKey, source:"late-attach" }),
      app.evaluate(nativeProbe, f.userData).catch(() => false),
    ]);
    if (u.pathname === "/") {
      phase = "Home to Notes real navigation";
      await page.getByRole("link", { name: "本地笔记", exact: true }).click({ timeout: left() });
      await page.waitForURL(v => v.origin === u.origin && v.pathname === "/notes", { waitUntil: "commit", timeout: left() });
      await page.evaluate(observeRestore, { key, inserted });
      if (diagnostic) await page.evaluate(tracing.watchRestoreRenderer, { key:traceKey, source:"late-attach" });
    }
    phase = "restored nondefault saved body without tree interaction";
    await page.waitForFunction(k => Boolean(window[k]?.body), key, { polling: "raf", timeout: left() });
    const editor = page.locator('.ProseMirror[contenteditable="true"]').first();
    await editor.locator("p").filter({ hasText: "Auris synthetic second body" }).click({ timeout: left() });
    await editor.press("End", { timeout: left() }); await page.keyboard.insertText(inserted);
    phase = "trusted restored-note edit";
    await page.waitForFunction(k => Boolean(window[k]?.applied), key, { polling: "raf", timeout: left() });
    const m = await page.evaluate(k => window[k], key);
    phase = "persisted to nondefault path only";
    await page.keyboard.press("Control+s");
    let after = "";
    while (left() > 1) {
      after = await fs.readFile(target, "utf8").catch(() => ""); if (after.includes(inserted.trim())) break;
      await sleep(25);
    }
    assert(after.includes("AURIS_SECOND_EDIT_f18") && after.split(inserted.trim()).length === 2);
    const saved = Date.now(); assert.equal(await fs.readFile(first, "utf8"), firstBefore);
    const pkg = await app.evaluate(({ app: a }) => [a.isPackaged, a.getVersion(), a.getPath("userData")]);
    assert(pkg[0] && pkg[1] === version && path.resolve(pkg[2]).toLowerCase() === path.resolve(f.userData).toLowerCase(), "Not the expected isolated package");
    const recent = parseLog(await fs.readFile(path.join(f.userData, "electron-startup.log"), "utf8"), start).filter(e => e.ms >= 0);
    assert(recent.some(e => e.event === "startNextServer:spawned" && e.utility) && recent.some(e => e.event === "startNextServer:ready" && e.origin === u.origin));
    Object.assign(row, restoreTiming(start, u.pathname, m, saved));
    row.restoredBodyToTrustedInputMs = Math.round(m.input - m.body);
    row.passed = true;
    if (diagnostic) {
      const [r, n] = await Promise.all([
        page.evaluate(k => window[k]?.(),traceKey),
        app.evaluate(() => globalThis.__aurisNotesDiagnosticNative),
      ]);
      row.phases = tracing.restorePhases(start,m,r,n,recent);
    }
  } catch (e) {
    row.failedAt = phase; row.error = String(e.message || e).split(/\r?\n/)[0].replaceAll(f.root, "<fixture>").slice(0, 180);
  } finally {
    if (app) {
      const child = app.process(); let timer;
      try { await Promise.race([app.close(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("quit timed out")), 8000); })]); }
      catch { if (child?.pid && child.exitCode === null && child.signalCode === null) {
        try { execFileSync("taskkill.exe", ["/pid", String(child.pid), "/T", "/F"], { timeout: 8000, stdio: "ignore" }); } catch { /* exited */ }
      } } finally { clearTimeout(timer); }
    }
  }
  return row;
}
function restoreSummary(rows, labels = ["v1.0.52", "candidate"]) {
  const problems = [], summary = {}, targetMs = 3000;
  const median = xs => { const x = [...xs].sort((a,b) => a-b); return x.length ? (x[(x.length-1)>>1] + x[x.length>>1]) / 2 : null; };
  for (const label of labels) {
    const group = rows.filter(r => r.label === label && r.passed), home = group.filter(r => r.initialRoute === "/");
    if (group.length !== 4) problems.push(`${label}: ${group.length}/4 real restores verified`);
    const count = group.filter(r => r.processToRestoredEditMs <= targetMs).length;
    summary[label] = { passed: group.length, direct: group.length-home.length, home: home.length,
      processMedianMs: median(group.map(r => r.processToRestoredEditMs)), processAtOrUnder3s: count,
      homeLinkMedianMs: median(home.map(r => r.linkToRestoredEditMs)), homeLinkAtOrUnder3s: home.filter(r => r.linkToRestoredEditMs <= targetMs).length };
    if (label === "candidate" && count !== 4) problems.push(`performance result not met: candidate process→restored trusted edit ≤3000ms in ${count}/4 trials`);
  }
  return { targetMs, summary, problems };
}
module.exports = { runRestore, restoreTiming, restoreSummary };
