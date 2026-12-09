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
