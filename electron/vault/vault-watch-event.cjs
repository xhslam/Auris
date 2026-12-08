"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");

function isStrictlyInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== "" && relative !== ".." &&
    !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

function createVaultWatchClassifier({
  vaultRoot,
  temporaryPaths,
  platform = process.platform,
  lstat = fs.lstat,
  realpath = fs.realpath,
  probeTimeoutMs = 200,
}) {
  // Watchers are replaced on root changes. Cache the target of this watcher
  // only, and never classify through a junction outside its authorized root.
  let realRoot = null;
  const probes = new Map();

  function probeDirectory(absolute) {
    const existing = probes.get(absolute);
    if (existing) return existing;
    let timer;
    const inspect = (async () => {
      try {
        const entry = await lstat(absolute);
        if (!entry?.isDirectory() || entry.isSymbolicLink()) return false;
        const root = realRoot ??= realpath(vaultRoot).catch((error) => {
          realRoot = null;
          throw error;
        });
        const [resolvedRoot, resolvedEntry] = await Promise.all([root, realpath(absolute)]);
        return isStrictlyInside(resolvedRoot, resolvedEntry);
      } catch {
        return false;
      }
    })();
    const verdict = Promise.race([
      inspect,
      new Promise((resolve) => { timer = setTimeout(() => resolve(false), probeTimeoutMs); }),
    ]).finally(() => {
      clearTimeout(timer);
      probes.delete(absolute);
    });
    probes.set(absolute, verdict);
    return verdict;
  }

  return async function classify(eventType, filename) {
    if (typeof filename !== "string" || !filename.trim() || filename.includes("\0")) return { kind: "full" };
    const relativePath = filename.replace(/\\/g, "/");
    if (path.posix.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath)) return { kind: "full" };
    const absolute = path.resolve(vaultRoot, relativePath);
    if (!isStrictlyInside(vaultRoot, absolute)) return { kind: "full" };
    if (temporaryPaths?.has(absolute)) return { kind: "ignore" };
    // On Windows libuv only maps FILE_ACTION_MODIFIED to change; additions,
    // removals and renames use rename. A change naming a verified directory
    // describes its own attributes, not its children's names or file bytes.
    if (platform === "win32" && eventType === "change" && await probeDirectory(absolute)) {
      return { kind: "directory-metadata" };
    }
    return { kind: "path", path: relativePath };
  };
}

module.exports = { createVaultWatchClassifier };
