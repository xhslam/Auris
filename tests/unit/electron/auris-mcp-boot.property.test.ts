import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { basename, resolve } from "node:path";
import { PassThrough } from "node:stream";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

const entry = resolve("electron/auris-notes-mcp-server.mjs");
const executable = "/Applications/Auris for Mac.app/Contents/MacOS/Auris";

function fixture(args: string[], env: Record<string, string> = {}) {
  return Object.assign(new EventEmitter(), {
    argv: [executable, ...args], env, execPath: executable, platform: "darwin",
    stdin: new PassThrough(), stderr: { write: vi.fn() }, exit: vi.fn(), execve: vi.fn(),
  });
}

const { recoverMcpLaunch } = createRequire(import.meta.url)("../../../electron/auris-mcp-boot.cjs") as {
  recoverMcpLaunch: (runtime: ReturnType<typeof fixture>, spawn: ReturnType<typeof vi.fn>) => boolean;
};

describe("Auris MCP desktop diversion", () => {
  it("leaves Finder, Dock, Markdown, flags and lookalike script paths untouched", () => {
    fc.assert(fc.property(fc.string(), fc.array(fc.string()), (name, suffix) => {
      for (const args of [
        [], ["--dev"], [name + ".md"], [name + ".markdown", entry],
        [resolve("untrusted", name.replaceAll("/", "_"), basename(entry))],
        [basename(entry)], [entry + ".bak"], ["--server=" + entry], ["", ...suffix],
      ]) {
        if (args[0] === entry) continue;
        const runtime = fixture(args, { AURIS_MCP_CLIENT_ID: "codex", AURIS_MCP_REEXEC: "1" });
        const spawn = vi.fn();
        expect(recoverMcpLaunch(runtime, spawn)).toBe(false);
        expect(runtime.execve).not.toHaveBeenCalled();
        expect(spawn).not.toHaveBeenCalled();
        expect(runtime.exit).not.toHaveBeenCalled();
      }
    }));
  });

  it("fails closed only for a stale absolute first-position packaged entry", () => {
    fc.assert(fc.property(fc.stringMatching(/^[a-zA-Z0-9 _-]{1,18}$/), fc.array(fc.string()), (name, extra) => {
      for (const stale of [
        "/Volumes/" + name + "/Auris.app/Contents/Resources/app.asar/electron/" + basename(entry),
        "C:\\" + name + "\\resources\\app.asar\\electron\\" + basename(entry),
      ]) {
        const spawn = vi.fn();
        const runtime = fixture([stale, ...extra]);
        expect(recoverMcpLaunch(runtime, spawn)).toBe(true);
        expect(runtime.exit).toHaveBeenCalledExactlyOnceWith(1);
        expect(runtime.execve).not.toHaveBeenCalled();
        expect(spawn).not.toHaveBeenCalled();
        for (const args of [
          ["--server=" + stale], [name + ".md", stale], [stale + ".md"],
          [stale.replace("app.asar", "docs")], [stale.replace("electron", "other")],
        ]) {
          const ordinary = fixture(args);
          expect(recoverMcpLaunch(ordinary, spawn)).toBe(false);
          expect(ordinary.exit).not.toHaveBeenCalled();
          expect(ordinary.execve).not.toHaveBeenCalled();
        }
      }
    }), { seed: 675159, numRuns: 100 });
  });

  it("always execs the installed file in-place, never argv, and preserves credentials and discovery", () => {
    fc.assert(fc.property(fc.array(fc.string()), fc.string(), fc.boolean(), (args, token, health) => {
      const env = {
        AURIS_MCP_CLIENT_ID: "codex", AURIS_MCP_CLIENT_TOKEN: token,
        AURIS_NOTES_MCP_PORT_FILE: "/tmp/mock discovery.json",
      };
      const runtime = fixture([entry, "--require", "other.cjs", ...args, ...(health ? ["--health-check"] : [])],
        { ...env, NODE_OPTIONS: "--require other.cjs", Node_Path: "/tmp/test" });
      const spawn = vi.fn();
      expect(recoverMcpLaunch(runtime, spawn)).toBe(true);
      expect(runtime.execve.mock.calls).toEqual([[
        executable, [executable, entry, ...(health || args.includes("--health-check") ? ["--health-check"] : [])],
        { ...env, ELECTRON_RUN_AS_NODE: "1", AURIS_MCP_REEXEC: "1" },
      ]]);
      expect(spawn).not.toHaveBeenCalled();
      expect(runtime.stderr.write).not.toHaveBeenCalled();
    }));
  });

  it("fails closed if the Node fuse is unavailable or exec fails, without leaking arguments", () => {
    fc.assert(fc.property(fc.string(), fc.constantFrom("AURIS_MCP_REEXEC", "ELECTRON_RUN_AS_NODE", ""),
      (token, guard) => {
        const runtime = fixture([entry, token], { [guard]: "1", AURIS_MCP_CLIENT_TOKEN: token });
        runtime.execve.mockImplementation(() => { throw Error(token); });
        const spawn = vi.fn();
        expect(recoverMcpLaunch(runtime, spawn)).toBe(true);
        expect(runtime.execve).toHaveBeenCalledTimes(guard ? 0 : 1);
        expect(spawn).not.toHaveBeenCalled();
        expect(runtime.stderr.write.mock.calls).toEqual([["[Auris MCP] Cannot start the bundled stdio server.\n"]]);
        expect(runtime.exit.mock.calls).toEqual([[1]]);
      }));
  });

  it("owns the Windows child's input and propagates exit, cancellation and startup failures", () => {
    fc.assert(fc.property(fc.uint8Array(), fc.integer({ min: 0, max: 255 }),
      fc.constantFrom("done", "signal", "cancel", "error"), (bytes, code, state) => {
        const runtime = fixture([entry]);
        runtime.platform = "win32";
        const child = Object.assign(new EventEmitter(), {
          stdin: new PassThrough(), kill: vi.fn(), exitCode: null as number | null, signalCode: null,
        });
        const spawn = vi.fn(() => child);
        expect(recoverMcpLaunch(runtime, spawn)).toBe(true);
        expect(runtime.execve).not.toHaveBeenCalled();
        expect(spawn).toHaveBeenCalledWith(executable, [entry], {
          env: { ELECTRON_RUN_AS_NODE: "1", AURIS_MCP_REEXEC: "1" },
          stdio: ["pipe", "inherit", "inherit"], windowsHide: true,
        });
        runtime.stdin.end(Buffer.from(bytes));
        expect(child.stdin.read() ?? Buffer.alloc(0)).toEqual(Buffer.from(bytes));
        if (state === "cancel") {
          runtime.emit("exit");
          expect(child.kill).toHaveBeenCalledOnce();
        } else if (state === "error") {
          child.emit("error", Error("failed to spawn"));
          expect(runtime.exit).toHaveBeenCalledWith(1);
        } else {
          child.exitCode = state === "done" ? code : null;
          child.emit("exit", child.exitCode);
          expect(runtime.exit).toHaveBeenCalledWith(child.exitCode ?? 1);
        }
      }));
  });

  it("dispatches through production main before any Electron desktop dependency or lock", () => {
    const child = spawnSync(process.execPath, ["-e", 'require("./electron/main.cjs")', entry, "--health-check"], {
      encoding: "utf8", env: { ...process.env, AURIS_MCP_REEXEC: undefined, ELECTRON_RUN_AS_NODE: undefined },
      timeout: 10_000,
    });
    expect(child.status, child.stderr).toBe(0);
    const health = JSON.parse(child.stdout);
    expect(health.status).toBe("ok");
    expect(health.tools).toHaveLength(9);
    expect(health.tools).toContain("auris_session");
  }, 12_000);
});
