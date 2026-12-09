"use strict";

const assert = require("node:assert/strict");

// Serialized by Playwright. Keep dependencies inside this function. Observe the
// actual loopback document, from its first frame, without modifying application
// code, clicking via JavaScript or introducing synthetic hydration markers.
function installFrameObserver(installedBy) {
  if (window.top !== window || location.protocol !== "http:" || location.hostname !== "127.0.0.1" ||
      location.pathname !== "/" || window.__aurisReviewBenchmark) return;
  const goSelector = 'section[aria-label="今日复习"] button';
  const librarySelector = 'section[aria-label="全部知识点"]';
  const now = () => performance.timeOrigin + performance.now();
  function firstGo() {
    return Array.from(document.querySelectorAll(goSelector)).find(el => /^全部条目/.test(el.textContent.trim()));
  }
  function onScreen(el) {
    if (!el || document.visibilityState !== "visible") return false;
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  }
  function hitTarget(el) {
    if (el.matches(":disabled") || el.closest("[inert]")) return false;
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(
      (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2,
      (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2,
    ));
  }
  const marks = { installedBy, installed: now(), alreadyVisible: installedBy !== "document-start" && onScreen(firstGo()),
    visible: null, actionable: null, firstClick: null, lastClick: null, clicks: 0, result: null };
  let resolveAction, resolveResult;
  const actionable = new Promise(r => { resolveAction = r; });
  const result = new Promise(r => { resolveResult = r; });
  const click = event => {
    if (!event.isTrusted || !event.target?.closest?.("button") || event.target.closest("button") !== firstGo()) return;
    marks.firstClick ??= now(); marks.lastClick = now(); marks.clicks++;
  };
  document.addEventListener("click", click, true);
  function frame() {
    if (marks.actionable === null) {
      const go = firstGo();
      if (onScreen(go)) {
        marks.visible ??= now();
        if (hitTarget(go)) { marks.actionable = now(); resolveAction(); }
      }
    }
    if (marks.clicks > 0 && onScreen(document.querySelector(librarySelector))) {
      marks.result = now();
      document.removeEventListener("click", click, true);
      resolveResult(); return;
    }
    requestAnimationFrame(frame);
  }
  Object.defineProperty(window, "__aurisReviewBenchmark", { value: { marks, actionable, result } });
  requestAnimationFrame(frame);
}

async function measureFirstReviewAction(page, { start, elapsed, remaining }) {
  await page.waitForURL(u => u.protocol === "http:" && u.hostname === "127.0.0.1" && u.pathname === "/",
    { waitUntil: "commit", timeout: remaining() });
  // addInitScript handles each new document. This fallback is only for an
  // already existing document; a missed first-visible frame is flagged, not reported as exact.
  await page.evaluate(installFrameObserver, "existing-document");
  await page.evaluate(() => window.__aurisReviewBenchmark.actionable);
  const controllerActionableMs = elapsed();
  const go = page.locator('section[aria-label="今日复习"]').getByRole("button", { name: /^全部条目/ });
  // Send a real trusted input immediately. If the SSR control was too early,
  // retry only while Today still exists. The first visible result resolves a
  // renderer promise immediately; the retry timeout does NOT enter successful timings.
  while (remaining() > 1) {
    if (await go.isVisible()) {
      try { await go.click({ timeout: Math.min(750, remaining()) }); }
      catch (error) { if (error.name !== "TimeoutError") throw error; }
    }
    const done = await page.evaluate(async () => {
      const probe = window.__aurisReviewBenchmark;
      if (probe.marks.result !== null) return true;
      return new Promise(resolve => {
        const timer = setTimeout(() => resolve(false), 100);
        probe.result.then(() => { clearTimeout(timer); resolve(true); });
      });
    });
    if (done) break;
  }
  const controllerInteractiveMs = elapsed();
  const m = await page.evaluate(() => window.__aurisReviewBenchmark.marks);
  assert(m.clicks > 0 && Number.isFinite(m.result), "Review transition did not follow a trusted click");
  for (const [a, b] of [["installed", "visible"], ["visible", "actionable"], ["actionable", "firstClick"], ["firstClick", "lastClick"], ["lastClick", "result"]]) {
    assert(Number.isFinite(m[a]) && m[a] <= m[b], `Invalid renderer ordering: ${a} → ${b}`);
  }
  const fromProcess = value => Math.round(value - start);
  const marks = { observer: m.installedBy, firstFrameMissed: m.alreadyVisible,
    observerAttachedMs: fromProcess(m.installed), reviewPaintedMs: fromProcess(m.visible),
    reviewActionableMs: fromProcess(m.actionable), trustedClickMs: fromProcess(m.firstClick),
    lastTrustedClickMs: fromProcess(m.lastClick), trustedClicks: m.clicks, interactiveMs: fromProcess(m.result),
    controllerActionableMs, controllerInteractiveMs };
  assert(marks.observerAttachedMs >= -2, "Renderer time origin predates the observed process launch");
  return marks;
}

module.exports = { installFrameObserver, measureFirstReviewAction };
