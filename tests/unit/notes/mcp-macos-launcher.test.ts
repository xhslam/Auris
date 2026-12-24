import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, copyFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { it, expect } from "vitest";

it.skipIf(process.platform === "win32")("launches only the helper and fails closed if the helper is missing", () => {
  const root = mkdtempSync(join(tmpdir(), "Auris with spaces "));
  try {
    const contents = join(root, "Auris.app", "Contents");
    const res = join(contents, "Resources");
    const helper = join(contents, "Frameworks", "Auris Helper.app", "Contents", "MacOS");
    mkdirSync(res, {recursive:true});
    mkdirSync(helper, {recursive:true});
    mkdirSync(join(contents,"MacOS"),{recursive:true});
    const launcher = join(res, "auris-notes-mcp");
    const marker = join(root,"main-launched");
    copyFileSync(resolve("build/auris-notes-mcp"), launcher);
    chmodSync(launcher, 0o755);
    writeFileSync(join(res,"app.asar"),"");
    writeFileSync(join(contents,"MacOS","Auris"), '#!/bin/sh\ntouch "$MARKER"\nexit 87\n', {mode:0o755});
    const exe = join(helper,"Auris Helper");
    writeFileSync(exe, '#!/bin/sh\nprintf "%s|%s|%s|%s\\n" "$ELECTRON_RUN_AS_NODE" "$AURIS_MCP_REEXEC" "$1" "${2-}"\n', {mode:0o755});
    const env = {...process.env, MARKER:marker, NODE_OPTIONS:"--bad", NODE_PATH:"bad", ELECTRON_RUN_AS_NODE:"0"};
    const result = spawnSync(launcher,["--health-check"],{env,encoding:"utf8"});
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe("1|1|" + join(realpathSync(res),"app.asar","electron","auris-notes-mcp-server.mjs") + "|--health-check");
    // Extra user arguments never execute a script.
    expect(spawnSync(launcher,["--random","evil"],{env,encoding:"utf8"}).stdout.trim().endsWith("|")).toBe(true);
    rmSync(exe);
    expect(spawnSync(launcher,[],{env,encoding:"utf8"}).status).not.toBe(0);
    expect(() => readFileSync(marker)).toThrow();
  } finally {rmSync(root,{recursive:true,force:true});}
});
