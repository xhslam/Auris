"use strict";

// Test-only tracing; used ONLY on two separate packaged diagnostic launches,
// not the acceptance timings. Calls retain original sender checks, arguments,
// return values, promises and errors. No file contents, roots, URL strings or
// user-supplied values are exported. Unsupported Electron internals are reported.
function watchNative({ app, ipcMain }, expected) {
  if (!app.isPackaged || process.env.AURIS_PACKAGED_SMOKE !== "1" || typeof expected !== "string" ||
      process.env.AURIS_PACKAGED_SMOKE_USER_DATA !== expected || app.getPath("userData").toLowerCase() !== expected.toLowerCase())
    throw new Error("Refusing instrumentation outside the isolated packaged fixture");
  const prior = globalThis.__aurisNotesDiagnosticNative;
  if (prior) return prior.available;
  const now = () => performance.timeOrigin + performance.now();
  const state = { available:false, requested:now(), installed:null, spans:[], dropped:0 };
  globalThis.__aurisNotesDiagnosticNative = state;
  const map = ipcMain._invokeHandlers; // Non-public API: unsupported/late is reported, not interpreted as zero calls.
  if (!(map instanceof Map)) return false;
  const names = ["get-directory-info","list-files","stat-file","read-file"];
  const wrapped = new Set();
  function attach(name) {
    if (wrapped.has(name)) return;
    const key = "shadowing:vault:" + name, original = map.get(key);
    if (typeof original !== "function") return;
    map.set(key, function(...args) {
      if (state.spans.length>=128) { state.dropped++; return Reflect.apply(original,this,args); }
      const span = { name, start:now(), end:null };
      if (name==="list-files") span.mode = ["names-only","daily-names"].includes(args[2]) ? args[2] : "full";
      state.spans.push(span);
      try {
        const value = Reflect.apply(original,this,args);
        const finish = v => { span.end=now(); if (name==="list-files" && Array.isArray(v)) span.count=v.length; };
        if (value && typeof value.then==="function") value.then(finish,()=>{ span.end=now();span.rejected=true; });
        else finish(value);
        return value; // original promise/return value, including rejection
      } catch (e) { span.end=now();span.rejected=true;throw e; }
    });
    wrapped.add(name);
    if (wrapped.size===names.length) { state.available=true;state.installed=now(); }
  }
  names.forEach(attach);
  if (!state.available && typeof ipcMain.handle==="function") {
    // Early attach can precede synchronous app startup registration. Wrap each real handler
    // immediately AFTER its successful registration; restore the original registration method
    // once all four exist. Never install a handler on behalf of the app.
    const handle=ipcMain.handle, own=Object.getOwnPropertyDescriptor(ipcMain,"handle");
    function intercept(...args) {
      const result=Reflect.apply(handle,this,args);
      const name=names.find(n=>args[0]==="shadowing:vault:"+n);
      if (name) attach(name);
      if (state.available && ipcMain.handle===intercept) {
        if (own) Object.defineProperty(ipcMain,"handle",own); else delete ipcMain.handle;
      }
      return result;
    }
    ipcMain.handle=intercept;
  }
  return state.available;
}

