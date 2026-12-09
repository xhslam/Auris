"use strict";
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { setImmediate } = require("node:timers/promises");
const test = require("node:test");
const vm = require("node:vm");

const root = process.env.AURIS_STARTUP_TEST_ROOT || path.resolve(__dirname, "../..");
const main = fs.readFileSync(path.join(root, "electron/main.cjs"), "utf8");
function production(name, required = true) {
  const block = main.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^}`, "m"))?.[0];
  if (required) assert.ok(block, `Cannot find the main-process ${name} function`);
  return block || "";
}

test("shutdown cancels a held startup probe before waiting, never retries, and retires its child once", async () => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const calls = { fork: 0, kill: 0, probe: 0 };
  const child = new EventEmitter();
  child.kill = () => {
    calls.kill++;
    queueMicrotask(() => child.emit("exit", 0));
    return true;
  };
  const { startNextServer, stopNextServer } = vm.runInNewContext(`
    let nextProcess = null, nextProcessReady = false, nextServerUrl = null;
    let nextServerStartPromise = null, nextServerStartController = null, nextServerStopPromise = null;
    const rendererStartupStopped = new Error("Renderer startup stopped.");
    const app = { isPackaged: true }, isDevMode = false, PACKAGED_SERVER_ATTEMPT_MS = [15000, 30000];
    const writeStartupLog = () => {};
    ${production("startNextServerInternal")}
    ${production("launchOwnedRenderer")}
    ${production("startNextServer")}
    ${production("stopNextServer")}
    ${production("finishStoppingNextServer", false)}
    ({ startNextServer, stopNextServer })
  `, {
    process: { env: {}, platform: "linux" }, AbortController, AbortSignal, setTimeout, clearTimeout,
    crypto: require("node:crypto"),
    launchRendererWithRetry: require(path.join(root, "electron/next-server-launch.cjs")).launchRendererWithRetry,
    findOpenPort: async () => 3000,
    PROJECT_ROOT: "/fixture", getNodeCommand: () => "node",
    createNextServerLaunchPlan: () => ({ type: "utility", env: {} }),
    utilityProcess: { fork() { calls.fork++; return child; } },
    waitForPort: (_port, _period, { signal }) => {
      calls.probe++;
      entered.resolve(signal);
      return Promise.race([release.promise, new Promise((_, reject) => {
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      })]);
    },
  });

  const starting = Promise.allSettled([startNextServer()]);
  const signal = await Promise.race([entered.promise, starting.then(([result]) => {
    throw new Error("Startup ended before starting its probe", { cause: result.reason });
  })]);
  const stopping = Promise.all([stopNextServer(), stopNextServer()]);
  const cancelledBeforeProbeReleased = signal.aborted;
  try {
    assert.equal(cancelledBeforeProbeReleased, true);
  } finally {
    release.resolve();
    await stopping;
  }
  assert.equal((await starting)[0].status, "rejected");
  assert.deepEqual(calls, { fork: 1, kill: 1, probe: 1 });
});

test("a reentrant window-open joins the initial load without showing the hidden window", async () => {
  const release = Promise.withResolvers();
  const calls = { create: 0, show: 0, focus: 0 };
  const hidden = {
    isDestroyed: () => false, isMinimized: () => false,
    show: () => calls.show++, focus: () => calls.focus++,
  };
  const { ensureMainWindow } = vm.runInNewContext(`
    let mainWindow = null, mainWindowCreationPromise = null;
    function createMainWindow() {
      calls.create++;
      mainWindow = hidden;
      return release.promise;
    }
    ${production("focusExistingWindow")}
    ${production("ensureMainWindow")}
    ({ ensureMainWindow })
  `, { calls, hidden, release });

  const first = ensureMainWindow();
  let secondSettled = false;
  const second = ensureMainWindow().then(() => { secondSettled = true; });
  try {
    await setImmediate();
    assert.equal(secondSettled, false);
    assert.deepEqual(calls, { create: 1, show: 0, focus: 0 });
  } finally {
    release.resolve();
    await Promise.all([first, second]);
  }
  assert.equal(secondSettled, true);
});


test("only an exact saved Notes route with a configured Vault resumes on launch", () => {
  const choose = vm.runInNewContext(production("getMainWindowStartupRoute") + "\ngetMainWindowStartupRoute");
  assert.equal(choose("/notes", true), "/notes");
  for (const route of [null, "/", "/videos", "/notes?resumeNoteId=x", "//notes", "https://example.invalid/notes"]) {
    assert.equal(choose(route, true), "/");
  }
  assert.equal(choose("/notes", false), "/");
});

test("booting the real main entry and building live AI scripts never load the offline HTML parser", () => {
  // Run outside Vitest's jsdom environment in a fresh module cache. Stub only the
  // Electron host and stop before native app readiness; nothing opens or touches a user's Vault.
  const script = `
    const assert = require("node:assert/strict"), path = require("node:path"), Module = require("node:module");
    const vm = require("node:vm"), root = process.argv[1], profile = process.argv[2];
    process.argv.length = 1;
    const host = {
      app: { isPackaged:true, getVersion:()=>"0.0.0-test", getPath:()=>profile, requestSingleInstanceLock:()=>true,
        on(){}, whenReady(){hooked=true;return new Promise(()=>{});} },
      protocol: {registerSchemesAsPrivileged(){}},
    };
    let offline = false, hooked = false, requests = 0;
    const load = Module._load;
    Module._load = function(id, ...args) {
      if (id === "electron") return host;
      if (id === "jsdom") { requests++; assert(offline, "offline jsdom imported on the desktop/AI live-script startup path"); }
      return Reflect.apply(load,this,[id,...args]);
    };
    require(path.join(root,"electron/main.cjs"));
    assert(hooked,"real desktop entry must register app readiness");
    const api = require(path.join(root,"electron/ai-extractors/index.cjs"));
    const url = "https://example.invalid/chat/fixture-123";
    const expected = id => ({provider:id,title:"Study plan",content:"Some actual text",conversationId:"fixture-123",url});
    for (const id of api.AI_EXTRACTOR_PROVIDER_IDS) {
      const doc = {title:"unused",querySelector:s=>s.includes("h1")?{textContent:"Study plan"}:{textContent:"Some actual text"}};
      const live = vm.runInNewContext(api.getExtractorScriptForProvider(id),{URL,window:{location:{href:url}},document:doc});
      for (const [k,v] of Object.entries(expected(id))) assert.equal(live[k],v);
    }
    assert.equal(requests,0);
    offline = true;
    for (const id of api.AI_EXTRACTOR_PROVIDER_IDS) {
      const data = api.extractConversationFromHtmlForProvider(id,"<title>Study plan</title><main><h1>Study plan</h1> Some actual text</main>",url);
      assert.equal(data.provider,id); assert.equal(data.title,"Study plan"); assert.match(data.content,/Some actual text/);
      assert.equal(data.conversationId,"fixture-123");
    }
    assert(requests>0,"the offline API must still use the genuine supported parser");
  `;
  const { spawnSync } = require("node:child_process");
  const profile = fs.mkdtempSync(path.join(require("node:os").tmpdir(),"auris-isolated-main-entry-"));
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(?:path|systemroot|windir)$/i.test(k)));
    Object.assign(env,{HOME:profile,USERPROFILE:profile,TMPDIR:profile,TEMP:profile,TMP:profile});
    const child = spawnSync(process.execPath,["-e",script,root,profile],{encoding:"utf8",cwd:root,env,timeout:30_000});
    assert.equal(child.status,0,child.stderr||child.error?.message);
  } finally { fs.rmSync(profile,{recursive:true,force:true}); }
});

test("each actual renderer preload installs the same narrow bridge without importing the main-process parsers", () => {
  const {spawnSync}=require("node:child_process");
  for (const entry of ["electron/preload.cjs","electron/browser/browser-preload.cjs"]) {
    const script=`
      const assert=require("node:assert/strict"), path=require("node:path"), Module=require("node:module");
      const [root,entry]=process.argv.slice(1), exposed={}, sent=[];
      const host={contextBridge:{exposeInMainWorld:(k,v)=>{exposed[k]=v;}},ipcRenderer:{
        on(){},send(){},invoke:(channel,request)=>{sent.push([channel,request.command]);return Promise.resolve(true);}
      }};
      let inPreload=true;
      const original=Module._load; Module._load=function(id,...args){
        if(id==="electron")return host;
        if(inPreload && (id==="zod"||id==="yaml"))throw new Error("main-only parser required by "+entry+": "+id);
        return Reflect.apply(original,this,[id,...args]);
      };
      require(path.join(root,entry)); inPreload=false;
      const browser=require(path.join(root,"electron/browser/browser-ipc.cjs"));
      const workflow=require(path.join(root,"electron/workflows/workflow-ipc.cjs"));
      const browserNames=require(path.join(root,"electron/shared/browser-ipc-channels.cjs"));
      const workflowNames=require(path.join(root,"electron/shared/workflow-ipc-channels.cjs"));
      assert.equal(browser.BROWSER_CHROME_COMMANDS,browserNames.BROWSER_CHROME_COMMANDS);
      assert.equal(workflow.WORKFLOW_COMMANDS,workflowNames.WORKFLOW_COMMANDS);
      assert(Object.isFrozen(browserNames) && Object.isFrozen(browserNames.BROWSER_CHROME_COMMANDS));
      assert(Object.isFrozen(workflowNames) && Object.isFrozen(workflowNames.WORKFLOW_COMMANDS));
      (async()=>{
        for(const c of workflow.WORKFLOW_COMMANDS)await exposed.aurisWorkflows.invoke(c,{});
        for(const c of browser.BROWSER_CHROME_COMMANDS.filter(c=>c!=="subscribe"&&c!=="unsubscribe"))await exposed.aurisBrowser.invoke(c,{});
        const expected=[...workflow.WORKFLOW_COMMANDS.map(c=>[workflow.WORKFLOW_COMMAND_CHANNEL,c]),
          ...browser.BROWSER_CHROME_COMMANDS.filter(c=>c!=="subscribe"&&c!=="unsubscribe").map(c=>[browser.BROWSER_COMMAND_CHANNEL,c])];
        for(const c of ["subscribe","unsubscribe","invalid-command"]){
          await assert.rejects(exposed.aurisBrowser.invoke(c,{}),TypeError);
          await assert.rejects(exposed.aurisWorkflows.invoke(c,{}),TypeError);
        }
        assert.deepEqual(sent,expected);
      })().catch(e=>{console.error(e);process.exitCode=1;});
    `;
    const child=spawnSync(process.execPath,["-e",script,root,entry],{encoding:"utf8",cwd:root,timeout:30_000});
    assert.equal(child.status,0,child.stderr||child.error?.message);
  }
});
