"use strict";

// Only the extra synthetic diagnostic restarts use this observer. Capture times and counts,
// never script URLs, file names/paths, request arguments, note text, or raw startup logs.
function watchRestoreRenderer({ key, source }) {
  if (window !== top || location.protocol !== "http:" || location.hostname !== "127.0.0.1" || window[key]) return;
  const base = performance.timeOrigin, now = () => base + performance.now();
  const marks = { installed: now(), source };
  const note = (k, at = now()) => { if (!Object.hasOwn(marks,k)) marks[k] = at; };
  const js = raw => { try { const u = new URL(raw, location.href);
    return u.origin === location.origin && u.pathname.startsWith("/_next/") && u.pathname.endsWith(".js");
  } catch { return false; } };
  // A downloaded resource is not executed JS. A script's load event is observed separately.
  // The latter is only a first *observed* load; never infer zero evaluation/hydration cost.
  document.addEventListener("load", e => {
    if (e.target?.tagName === "SCRIPT" && js(e.target.src)) note("scriptLoad");
  }, true);
  const tasks = []; let dropped = 0, observer = null;
  const take = rows => { for (const e of rows) {
    if (tasks.length < 512) tasks.push([base + e.startTime, e.duration]); else dropped++;
  } };
  if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
    observer = new PerformanceObserver(list => take(list.getEntries()));
    observer.observe({ type:"longtask", buffered:true });
  }
  const visible = e => document.visibilityState === "visible" && e?.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})
    && e.getBoundingClientRect().height > 0;
  function frame() {
    note("documentFrame");
    if (location.pathname === "/notes") {
      note("routeFrame");
      if (visible(document.querySelector('[data-testid="notes-workbench"]'))) note("workbench");
      if (visible(document.querySelector('[role="tree"]'))) note("tree");
      const ed = document.querySelector('.ProseMirror[contenteditable="true"]');
      if (visible(ed) && ed.textContent.includes("Auris synthetic second body") && ed.textContent.includes("AURIS_SECOND_EDIT_f18")) note("body");
    }
    if (!marks.body || !marks.workbench) requestAnimationFrame(frame);
  }
  Object.defineProperty(window, key, {value: () => {
    if (observer) take(observer.takeRecords());
    const scripts = performance.getEntriesByType("resource").filter(e => js(e.name) && e.responseEnd > 0)
      .map(e => [base + e.startTime, base + e.responseEnd]);
    const nav = performance.getEntriesByType("navigation")[0];
    return { base, marks, scripts, tasks:observer ? tasks : null, dropped,
      responseStart:nav?.responseStart > 0 ? base + nav.responseStart : null,
      domInteractive:nav?.domInteractive > 0 ? base + nav.domInteractive : null };
  }});
  requestAnimationFrame(frame);
}

function restorePhases(start, m, renderer, ipc, log) {
  if (!renderer || !Number.isFinite(m?.body) || !Number.isFinite(m?.applied))
    return { available:false, reason:"no restored body or renderer trace" };
  const { coverage } = require("./desktop-startup-notes-phases.cjs");
  const t = x => Number.isFinite(x) ? Math.round(x-start) : null;
  const end = m.applied, mark = renderer.marks, byEnd = xs => xs.filter(([,b]) => Number.isFinite(b) && b>=start && b<=end);
  const tasks = renderer.tasks?.filter(([s,d])=>s<=end && s+d>=start).sort((a,b)=>a[0]-b[0]) ?? null;
  const js = byEnd(renderer.scripts), firstTransfer = js.length ? Math.min(...js.map(x=>x[1])) : null;
  const ipcRows = (ipc?.spans || []).filter(s=>s.start<=end && (s.end ?? Infinity)>=start);
  const native = {};
  for (const name of ["get-directory-info","list-files","stat-file","read-file"]) {
    const rows = ipcRows.filter(s=>s.name===name);
    native[name] = { observed:rows.length, spans:rows.slice(0,16).map(s=>({ startMs:t(s.start), endMs:t(s.end),
      ...(Number.isInteger(s.count) ? {entries:s.count} : {}), ...(s.mode?{mode:s.mode}:{}), rejected:!!s.rejected })) };
  }
  const nativeLifecycle={};
  for (const name of ["app:ready","app:handlers-registered","createMainWindow:start","startNextServer:start","startNextServer:spawned",
                      "startNextServer:ready","createMainWindow:ready-to-show","createMainWindow:loaded"]) {
    nativeLifecycle[name]=log.find(v=>v.event===name && Number.isFinite(v.ms) && v.ms>=0)?.ms ?? null;
  }
  return { available:true, timesRelativeTo:"processLaunch", rendererScope:"current main document (buffered resources/long tasks)",
    rendererProbe:mark.source, rendererProbeMs:t(mark.installed), documentOriginMs:t(renderer.base), responseStartMs:t(renderer.responseStart),
    domInteractiveMs:t(renderer.domInteractive), documentFirstFrameMs:t(mark.documentFrame), notesRouteFrameMs:t(m.routeFrame),
    workbenchFrameMs:t(mark.workbench), treeFrameMs:t(mark.tree ?? m.tree), restoredBodyFrameMs:t(m.body), trustedEditFrameMs:t(end),
    jsTransfersBeforeEdit:js.length, firstJsTransferEndMs:t(firstTransfer),
    firstObservedScriptLoadMs:Number.isFinite(mark.scriptLoad)&&mark.scriptLoad<=end ? t(mark.scriptLoad) : null,
    longTasksObserved:tasks?.length ?? null, longTaskEventsDropped:renderer.dropped,
    firstLongTask:tasks?.length ? {startMs:t(tasks[0][0]), durationMs:Math.round(tasks[0][1])}:null,
    longTaskWallToBodyMs:tasks?coverage(tasks.map(([s,d])=>[s,s+d]),start,m.body):null,
    longTaskRouteToBodyMs:tasks?coverage(tasks.map(([s,d])=>[s,s+d]),m.routeFrame,m.body):null,
    nativeProbeAvailable:!!ipc?.available, nativeProbeRequestedMs:t(ipc?.requested), nativeAllHandlersWrappedMs:t(ipc?.installed),
    nativeReadyBeforeRouteFrame:Number.isFinite(ipc?.installed) ? ipc.installed<=m.routeFrame : null,
    nativeSpansDropped:ipc?.dropped ?? null, native, nativeLifecycle };
}

module.exports = { watchRestoreRenderer, restorePhases };
