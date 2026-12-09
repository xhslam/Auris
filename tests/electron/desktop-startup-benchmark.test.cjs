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