function watchRenderer() {
  if (window !== top || location.protocol !== "http:" || location.hostname !== "127.0.0.1" || window.__aurisNotePhases) return;
  const key = "__aurisNotesDiagnostic_v1", marks = JSON.parse(sessionStorage.getItem(key) || "{}");
  const timestamp = () => performance.timeOrigin + performance.now();
  const mark = k => { if (!Object.hasOwn(marks,k)) { marks[k] = timestamp(); sessionStorage.setItem(key,JSON.stringify(marks)); } };
  const notesLink = el => el?.closest?.('a[href="/notes"]');
  document.addEventListener("pointerover", e => { if (e.isTrusted && notesLink(e.target)) mark("pointer"); }, true);
  document.addEventListener("focusin", e => { if (e.isTrusted && notesLink(e.target)) mark("focus"); }, true);
  document.addEventListener("click", e => { if (e.isTrusted && notesLink(e.target)) { marks.from = performance.timeOrigin; mark("nav"); } }, true);
  window.navigation?.addEventListener("navigate", e => { if (new URL(e.destination.url).pathname === "/notes") mark("navigationEvent"); });
  const longTasks = [];
  let obs;
  if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
    obs = new PerformanceObserver(list => {
      for (const e of list.getEntries()) if (longTasks.length < 256) longTasks.push([performance.timeOrigin+e.startTime, e.duration]);
    });
    obs.observe({ type: "longtask", buffered: true });
  }
  function frame() {
    if (location.pathname === "/notes" && marks.nav) {
      mark("routeFrame");
      if (document.querySelector('[data-testid="notes-workbench"]')) mark("workbench");
      const tree = document.querySelector('[role="tree"]');
      if (tree?.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && tree.getBoundingClientRect().height>0 &&
          document.visibilityState === "visible") mark("tree");
    }
    if (!marks.tree) requestAnimationFrame(frame);
  }
  window.__aurisNotePhases = () => {
    const end = marks.tree || timestamp(), begin = marks.nav || end, base = performance.timeOrigin;
    const resources = [];
    for (const e of performance.getEntriesByType("resource")) {
      let u; try { u=new URL(e.name); } catch { continue; }
      if (u.origin !== location.origin) continue;
      const kind = u.pathname === "/notes" ? "notesRoute" :
        u.pathname.startsWith("/_next/") && u.pathname.endsWith(".js") ? "nextJs" :
        u.pathname.startsWith("/_next/") && u.pathname.endsWith(".css") ? "nextCss" : null;
      if (!kind || base+e.startTime>end || (kind!=="notesRoute" && base+e.responseEnd<begin)) continue;
      resources.push({ kind, start:base+e.startTime, end:base+e.responseEnd, bytes:e.transferSize });
    }
    return { marks, sameDocument:marks.from===base, resources, longTasks: obs ? longTasks : null };
  };
  requestAnimationFrame(frame);
}

function coverage(intervals, lo, hi) {
  const sorted = intervals.map(([a,b])=>[Math.max(lo,a),Math.min(hi,b)]).filter(([a,b])=>b>a).sort((a,b)=>a[0]-b[0]);
  let total=0, prior=lo;
  for (const [a,b] of sorted) { total+=Math.max(0,b-Math.max(a,prior)); prior=Math.max(prior,b); }
  return Math.round(total);
}
function phases(renderer, native) {
  const {marks:m,resources:r,longTasks:l}=renderer;
  if (!Number.isFinite(m.nav) || !Number.isFinite(m.tree) || m.tree<m.nav) return { available:false, reason:"missing trusted click or tree frame" };
  const rel=x=>Number.isFinite(x)?Math.round(x-m.nav):null, end=m.tree;
  const spans=native.spans.filter(s=>s.start<=end && (s.end??Infinity)>=m.nav).map(s=>
    ({ name:s.name, ...(s.mode?{mode:s.mode}:{}), ...(s.count==null?{}:{count:s.count}), startMs:rel(s.start), endMs:rel(s.end), rejected:!!s.rejected }));
  const list=spans.find(s=>s.name==="list-files" && s.mode!=="daily-names" && s.count>=10_000);
  const network={};
  for(const kind of ["notesRoute","nextJs","nextCss"]){
    const rs=r.filter(x=>x.kind===kind);
    network[kind]={ count:rs.length, prefetchedBeforeClick:rs.filter(x=>x.end<=m.nav).length,
      intervalsMs:rs.slice(0,32).map(x=>[rel(x.start),rel(x.end)]),
      transferBytes:rs.reduce((v,x)=>v+x.bytes,0), overlapWallMs:coverage(rs.map(x=>[x.start,x.end]),m.nav,end) };
  }
  return { available:true, singleDocument:renderer.sameDocument, pointerMs:rel(m.pointer), focusMs:rel(m.focus),
    navigationEventMs:rel(m.navigationEvent), notesUrlFrameMs:rel(m.routeFrame), workbenchFrameMs:rel(m.workbench), treeFrameMs:rel(m.tree),
    nativeAvailable:native.available, nativeSpans:spans, listEndToTreeMs:list?.endMs==null?null:rel(m.tree)-list.endMs,
    longTaskOverlapMs:l?coverage(l.map(([s,d])=>[s,s+d]),m.nav,end):null, network };
}
module.exports = { watchNative, watchRenderer, phases, coverage };
