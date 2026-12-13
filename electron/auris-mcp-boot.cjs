"use strict";

const SERVER_SCRIPT_PATH = require("node:path").join(__dirname, "auris-notes-mcp-server.mjs");

// The installed command is Auris itself. A client that drops ELECTRON_RUN_AS_NODE
// must not open (or activate) the desktop, even if the Node fuse is disabled.
function recoverMcpLaunch(runtime = process, spawn = require("node:child_process").spawn) {
  const fail = () => {
    runtime.stderr.write("[Auris MCP] Cannot start the bundled stdio server.\n");
    runtime.exit(1);
  };
  const entry = runtime.argv[1] ?? "";
  if (entry !== SERVER_SCRIPT_PATH) {
    // An older bundle or a symlink alias can survive an update in client
    // settings. Never resolve/execute it or activate the desktop on retry.
    // Only the installer's first positional, absolute ASAR shape is reserved.
    if (!/^(?:\/|[a-z]:[\\/]|\\\\)/i.test(entry) ||
        !/[\\/]resources[\\/]app\.asar[\\/]electron[\\/]auris-notes-mcp-server\.mjs$/i.test(entry)) {
      return false;
    }
    fail();
    return true;
  }

  if (runtime.env.AURIS_MCP_REEXEC === "1" || runtime.env.ELECTRON_RUN_AS_NODE === "1") {
    fail();
    return true;
  }

  // Never run argv as a script or forward preloads to the less restricted Node runtime.
  const args = [SERVER_SCRIPT_PATH];
  if (runtime.argv.includes("--health-check")) args.push("--health-check");
  const env = { ...runtime.env };
  for (const key of Object.keys(env)) {
    if (/^(NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE|AURIS_MCP_REEXEC)$/i.test(key)) delete env[key];
  }
  env.ELECTRON_RUN_AS_NODE = "1";
  env.AURIS_MCP_REEXEC = "1";

  try {
    if (runtime.platform !== "win32" && typeof runtime.execve === "function") {
      // Keep the client's PID, signals and all three stdio descriptors. No child to orphan.
      runtime.execve(runtime.execPath, [runtime.execPath, ...args], env);
    } else {
      // Windows has no execve. Own the input pipe so a killed launcher also sends EOF.
      const child = spawn(runtime.execPath, args, {
        env, stdio: ["pipe", "inherit", "inherit"], windowsHide: true,
      });
      child.once("error", fail);
      child.once("exit", code => runtime.exit(code ?? 1));
      runtime.once("exit", () => {
        if (child.exitCode === null && child.signalCode === null) child.kill();
      });
      child.stdin.on("error", fail);
      runtime.stdin.pipe(child.stdin);
    }
  } catch {
    fail();
  }
  return true;
}

module.exports = { SERVER_SCRIPT_PATH, recoverMcpLaunch };
