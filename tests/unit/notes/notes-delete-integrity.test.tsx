import { act, renderHook } from "@testing-library/react";
import { startTransition, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoteDocument } from "@/features/notes/documents/document-repository";
import { listNotesRecoveryDrafts, resetNotesRecoveryMigrationForTests } from "@/features/notes/persistence/notes-recovery-store";
import { clearAllPendingNoteSaves } from "@/features/notes/workbench/notes-pending-saves";
import { useNotesActions } from "@/features/notes/workbench/use-notes-actions";
import { useNotesDocuments } from "@/features/notes/workbench/use-notes-documents";
import type { NotesRuntimeClient } from "@/features/notes/workbench/use-notes-runtime";
import { createWorkspaceState } from "@/features/notes/workspace/workspace-store";
import type { VaultSnapshot } from "@/features/notes/vault/vault-types";

const ROOT = "C:/vault";
const NOTE = "课本/第一篇.md";
const BODY = "# 第一篇\n\n最后一行";
const LATE = BODY + "\n\n删除期间的输入";

function fixture(extra: string[] = []) {
  const files = new Map([NOTE, ...extra].map((path) => [path, "# 原文"]));
  const trash = new Map<string, string>();
  const snapshot = (): VaultSnapshot => ({
    backlinks: {}, generatedAt: new Date().toISOString(), rootPath: ROOT,
    documents: [...files].map(([path, rawSource]) => createNoteDocument({ path, rawSource, mtime: null })),
    entries: [...files.keys()].map((path) => ({ kind: "file", mtime: null, name: path, path, size: null })),
  });
  const client: NotesRuntimeClient = {
    rootPath: ROOT, rootScopedIo: true, createDirectory: vi.fn(), moveEntry: vi.fn(), renameEntry: vi.fn(),
    listEntries: vi.fn(async () => snapshot().entries), subscribeToChanges: vi.fn(() => () => {}),
    readFile: vi.fn(async (path) => files.get(path) ?? null),
    writeFile: vi.fn(async (path, source) => { files.set(path, source); }),
    deleteEntry: vi.fn(async (target) => {
      for (const [path, source] of files) {
        if (path === target || path.startsWith(target + "/")) { trash.set(path, source); files.delete(path); }
      }
    }),
  };
  const setErrorMessage = vi.fn();
  const confirmFn = vi.fn(async () => true);
  const refresh = vi.fn();
  const hook = renderHook(() => {
    const [currentSnapshot, setSnapshot] = useState(snapshot);
    const [workspace, setWorkspace] = useState(() => ({
      ...createWorkspaceState(), activePath: NOTE as string | null,
      openTabs: [NOTE, ...extra], pinnedTabs: [NOTE], recentFiles: [NOTE, ...extra],
    }));
    const refreshSnapshot = async (options?: object) => {
      refresh(options);
      const next = snapshot();
      startTransition(() => setSnapshot(next));
      return next;
    };
    const docs = useNotesDocuments({ client, snapshot: currentSnapshot, workspace, refreshSnapshot,
      searchQuery: "", setErrorMessage, setWorkspace });
    const actions = useNotesActions({ ...docs, client, desktopBridge: null, desktopCommands: [],
      promptFn: vi.fn(), confirmFn, refreshSnapshot, setDirectoryInfo: vi.fn(), setErrorMessage, setWorkspace,
      vaultStore: { getSnapshot: snapshot, rebuildIndex: vi.fn(async () => snapshot()) },
    });
    return { ...docs, ...actions, workspace };
  });
  return { ...hook, client, files, trash, setErrorMessage, confirmFn, refresh };
}

