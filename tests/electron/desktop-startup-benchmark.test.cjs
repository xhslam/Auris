"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { plan, parseLog, seed, summarize } = require("./desktop-startup-benchmark.cjs");

test("each build gets each position once for both Vault sizes", () => {
  const jobs = plan();
  assert.equal(jobs.length, 18);
  for (const files of [10, 10_000]) for (let index = 0; index < 3; index++) {
    assert.equal(new Set([1, 2, 3].map(round =>
      jobs.filter(j => j.round === round && j.files === files)[index].label)).size, 3);
  }
});

test("readiness parsing requires utility spawn and a trusted loopback origin; logs are not copied", () => {
  const t = "2026-01-01T00:00:01.100Z";
  const rows = parseLog([`[${t}] startNextServer:spawned type=utility pid=123 port=3001`,
    `[${t}] startNextServer:ready http://127.0.0.1:3001`,
    `[${t}] createMainWindow:loaded http://127.0.0.1:3001/private?q=example`,
    `[${t}] startNextServer:ready http://127.0.0.1:3001.example.com`,
    `[${t}] app:startup-error Error: Timed out waiting for localhost:3000. C:/test-private`,
    `[${t}] unrelated:secret`].join("\n"), Date.parse(t) - 100);
  assert.equal(rows.length, 5); assert(rows[0].utility); assert.equal(rows[1].ms, 100);
  assert.equal(rows[1].origin, rows[2].origin); assert.equal(rows[3].origin, undefined);
  assert(rows[4].timedOut); assert.doesNotMatch(JSON.stringify(rows), /example|private|secret/);
});

test("median gate reports missing evidence, material regression and conflict failures", () => {
  const rows = plan().map(r => ({ ...r, pass: true, visibleMs: 1200, interactiveMs: 3000 }));
  const conflict = { ...rows[2], conflict: true };
  assert.deepEqual(summarize([...rows, conflict]).problems, []);
  rows.filter(r => r.label === "candidate" && r.files === 10).forEach(r => r.interactiveMs = 8000);
  rows[0].pass = false;
  const errors = summarize(rows).problems;
  assert(errors.some(e => e.includes("insufficient")));
  assert(errors.some(e => e.includes("occupied-port")));
  rows[0].pass = true;
  assert(summarize(rows).problems.some(e => e.includes("interactiveMs regressed")));
});

