import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createVaultWatchClassifier } from "../../../electron/vault/vault-watch-event.cjs";

const root = path.resolve("fixture-vault");
const directory = { isDirectory: () => true, isSymbolicLink: () => false };
const file = { isDirectory: () => false, isSymbolicLink: () => false };

describe("Vault watch event classification", () => {
  it("does not promote confirmed Win32 directory attribute notifications into file changes", async () => {
    const lstat = vi.fn(async () => directory);
    const realpath = vi.fn(async (absolute: string) => absolute);
    const classify = createVaultWatchClassifier({ platform: "win32", vaultRoot: root, lstat, realpath });
    await expect(classify("change", "fixtures\\fixture-0")).resolves.toEqual({ kind: "directory-metadata" });
    await expect(classify("change", ".shadowing")).resolves.toEqual({ kind: "directory-metadata" });
    expect(lstat).toHaveBeenCalledWith(path.join(root, "fixtures", "fixture-0"));
    expect(realpath.mock.calls.filter(([path]) => path === root)).toHaveLength(1);
  });

  it("keeps source edits, renames, deletes, named errors, and unknown changes eligible for reconciliation", async () => {
    const lstat = vi.fn(async () => file);
    const classify = createVaultWatchClassifier({ platform: "win32", vaultRoot: root, lstat });
    const changed = { kind: "path", path: "notes/today.md" };
    await expect(classify("change", "notes\\today.md")).resolves.toEqual(changed);
    await expect(classify("rename", "old-folder")).resolves.toEqual({ kind: "path", path: "old-folder" });
    await expect(classify("change", null)).resolves.toEqual({ kind: "full" });
    await expect(classify("rename", "../elsewhere")).resolves.toEqual({ kind: "full" });
    await expect(classify("change", path.join(root, "outside-protocol"))).resolves.toEqual({ kind: "full" });
    expect(lstat).toHaveBeenCalledTimes(1);

    const uncertain = createVaultWatchClassifier({
      platform: "win32", vaultRoot: root, lstat: async () => { throw new Error("not available"); },
    });
    await expect(uncertain("change", "possible-folder")).resolves.toEqual({ kind: "path", path: "possible-folder" });
  });

  it("never treats links, non-Windows directory events or links out of the watched root as metadata-only", async () => {
    const named = { kind: "path", path: "folder" };
    const health = {
      vaultRoot: root,
      lstat: vi.fn(async () => directory),
      realpath: async (p: string) => p === root ? root : path.resolve("outside-vault"),
    };
    await expect(createVaultWatchClassifier({ ...health, platform: "darwin" })("change", "folder")).resolves.toEqual(named);
    expect(health.lstat).not.toHaveBeenCalled();
    await expect(createVaultWatchClassifier({ ...health, platform: "win32" })("change", "folder")).resolves.toEqual(named);
    const link = createVaultWatchClassifier({
      ...health, platform: "win32", lstat: async () => ({ ...directory, isSymbolicLink: () => true }),
    });
    await expect(link("change", "folder")).resolves.toEqual(named);
  });

  it("coalesces in-flight probes without delaying a structural notification", async () => {
    const pending = Promise.withResolvers<typeof directory>();
    const lstat = vi.fn(() => pending.promise);
    const classify = createVaultWatchClassifier({ platform: "win32", vaultRoot: root, lstat, realpath: async p => p });
    const changes = [classify("change", "folder"), classify("change", "folder")];
    await expect(classify("rename", "folder")).resolves.toEqual({ kind: "path", path: "folder" });
    expect(lstat).toHaveBeenCalledTimes(1);
    pending.resolve(directory);
    expect(await Promise.all(changes)).toEqual([{ kind: "directory-metadata" }, { kind: "directory-metadata" }]);
  });

  it("falls back on a slow probe, and ignores only exact owned temporary paths", async () => {
    const classify = createVaultWatchClassifier({
      platform: "win32", vaultRoot: root, lstat: () => new Promise(() => {}),
      probeTimeoutMs: 5, temporaryPaths: new Set([path.join(root, "specific.tmp")]),
    });
    await expect(classify("change", "possible-file")).resolves.toEqual({ kind: "path", path: "possible-file" });
    await expect(classify("rename", "specific.tmp")).resolves.toEqual({ kind: "ignore" });
    await expect(classify("rename", "another.tmp")).resolves.toEqual({ kind: "path", path: "another.tmp" });
  });
});