describe("deleting notes safely", () => {
  beforeEach(() => { window.localStorage.clear(); window.shadowingDesktop = undefined; resetNotesRecoveryMigrationForTests(); });
  afterEach(() => { vi.useRealTimers(); clearAllPendingNoteSaves(); });

  it("refreshes only the committed copy/restore path and scopes both actions to the rendered Vault", async () => {
    const { result, client, refresh, files } = fixture();
    let copied = "";
    client.copyEntry = vi.fn(async (from, to) => { files.set(to, files.get(from)!); copied = to; });
    client.restoreLastDeletedEntry = vi.fn(async () => { files.set("恢复.md", BODY); return "恢复.md"; });
    await act(async () => result.current.handleCopyPath(NOTE));
    expect(client.copyEntry).toHaveBeenCalledWith(NOTE, copied, ROOT);
    expect(refresh).toHaveBeenLastCalledWith({
      changedPaths: [copied], structuralPaths: [copied], eagerPaths: [copied], expectedRoot: ROOT, showLoading: false,
    });
    await act(async () => result.current.handleRestoreLastDeleted());
    expect(client.restoreLastDeletedEntry).toHaveBeenCalledWith(ROOT);
    expect(refresh).toHaveBeenLastCalledWith({
      changedPaths: ["恢复.md"], structuralPaths: ["恢复.md"], eagerPaths: ["恢复.md"], expectedRoot: ROOT, showLoading: false,
    });
    expect(result.current.workspace.activePath).toBe("恢复.md");
  });

  it.each(["copy", "restore"])("does not reopen another root after a slow %s", async (action) => {
    const { result, client, refresh } = fixture();
    client.copyEntry = vi.fn(async () => { client.rootPath = "D:/another"; });
    client.restoreLastDeletedEntry = vi.fn(async () => { client.rootPath = "D:/another"; return "恢复.md"; });
    await act(async () => action === "copy" ? result.current.handleCopyPath(NOTE) : result.current.handleRestoreLastDeleted());
    expect(refresh).not.toHaveBeenCalled();
    expect(result.current.workspace.activePath).toBe(NOTE);
  });

  it("flushes dirty descendants into trash, removes all of their tabs, and leaves a sibling prefix alone", async () => {
    const child = "课本/下册/第二篇.md";
    const sibling = "课本外/第三篇.md";
    const { result, client, files, trash, refresh } = fixture([child, sibling]);
    act(() => {
      result.current.handleDocumentChange(NOTE, BODY);
      result.current.handleDocumentChange(child, LATE);
      result.current.handleDocumentChange(sibling, "保留的草稿");
    });
    await act(async () => result.current.handleDeletePath("课本", "directory"));
    expect(trash.get(NOTE)).toBe(BODY);
    expect(trash.get(child)).toBe(LATE);
    expect([...files.keys()]).toEqual([sibling]);
    expect(result.current.dirtyPaths).toEqual({ [sibling]: true });
    expect(result.current.documents.map((d) => d.path)).toEqual([sibling]);
    expect(result.current.workspace).toMatchObject({
      activePath: sibling, openTabs: [sibling], pinnedTabs: [], recentFiles: [sibling],
    });
    expect(client.deleteEntry).toHaveBeenCalledWith("课本", ROOT);
    expect(refresh).toHaveBeenLastCalledWith(expect.objectContaining({
      changedPaths: ["课本"], structuralPaths: ["课本"], expectedRoot: ROOT, showLoading: false,
    }));
    expect((await listNotesRecoveryDrafts(ROOT)).map((d) => d.path)).toEqual([sibling]);
  });

  it("will not trash a note if the pending save fails", async () => {
    const { result, client, files } = fixture();
    vi.mocked(client.writeFile).mockRejectedValueOnce(new Error("disk full"));
    act(() => result.current.handleDocumentChange(NOTE, BODY));
    await act(async () => result.current.handleDeleteActiveNote());
    expect(client.deleteEntry).not.toHaveBeenCalled();
    expect(files.has(NOTE)).toBe(true);
    expect(result.current.dirtyPaths[NOTE]).toBe(true);
    expect(result.current.activeDocument?.rawSource).toBe(BODY);
    expect((await listNotesRecoveryDrafts(ROOT))[0]?.rawSource).toBe(BODY);
  });

  it("waits for a write already on its way to disk, then closes the last tab without resurrecting it", async () => {
    const { result, files, client, trash } = fixture();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    vi.mocked(client.writeFile).mockImplementationOnce(async (path, source) => {
      started.resolve(); await release.promise; files.set(path, source);
    });
    act(() => result.current.handleDocumentChange(NOTE, BODY));
    let saving!: ReturnType<typeof result.current.handleSaveDocument>;
    let deleting!: Promise<void>;
    await act(async () => { saving = result.current.handleSaveDocument(NOTE); await started.promise; });
    await act(async () => { deleting = result.current.handleDeleteActiveNote(); await Promise.resolve(); });
    const early = vi.mocked(client.deleteEntry).mock.calls.length;
    await act(async () => { release.resolve(); await saving; await deleting; });
    expect(early).toBe(0);
    expect(trash.get(NOTE)).toBe(BODY);
    expect(files.size).toBe(0);
    expect(result.current.workspace).toMatchObject({ activePath: null, openTabs: [], recentFiles: [] });
    expect(result.current.documents).toHaveLength(0);
  });

  it("keeps the edit available even if the trash operation itself fails", async () => {
    const { result, client, files, setErrorMessage } = fixture();
    vi.mocked(client.deleteEntry).mockRejectedValueOnce(new Error("trash unavailable"));
    act(() => result.current.handleDocumentChange(NOTE, BODY));
    await act(async () => result.current.handleDeleteActiveNote());
    expect(setErrorMessage).toHaveBeenCalledWith("trash unavailable");
    expect(result.current.workspace.openTabs).toEqual([NOTE]);
    expect(result.current.activeDocument?.rawSource).toBe(BODY);
    expect(files.get(NOTE)).toBe(BODY);
  });

  it("retains typing during delayed trash as a recovery draft without auto-recreating the file", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { result, client, files } = fixture();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    vi.mocked(client.deleteEntry).mockImplementationOnce(async (path) => {
      entered.resolve(); await release.promise; files.delete(path);
    });
    let deleting!: Promise<void>;
    await act(async () => { deleting = result.current.handleDeleteActiveNote(); await entered.promise; });
    act(() => result.current.handleDocumentChange(NOTE, LATE));
    await act(async () => { release.resolve(); await deleting; });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(client.writeFile).not.toHaveBeenCalled();
    expect(result.current.dirtyPaths[NOTE]).toBe(true);
    expect(result.current.activeDocument?.rawSource).toBe(LATE);
    expect((await listNotesRecoveryDrafts(ROOT))[0]?.rawSource).toBe(LATE);
    expect(files.size).toBe(0);
  });

  it("cancels on root switch during confirmation, even with the same relative path", async () => {
    const { result, client, confirmFn, refresh } = fixture();
    confirmFn.mockImplementationOnce(async () => { client.rootPath = "D:/another"; return true; });
    await act(async () => result.current.handleDeleteActiveNote());
    expect(client.deleteEntry).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refuses to trash conflicting disk bytes and keeps the user's draft", async () => {
    const { result, files, client } = fixture();
    act(() => result.current.handleDocumentChange(NOTE, BODY));
    files.set(NOTE, "# 外部写入");
    await act(async () => result.current.handleDeleteActiveNote());
    expect(client.deleteEntry).not.toHaveBeenCalled();
    expect(result.current.writeConflict?.remoteRawSource).toBe("# 外部写入");
    expect(result.current.activeDocument?.rawSource).toBe(BODY);
    expect(files.get(NOTE)).toBe("# 外部写入");
  });

  it("does not touch a replacement workspace after an already-scoped trash call", async () => {
    const { result, client, refresh } = fixture();
    vi.mocked(client.deleteEntry).mockImplementationOnce(async () => { client.rootPath = "D:/another"; });
    await act(async () => result.current.handleDeleteActiveNote());
    expect(client.deleteEntry).toHaveBeenCalledWith(NOTE, ROOT);
    expect(refresh).not.toHaveBeenCalled();
    expect(result.current.workspace.activePath).toBe(NOTE);
  });

  it("does not erase a newer edit on an earlier descendant while flushing another child", async () => {
    const child = "课本/下册/第二篇.md";
    const { result, client } = fixture([child]);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const originalWrite = vi.mocked(client.writeFile).getMockImplementation()!;
    vi.mocked(client.writeFile).mockImplementation(async (...args) => {
      if (args[0] === child) { entered.resolve(); await release.promise; }
      return originalWrite(...args);
    });
    act(() => {
      result.current.handleDocumentChange(NOTE, BODY);
      result.current.handleDocumentChange(child, "# 下一篇");
    });
    let deleting!: Promise<void>;
    await act(async () => { deleting = result.current.handleDeletePath("课本", "directory"); await entered.promise; });
    act(() => result.current.handleDocumentChange(NOTE, LATE));
    await act(async () => { release.resolve(); await deleting; });
    expect(client.deleteEntry).not.toHaveBeenCalled();
    expect(result.current.activeDocument?.rawSource).toBe(LATE);
    expect(result.current.dirtyPaths[NOTE]).toBe(true);
  });

  it("does not reopen the last trashed document when reconciliation temporarily fails", async () => {
    const { result, refresh, files, setErrorMessage } = fixture();
    refresh.mockImplementationOnce(() => { throw new Error("refresh failed"); });
    await act(async () => result.current.handleDeleteActiveNote());
    expect(files.size).toBe(0);
    expect(result.current.workspace).toMatchObject({ activePath: null, openTabs: [], recentFiles: [] });
    expect(result.current.activeDocument).toBe(null);
    expect(setErrorMessage).toHaveBeenCalledWith("refresh failed");
  });

  it("leaves everything alone on cancellation", async () => {
    const { result, client, confirmFn } = fixture();
    confirmFn.mockResolvedValueOnce(false);
    act(() => result.current.handleDocumentChange(NOTE, BODY));
    await act(async () => result.current.handleDeleteActiveNote());
    expect(client.writeFile).not.toHaveBeenCalled();
    expect(client.deleteEntry).not.toHaveBeenCalled();
    expect(result.current.activeDocument?.rawSource).toBe(BODY);
    expect((await listNotesRecoveryDrafts(ROOT))[0]?.rawSource).toBe(BODY);
  });
});