test("fixtures use a fresh Vault with exactly the requested number of synthetic notes", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "auris-harness-test-"));
  try {
    const { env, userData } = await seed(root, 27);
    const config = JSON.parse(await fs.readFile(path.join(userData, "shadowing-desktop-config.json"), "utf8"));
    const paths = await fs.readdir(config.vaultPath, { recursive: true });
    assert.equal(paths.filter(p => p.endsWith(".md")).length, 27);
    assert.equal(config.vaultPath, path.join(root, "vault")); assert.equal(env.AURIS_PACKAGED_SMOKE_USER_DATA, userData);
    assert.equal(env.SHADOWING_DESKTOP_URL, undefined); assert.equal(env.GH_TOKEN, undefined);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("real double-launch evidence distinguishes early delivery from focus after load", () => {
  const { eventsFrom } = require("./desktop-startup-relaunch.cjs");
  const log = names => names.map(s => "[2026-01-01T00:00:00.000Z] " + s).join("\n");
  const bg = ["app:ready", "app:single-instance-lock-denied", "startNextServer:ready http://127.0.0.1:3101"];
  const early = eventsFrom(log([...bg, "app:second-instance", "createMainWindow:loaded http://127.0.0.1:3101/"]));
  assert.deepEqual(early, { received: true, overlapping: true, denied: true, loaded: 1, fault: false, origin: "http://127.0.0.1:3101" });
  const late = eventsFrom(log([...bg, "createMainWindow:loaded http://127.0.0.1:3101/", "app:second-instance"]));
  assert.equal(late.overlapping, false); assert.equal(late.fault, false);
  const failed = eventsFrom(log(["app:second-instance:recovery-failed Error: Timed out ..."]));
  assert.equal(failed.fault, true); assert.equal(failed.received, false);
});

test("packaged Notes A/B balances launch position and rejects missing/false evidence", () => {
  const notes = require("./desktop-startup-notes.cjs");
  const jobs = notes.plan();
  assert.deepEqual(jobs.map(x => x.label), ["v1.0.52","candidate","candidate","v1.0.52","v1.0.52","candidate","candidate","v1.0.52"]);
  const m = { nav: 1020, tree: 1030, firstBody: 1040, firstSelect: 1045, firstInput: 1050, firstApplied: 1060,
    secondSelect: 1080, secondBody: 1090, secondInput: 1100, secondApplied: 1110 };
  const disk = { first: 1070, second: 1120 };
  const metric = notes.times(1000, m, disk);
  assert.equal(metric.navToFirstEditMs, 40); assert.equal(metric.processToFirstEditMs, 60); assert.equal(metric.firstAutoOpened, true);
  assert.throws(() => notes.times(1000, { ...m, firstInput: undefined }, disk));
  assert.throws(() => notes.times(1000, { ...m, firstApplied: 1030 }, disk));
  assert.throws(() => notes.times(1000, m, { ...disk, second: 1040 }));
  const rows = jobs.map(j => ({ ...j, passed: true, ...metric }));
  assert.deepEqual(notes.summarize(rows).problems, []);
  assert(notes.summarize(rows.slice(1)).problems.length > 0);
  for (const r of rows.filter(x => x.label === "candidate")) r.navToFirstEditMs += 1001;
  assert(notes.summarize(rows).problems.some(x => x.includes("navToFirstEditMs")));
});

test("restore measures true last-file edit and never merges Home-link and direct metrics", () => {
  const { restoreTiming, restoreSummary } = require("./desktop-startup-notes-restore.cjs");
  const m = { routeFrame: 2130, body: 2320, input: 2410, applied: 2420, tree: 2500 };
  const direct = restoreTiming(1000, "/notes", m, 2515), home = restoreTiming(1000, "/", { ...m, nav: 1850 }, 2515);
  assert.equal(direct.linkToRestoredEditMs, null); assert.equal(home.linkToRestoredEditMs, 570);
  assert.equal(direct.processToRestoredEditMs, 1420); assert.equal(direct.treeSeenBeforeBody, false);
  assert.throws(() => restoreTiming(1000, "/", m, 2515));
  assert.throws(() => restoreTiming(1000, "/notes", { ...m, treeClick: 2270 }, 2515));
  assert.throws(() => restoreTiming(1000, "/notes", { ...m, input: undefined }, 2515));
  const rows = Array.from({ length: 4 }, (_, round) => [{ ...direct, passed: true, label: "candidate", round }, { ...home, passed: true, label: "v1.0.52", round }]).flat();
  const s = restoreSummary(rows); assert.deepEqual(s.problems, []); assert.equal(s.summary.candidate.homeLinkMedianMs, null);
  rows[0].processToRestoredEditMs = 3001; assert(restoreSummary(rows).problems.some(p => p.includes("3/4")));
});

test("diagnostics clip overlapping network and native work; never silently assign missing wall time to JS", () => {
  const { phases, coverage } = require("./desktop-startup-notes-phases.cjs");
  assert.equal(coverage([[0,200],[150,250],[280,600],[400,420]],100,500),370);
  const r={marks:{nav:1000,routeFrame:1200,tree:1600},sameDocument:true,longTasks:null,resources:[
    {kind:"notesRoute",start:800,end:900,bytes:100}, {kind:"nextJs",start:1210,end:1300,bytes:200}]};
  const p=phases(r,{available:true,spans:[{name:"list-files",mode:"names-only",count:10200,start:1250,end:1440}]});
  assert.equal(p.network.notesRoute.prefetchedBeforeClick,1); assert.equal(p.network.notesRoute.overlapWallMs,0);
  assert.equal(p.listEndToTreeMs,160); assert.equal(p.longTaskOverlapMs,null); assert.equal(p.workbenchFrameMs,null);
  assert.equal(phases({...r,marks:{}},{available:false,spans:[]}).available,false);
});

test("reopen phases anchor anonymous timings to process launch and distinguish download, load, and long tasks", () => {
  const { restorePhases } = require("./desktop-startup-notes-restore-phases.cjs");
  const m={routeFrame:2800,body:4000,applied:4120}, r={base:2500,marks:{source:"document-start",installed:2510,
    documentFrame:2790,workbench:3100,scriptLoad:2700},scripts:[[2510,2600],[2600,2990],[4110,4200]],
    tasks:[[2600,100],[2750,110],[2830,150],[4010,55]],dropped:0};
  const native={available:true,requested:1100,installed:1500,dropped:0,spans:[
    {name:"list-files",mode:"names-only",start:3000,end:3540,count:10200,secret:"PRIVATE_PATH"},
    {name:"stat-file",start:3020,end:3030},{name:"read-file",start:3050,end:3070},{name:"get-directory-info",start:2900,end:2910},
    {name:"read-file",start:4190,end:4290}]};
  const x=restorePhases(1000,m,r,native,[{event:"startNextServer:ready",ms:1550,origin:"PRIVATE_ORIGIN"}]);
  assert.equal(x.notesRouteFrameMs,1800);assert.equal(x.restoredBodyFrameMs,3000);assert.equal(x.trustedEditFrameMs,3120);
  assert.equal(x.firstJsTransferEndMs,1600);assert.equal(x.firstObservedScriptLoadMs,1700);
  assert.equal(x.jsTransfersBeforeEdit,2);assert.equal(x.longTaskRouteToBodyMs,180);
  assert.deepEqual(x.firstLongTask,{startMs:1600,durationMs:100});assert.equal(x.nativeReadyBeforeRouteFrame,true);
  assert.equal(x.native["list-files"].spans[0].entries,10200);assert.equal(x.native["read-file"].observed,1);
  assert.equal(x.nativeLifecycle["startNextServer:ready"],1550);assert.doesNotMatch(JSON.stringify(x),/PRIVATE/);
  const missing=restorePhases(1000,m,{...r,marks:{source:"late-attach"},tasks:null,scripts:[]},null,[]);
  assert.equal(missing.firstJsTransferEndMs,null);assert.equal(missing.longTasksObserved,null);assert.equal(missing.nativeReadyBeforeRouteFrame,null);
});

test("early native diagnostic wraps future registrations without changing handler identity, authorization or data", async () => {
  const {watchNative}=require("./desktop-startup-notes-phases.cjs");
  const restoreEnv={smoke:process.env.AURIS_PACKAGED_SMOKE,data:process.env.AURIS_PACKAGED_SMOKE_USER_DATA};
  const profile="/isolated-synthetic-only";
  class Ipc { constructor(){this._invokeHandlers=new Map();} handle(key,cb){this._invokeHandlers.set(key,cb);} }
  const ipcMain=new Ipc(), app={isPackaged:true,getPath:()=>profile}, ns="shadowing:vault:";
  process.env.AURIS_PACKAGED_SMOKE="1";process.env.AURIS_PACKAGED_SMOKE_USER_DATA=profile;
  try {
    assert.throws(()=>watchNative({app,ipcMain},profile+"-wrong"));
    const sentinel=new Error("PRIVATE_ERROR"), reject=Promise.reject(sentinel);reject.catch(()=>{});
    function authentic(sender,...args){assert.equal(this,ipcMain);assert.equal(sender.trusted,true);assert(args.length);return reject;}
    ipcMain.handle(ns+"get-directory-info",()=>1);
    assert.equal(watchNative({app,ipcMain},profile),false);
    ipcMain.handle(ns+"read-file",authentic);
    ipcMain.handle(ns+"stat-file",()=>{throw sentinel;});
    const successful=Promise.resolve([{},{}]);ipcMain.handle(ns+"list-files",()=>successful);
    assert.equal(Object.hasOwn(ipcMain,"handle"),false);
    const {spans}=globalThis.__aurisNotesDiagnosticNative;assert.equal(globalThis.__aurisNotesDiagnosticNative.available,true);
    assert.equal(ipcMain._invokeHandlers.get(ns+"read-file").call(ipcMain,{trusted:true},"PRIVATE_PATH"),reject);
    assert.throws(()=>ipcMain._invokeHandlers.get(ns+"stat-file")(),e=>e===sentinel);
    assert.equal(ipcMain._invokeHandlers.get(ns+"list-files")({},"PRIVATE_PATH","names-only"),successful);
    await Promise.allSettled([reject,successful]);assert.equal(spans[0].rejected,true);assert.equal(spans[1].rejected,true);
    assert.equal(spans[2].count,2);assert.equal(spans[2].mode,"names-only");assert.doesNotMatch(JSON.stringify(spans),/PRIVATE|trusted/);
  } finally {
    delete globalThis.__aurisNotesDiagnosticNative;
    if (restoreEnv.smoke==null) delete process.env.AURIS_PACKAGED_SMOKE;else process.env.AURIS_PACKAGED_SMOKE=restoreEnv.smoke;
    if (restoreEnv.data==null) delete process.env.AURIS_PACKAGED_SMOKE_USER_DATA;else process.env.AURIS_PACKAGED_SMOKE_USER_DATA=restoreEnv.data;
  }
});

test("direct renderer without a navigation click records a real workbench/restored body frame without leaking resource names", () => {
  const vm=require("node:vm"),{watchRestoreRenderer}=require("./desktop-startup-notes-restore-phases.cjs");
  const listeners={},pages=[],w={},head="http://127.0.0.1:3000", js=head+"/_next/static/PRIVATE_CHUNK.js?q=PRIVATE";
  const e={checkVisibility:()=>true,getBoundingClientRect:()=>({height:20}),textContent:"Auris synthetic second body AURIS_SECOND_EDIT_f18"};
  const doc={visibilityState:"visible",addEventListener:(k,cb)=>{listeners[k]=cb;},querySelector:()=>e};
  const now={value:12},p={timeOrigin:1000,now:()=>now.value,getEntriesByType:k=>k==="resource"?
    [{name:js,startTime:2,responseEnd:4},{name:"https://example.invalid/private.js",startTime:1,responseEnd:2}]:[{responseStart:3,domInteractive:9}]};
  const ctx={URL,window:w,top:w,document:doc,location:new URL(head+"/notes"),performance:p,
    PerformanceObserver:{supportedEntryTypes:[]},requestAnimationFrame:cb=>pages.push(cb)};
  vm.runInNewContext("("+watchRestoreRenderer.toString()+")({key:'probe',source:'document-start'})",ctx);
  now.value=18;listeners.load({target:{tagName:"SCRIPT",src:js}});now.value=22;pages.shift()();
  const data=w.probe();
  assert.equal(data.marks.routeFrame,1022);assert.equal(data.marks.workbench,1022);assert.equal(data.marks.body,1022);
  assert.equal(data.marks.scriptLoad,1018);assert.equal(data.scripts.length,1);assert.equal(data.tasks,null);
  assert.doesNotMatch(JSON.stringify(data),/PRIVATE|synthetic|127\.0\.0\.1/);
});
