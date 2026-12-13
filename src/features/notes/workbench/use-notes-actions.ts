"use client";

import { startTransition, useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { NOTES_UI_COPY } from "@/components/notes-v2/notes-ui-copy";
import type { NoteDocument } from "@/features/notes/documents/document-types";
import { buildMoveEntryPlan } from "@/features/notes/documents/move-entry-plan";
import { buildRenameNotePlan } from "@/features/notes/documents/rename-note-plan";
import { safeWriteVaultFile } from "@/features/notes/vault/vault-safe-write";
import { recordNotesHistoryVersion } from "@/features/notes/persistence/notes-recovery-store";
import {
  buildWikiLinkNoteSource,
  planWikiLinkNavigation,
} from "@/features/notes/documents/wiki-link-navigation";
import type { NotesDirectoryInfo } from "@/features/notes/note-types";
import { getEditedFilenameTitle } from "@/features/notes/workbench/notes-filename-title";
import type { NotesRuntimeClient } from "@/features/notes/workbench/use-notes-runtime";
import {
  openWorkspacePath,
  removeWorkspacePath,
  renameWorkspacePath,
} from "@/features/notes/workspace/workspace-store";
import {
  invalidateSaveTarget,
} from "@/features/notes/persistence/save-target-claim";
import type { NotesWorkspaceState } from "@/features/notes/workspace/workspace-types";
import type { VaultSnapshot } from "@/features/notes/vault/vault-types";
import {
  getVaultBasename,
  getVaultEntryDisplayKind,
  getVaultFileName,
  getVaultParentPath,
  isHiddenVaultPath,
  normalizeVaultPath,
} from "@/features/notes/vault/vault-path";
import type { DesktopBridge, DesktopCommandRecord } from "@/platform/desktop/desktop-bridge";

type RefreshSnapshot = (
  options?: {
    changedPaths?: readonly string[];
    structuralPaths?: readonly string[];
    expectedRoot?: string | null;
    eagerPaths?: readonly string[];
    showLoading?: boolean;
  },
) => Promise<VaultSnapshot | null>;

type VaultStoreLike = {
  getSnapshot: () => VaultSnapshot;
  isFullyIndexed?: () => boolean;
  loadDocuments?: (paths: readonly string[]) => Promise<VaultSnapshot>;
  refresh?: (options?: {
    eagerPaths?: readonly string[];
    loadAll?: boolean;
    forceReload?: boolean;
  }) => Promise<VaultSnapshot>;
  rebuildIndex: () => Promise<VaultSnapshot>;
};

type UseNotesActionsInput = {
  activeDocument: NoteDocument | null;
  runDocumentDeletion: (path: string, kind: "directory" | "file", remove: () => Promise<void>) => Promise<string[] | null>;
  runDocumentMutation: (paths: string[], run: () => Promise<boolean>) => Promise<boolean>;
  reconcileDocumentRename: (input: {
    path: string; nextPath: string; nextTitle?: string; preserveTitle?: boolean; documents: NoteDocument[];
    persistedSources: Map<string, string>;
  }) => Promise<void>;
  client: NotesRuntimeClient;
  desktopBridge: DesktopBridge | null;
  desktopCommands: DesktopCommandRecord[];
  documents: NoteDocument[];
  promptFn: (
    title: string,
    defaultValue?: string,
    placeholder?: string,
  ) => Promise<string | null>;
  confirmFn: (message: string, confirmLabel?: string) => Promise<boolean>;
  refreshSnapshot: RefreshSnapshot;
  setDirectoryInfo: Dispatch<SetStateAction<NotesDirectoryInfo>>;
  setErrorMessage: Dispatch<SetStateAction<string | null>>;
  setWorkspace: Dispatch<SetStateAction<NotesWorkspaceState>>;
  vaultStore: VaultStoreLike;
};

function isTaken(error: unknown) {
  return error instanceof Error && (
    ("code" in error && error.code === "EEXIST") || /\bEEXIST\b/.test(error.message)
  );
}

function isVisibleFolderName(name: string, path: string) {
  return !name.startsWith(".") && !name.endsWith(".") &&
    !/[<>:"/\\|?*]/.test(name) && ![...name].some((character) => character.charCodeAt(0) < 32) &&
    !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name) &&
    !isHiddenVaultPath(path);
}

function getCopyPath(path: string, existingPaths: string[]) {
  const dot = path.lastIndexOf(".");
  const slash = path.lastIndexOf("/");
  const hasExtension = dot > slash;
  const stem = hasExtension ? path.slice(0, dot) : path;
  const extension = hasExtension ? path.slice(dot) : "";
  let index = 1;
  let candidate = `${stem} copy${extension}`;
  const occupied = new Set(existingPaths.map((entry) => entry.toLowerCase()));

  while (occupied.has(candidate.toLowerCase())) {
    index += 1;
    candidate = `${stem} copy ${index}${extension}`;
  }
  return candidate;
}

export function useNotesActions(input: UseNotesActionsInput) {
  const {
    activeDocument,
    runDocumentDeletion,
    runDocumentMutation,
    reconcileDocumentRename,
    client,
    desktopBridge,
    desktopCommands,
    documents,
    promptFn,
    confirmFn,
    refreshSnapshot,
    setDirectoryInfo,
    setErrorMessage,
    setWorkspace,
    vaultStore,
  } = input;
  const renderedRoot = client.rootPath;
  const fallbackCreateReservations = useRef(new Set<string>());
  const [lastRunCommandTitle, setLastRunCommandTitle] = useState<string | null>(null);

  const refreshCreated = useCallback(async (path: string, root: string | null, open: boolean, createdParents: readonly string[] = []) => {
    if (client.rootPath !== root) return false;
    const snapshot = await refreshSnapshot({
      changedPaths: [...createdParents, path],
      structuralPaths: [...createdParents, path],
      eagerPaths: open ? [path] : undefined,
      expectedRoot: root,
      showLoading: false,
    });
    return client.rootPath === root && snapshot?.rootPath === root &&
      snapshot.entries.some((entry) => entry.path === path);
  }, [client, refreshSnapshot]);

  // Write first and publish the committed path, without replacing the editor
  // with a loading screen. The native exclusive write owns collision checks.
  const handleCreateNoteInPath = useCallback(async (folderPath: string) => {
    const root = renderedRoot;
    if (client.rootPath !== root || (client.rootScopedIo && root === null)) return null;
    const scopedRoot = client.rootScopedIo ? root ?? undefined : undefined;
    const entries = vaultStore.getSnapshot().entries;
    // Compatibility only for clients without native exclusive create. The
    // desktop path no longer walks every existing note to choose a name.
    let occupied = client.createFile ? null : new Set(entries.map((entry) => entry.path.toLowerCase()));
    let number = (occupied?.size ?? entries.length) + 1;
    try {
      for (let attempts = 0; attempts < 100; number++) {
        if (client.rootPath !== root) return null;
        const name = `study-note-${number}.md`;
        const path = folderPath ? `${folderPath}/${name}` : name;
        if (occupied?.has(path.toLowerCase())) continue;
        let createdParents: readonly string[] = [];
        const reservation = JSON.stringify([root, path.toLowerCase()]);
        if (!client.createFile) {
          if (fallbackCreateReservations.current.has(reservation)) continue;
          fallbackCreateReservations.current.add(reservation);
        }
        try {
          attempts += 1;
          if (client.createFile) {
            createdParents = await client.createFile(path, "", scopedRoot);
          } else {
            if (folderPath) await client.createDirectory(folderPath, scopedRoot);
            if (client.rootPath !== root) return null;
            // The reference browser backend has no exclusive FS API.
            if (await client.readFile(path, scopedRoot) !== null) continue;
            if (client.rootPath !== root) return null;
            await client.writeFile(path, "", scopedRoot);
          }
        } catch (error) {
          if (isTaken(error)) {
            occupied ??= new Set(vaultStore.getSnapshot().entries.map((entry) => entry.path.toLowerCase()));
            occupied.add(path.toLowerCase());
            continue;
          }
          throw error;
        } finally {
          if (!client.createFile) fallbackCreateReservations.current.delete(reservation);
        }
        if (!(await refreshCreated(path, root, true, createdParents))) return null;
        setWorkspace((current) => openWorkspacePath(current, path));
        setErrorMessage(null);
        return path;
      }
      throw new Error("找不到可用的笔记名称，请刷新后重试。");
    } catch (error) {
      if (client.rootPath === root) setErrorMessage(
        error instanceof Error ? error.message : NOTES_UI_COPY.errors.createNote,
      );
      return null;
    }
  }, [client, refreshCreated, renderedRoot, setErrorMessage, setWorkspace, vaultStore]);

  // ── + button: create in active document's folder, Inbox as fallback ──────
  const handleCreateNote = useCallback(async () => {
    const folderPath = activeDocument
      ? getVaultParentPath(activeDocument.path)
      : "Inbox";
    return handleCreateNoteInPath(folderPath);
  }, [activeDocument, handleCreateNoteInPath]);

  // Use the same exclusive, root-scoped disk creation for a missing wiki target.
  const createWikiLinkNote = useCallback(async (path: string, title: string) => {
    const root = renderedRoot;
    if (client.rootPath !== root || (client.rootScopedIo && root === null)) return false;
    const expectedRoot = client.rootScopedIo ? root ?? undefined : undefined;
    try {
      const content = buildWikiLinkNoteSource(title);
      let parents: readonly string[] = [];
      if (client.createFile) {
        parents = await client.createFile(path, content, expectedRoot);
      } else {
        const parent = getVaultParentPath(path);
        if (parent) await client.createDirectory(parent, expectedRoot);
        if (client.rootPath !== root || await client.readFile(path, expectedRoot) !== null) return false;
        if (client.rootPath !== root) return false;
        await client.writeFile(path, content, expectedRoot);
      }
      return refreshCreated(path, root, true, parents);
    } catch (error) {
      if (client.rootPath === root) setErrorMessage(isTaken(error)
        ? "这个链接目标刚刚已被创建，请重新打开链接。"
        : error instanceof Error ? error.message : NOTES_UI_COPY.errors.createNote);
      return false;
    }
  }, [client, refreshCreated, renderedRoot, setErrorMessage]);

  const syncVault = useCallback(
    async (options?: { eagerPaths?: readonly string[]; loadAll?: boolean }) => {
      if (vaultStore.refresh) {
        return vaultStore.refresh(options);
      }
      return vaultStore.rebuildIndex();
    },
    [vaultStore],
  );

  const loadVaultDocs = useCallback(
    async (paths: readonly string[]) => {
      if (vaultStore.loadDocuments) {
        return vaultStore.loadDocuments(paths);
      }
      if (vaultStore.refresh) {
        return vaultStore.refresh({ eagerPaths: paths });
      }
      return vaultStore.rebuildIndex();
    },
    [vaultStore],
  );

  const resolveNavigationPlan = useCallback(
    async (target: string, sourcePath?: string) => {
      const currentSource = sourcePath ?? activeDocument?.path ?? "";
      let plan = planWikiLinkNavigation(target, currentSource, documents);

      if (plan?.type === "create") {
        const snapshot = vaultStore.getSnapshot();
        const normalizedTarget = normalizeVaultPath(target);
        const candidateEntry = snapshot.entries.find((entry) => {
          if (entry.kind !== "file") return false;
          const entryBase = getVaultBasename(entry.path);
          const entryName = getVaultFileName(entry.path);
          return (
            entry.path === normalizedTarget ||
            entry.path === `${normalizedTarget}.md` ||
            entryName === normalizedTarget ||
            entryBase === normalizedTarget
          );
        });

        if (candidateEntry) {
          const loadedSnapshot = await loadVaultDocs([candidateEntry.path]);
          plan = planWikiLinkNavigation(
            target,
            currentSource,
            loadedSnapshot.documents,
          );
        } else if (!vaultStore.isFullyIndexed || !vaultStore.isFullyIndexed()) {
          const loadedSnapshot = await syncVault({ loadAll: true });
          plan = planWikiLinkNavigation(
            target,
            currentSource,
            loadedSnapshot.documents,
          );
        }
      }

      return plan;
    },
    [activeDocument, documents, loadVaultDocs, syncVault, vaultStore],
  );

  // ── Wiki-link navigation: open the target, creating it when missing ──────
  const handleOpenWikiLink = useCallback(
    async (target: string, sourcePath?: string) => {
      const plan = await resolveNavigationPlan(target, sourcePath);

      if (!plan || client.rootPath !== renderedRoot) {
        return;
      }

      if (
        plan.type === "create" &&
        !(await createWikiLinkNote(plan.path, plan.title))
      ) {
        return;
      }

      if (client.rootPath === renderedRoot) setWorkspace((current) => openWorkspacePath(current, plan.path));
    },
    [client, createWikiLinkNote, renderedRoot, resolveNavigationPlan, setWorkspace],
  );

  // ── Ensure a wiki-link target note exists (create, but do NOT navigate) ──
  // Used by the right-click "新增反链" action: wrapping a selection in
  // `[[...]]` should also materialise the target file when it is missing,
  // while keeping the user on the current note.
  const handleEnsureWikiLinkNote = useCallback(
    async (target: string, sourcePath?: string) => {
      const plan = await resolveNavigationPlan(target, sourcePath);

      if (plan?.type === "create") {
        await createWikiLinkNote(plan.path, plan.title);
      }
    },
    [createWikiLinkNote, resolveNavigationPlan],
  );

  // ── Create one visible folder, without disturbing the active note ──────
  const handleCreateFolderInPath = useCallback(async (parentPath: string) => {
    const root = renderedRoot;
    if (client.rootPath !== root || (client.rootScopedIo && root === null)) return null;
    const name = (await promptFn("文件夹名称", "", "如：语法笔记"))?.trim();
    if (!name || client.rootPath !== root) return null;

    const folderPath = parentPath ? `${parentPath}/${name}` : name;
    if (!isVisibleFolderName(name, folderPath)) {
      setErrorMessage("请输入一个可显示的文件夹名称，不要使用路径或系统保留名称。");
      return null;
    }
    try {
      if (vaultStore.getSnapshot().entries.some((entry) =>
        entry.path.toLowerCase() === folderPath.toLowerCase())) {
        setErrorMessage("该位置已有同名文件或文件夹。");
        return null;
      }
      await client.createDirectory(folderPath, client.rootScopedIo ? root ?? undefined : undefined, true);
      if (!(await refreshCreated(folderPath, root, false))) return null;
      setErrorMessage(null);
      return folderPath;
    } catch (error) {
      if (client.rootPath === root) setErrorMessage(isTaken(error)
        ? "该位置已有同名文件或文件夹。"
        : error instanceof Error ? error.message : "无法创建文件夹。");
      return null;
    }
  }, [client, promptFn, refreshCreated, renderedRoot, setErrorMessage, vaultStore]);

  // ── Rename a markdown note's file to match a title (wiki-link aware) ───────
  // Shared by the manual rename prompt and the automatic title→filename sync.
  // Returns true when the file was actually moved on disk. Refuses to clobber a
  // different existing note, and rewrites every wiki link that pointed at it.
  const handleRenameNoteToTitle = useCallback(
    async (
      path: string,
      nextTitle: string,
      autoEdit?: { before: string; after: string; onMoved?: (nextPath: string) => void },
    ): Promise<boolean> => {
      const preserveTitle = autoEdit !== undefined;
      const root = renderedRoot;
      const expectedRoot = client.rootScopedIo ? root ?? undefined : undefined;
      const requireRoot = () => {
        if (client.rootPath !== root) throw new Error("VAULT_ROOT_CHANGED");
      };
      const disk = {
        readFile: (target: string) => {
          requireRoot();
          return expectedRoot === undefined ? client.readFile(target) : client.readFile(target, expectedRoot);
        },
        writeFile: (target: string, source: string) => {
          requireRoot();
          return expectedRoot === undefined ? client.writeFile(target, source) : client.writeFile(target, source, expectedRoot);
        },
      };
      try {
        requireRoot();
        if (
          typeof vaultStore.isFullyIndexed === "function" &&
          !vaultStore.isFullyIndexed() &&
          typeof vaultStore.refresh === "function"
        ) {
          await vaultStore.refresh({ loadAll: true });
        }
        requireRoot();
        const previewDocuments = vaultStore.getSnapshot().documents.length > 0
          ? vaultStore.getSnapshot().documents
          : documents;
        const preview = buildRenameNotePlan(previewDocuments, { path, nextTitle, preserveTitle });
        const snapshot = vaultStore.getSnapshot();
        if (
          preview.nextPath !== path &&
          (previewDocuments.some(
            (doc) => doc.path.toLowerCase() === preview.nextPath.toLowerCase(),
          ) ||
            snapshot.entries.some(
              (entry) =>
                entry.path.toLowerCase() === preview.nextPath.toLowerCase(),
            ))
        ) {
          setErrorMessage(NOTES_UI_COPY.errors.renameNoteCollision);
          return false;
        }
        const affectedPaths = [
          path,
          preview.nextPath,
          ...preview.writes.map((write) =>
            write.path === preview.nextPath ? path : write.path,
          ),
        ];
        return await runDocumentMutation(affectedPaths, async () => {
          // Re-sync only affected paths after draining saves
          const syncedSnapshot = await syncVault({ eagerPaths: affectedPaths });
          requireRoot();
          const allDocuments = syncedSnapshot.documents;
          const original = allDocuments.find((doc) => doc.path === path);
          if (!original) throw new Error("原文件已不存在，已保留草稿，请先保存或恢复笔记。");
          // Indexing and draining saves can take longer than the next edit.
          // Do not let a timer for A move a note now titled B or restore A.
          if (autoEdit && getEditedFilenameTitle(path, autoEdit.before, autoEdit.after, original.rawSource) !== nextTitle) {
            return false;
          }
          const plan = buildRenameNotePlan(allDocuments, { nextTitle, path, preserveTitle });
          if (
            plan.nextPath !== path &&
            (allDocuments.some(
              (doc) => doc.path.toLowerCase() === plan.nextPath.toLowerCase(),
            ) ||
              syncedSnapshot.entries.some(
                (entry) =>
                  entry.path.toLowerCase() === plan.nextPath.toLowerCase(),
              ))
          ) {
            setErrorMessage(NOTES_UI_COPY.errors.renameNoteCollision);
            return false;
          }
          // Verify every planned baseline before moving or rewriting anything.
          for (const write of plan.writes) {
            const sourcePath = write.path === plan.nextPath ? path : write.path;
            const expected = allDocuments.find((doc) => doc.path === sourcePath)?.rawSource;
            if ((await disk.readFile(sourcePath)) !== expected) {
              throw new Error("文件内容已变化，已停止重命名并保留草稿，请刷新后重试。");
            }
          }
          const persistedSources = new Map(
            plan.writes.map((write) => [
              write.path,
              allDocuments.find(
                (doc) => doc.path === (write.path === plan.nextPath ? path : write.path),
              )!.rawSource,
            ]),
          );
          let moved = false;
          let wrote = false;
          try {
            if (plan.nextPath !== path) {
              invalidateSaveTarget(path);
              requireRoot();
              if (expectedRoot === undefined) await client.renameEntry(path, plan.nextPath);
              else await client.renameEntry(path, plan.nextPath, expectedRoot);
              moved = true;
            }
            for (const write of plan.writes) {
              const expectedRawSource = persistedSources.get(write.path)!;
              await recordNotesHistoryVersion({
                path: write.path,
                rawSource: expectedRawSource,
                vaultRoot: root,
              });
              const saved = await safeWriteVaultFile(disk, {
                expectedRawSource,
                nextRawSource: write.rawSource,
                path: write.path,
              });
              if (saved.status === "conflict")
                throw new Error("文件内容已变化，已停止改写并保留草稿，请检查冲突。");
              persistedSources.set(write.path, write.rawSource);
              wrote = true;
              await recordNotesHistoryVersion({
                path: write.path,
                rawSource: write.rawSource,
                vaultRoot: root,
              });
            }
            return moved;
          } finally {
            if (client.rootPath === root && (moved || wrote)) {
              const reconciliation = reconcileDocumentRename({
                documents: allDocuments,
                nextPath: plan.nextPath,
                nextTitle,
                path,
                persistedSources,
                preserveTitle,
              });
              if (moved) autoEdit?.onMoved?.(plan.nextPath);
              setWorkspace((current) =>
                renameWorkspacePath(current, path, plan.nextPath),
              );
              try {
                await reconciliation;
              } finally {
                await refreshSnapshot({ eagerPaths: [plan.nextPath] });
              }
            }
          }
        });
      } catch (error) {
        setErrorMessage(
          error instanceof Error ? error.message : NOTES_UI_COPY.errors.renameNote,
        );
        return false;
      }
    },
    [
      client,
      documents,
      runDocumentMutation,
      reconcileDocumentRename,
      refreshSnapshot,
      renderedRoot,
      setErrorMessage,
      setWorkspace,
      syncVault,
      vaultStore,
    ],
  );

  const relocateEntry = useCallback(
    async (path: string, nextPath: string, move: boolean) => {
      const root = renderedRoot;
      if (client.rootPath !== root) return false;
      if (
        typeof vaultStore.isFullyIndexed === "function" &&
        !vaultStore.isFullyIndexed() &&
        typeof vaultStore.refresh === "function"
      ) {
        await vaultStore.refresh({ loadAll: true });
      }
      const expectedRoot = client.rootScopedIo ? root ?? undefined : undefined;
      const requireRoot = () => {
        if (client.rootPath !== root) throw new Error("VAULT_ROOT_CHANGED");
      };
      requireRoot();
      const snapshot = vaultStore.getSnapshot();
      const affectedPaths = [
        ...new Set(
          [...snapshot.documents, ...documents]
            .filter((doc) => doc.path === path || doc.path.startsWith(`${path}/`))
            .map((doc) => doc.path),
        ),
      ];
      return runDocumentMutation(
        [
          ...affectedPaths,
          ...affectedPaths.map((old) => nextPath + old.slice(path.length)),
        ],
        async () => {
          const latest = await syncVault({ eagerPaths: affectedPaths });
          requireRoot();
          if (
            latest.entries.some(
              (entry) => entry.path.toLowerCase() === nextPath.toLowerCase(),
            )
          ) {
            throw new Error(NOTES_UI_COPY.errors.moveEntryCollision);
          }
          const affected = latest.documents.filter(
            (doc) => doc.path === path || doc.path.startsWith(`${path}/`),
          );
          const persistedSources = new Map<string, string>();
          for (const doc of affected) {
            requireRoot();
            const source = await (expectedRoot === undefined ? client.readFile(doc.path) : client.readFile(doc.path, expectedRoot));
            if (source !== doc.rawSource) {
              throw new Error("文件内容已变化，已停止移动并保留草稿。");
            }
            persistedSources.set(
              nextPath + doc.path.slice(path.length),
              doc.rawSource,
            );
          }
          affected.forEach((doc) => invalidateSaveTarget(doc.path));
          requireRoot();
          const args = expectedRoot === undefined ? [] : [expectedRoot] as const;
          if (move) await client.moveEntry(path, nextPath, ...args);
          else await client.renameEntry(path, nextPath, ...args);
          requireRoot();
          const reconciliation = reconcileDocumentRename({
            documents: latest.documents,
            nextPath,
            path,
            persistedSources,
          });
          setWorkspace((current) => renameWorkspacePath(current, path, nextPath));
          try {
            await reconciliation;
          } finally {
            await refreshSnapshot({ eagerPaths: [...persistedSources.keys()] });
          }
          return true;
        },
      );
    },
    [
      client,
      documents,
      reconcileDocumentRename,
      refreshSnapshot,
      renderedRoot,
      runDocumentMutation,
      setWorkspace,
      syncVault,
      vaultStore,
    ],
  );

  // ── Rename any path (wiki-link aware for markdown) ────────────────────────
  const handleRenamePath = useCallback(async (
    path: string,
    kind: "directory" | "file",
  ) => {
    const isMarkdown = kind === "file" && getVaultEntryDisplayKind(path) === "markdown";

    if (isMarkdown) {
      const doc = documents.find((d) => d.path === path);
      const suggestedTitle = doc?.parsed.title ?? doc?.basename ?? path;
      const nextTitle = (await promptFn(NOTES_UI_COPY.dialogs.renameNote, suggestedTitle))?.trim();
      if (!nextTitle) return;

      await handleRenameNoteToTitle(path, nextTitle);
    } else {
      // Directory or other file: simple name prompt
      const segments = path.split("/");
      const currentName = segments.at(-1) ?? path;
      const nextName = (await promptFn("重命名", currentName))?.trim();
      if (!nextName || nextName === currentName) return;

      const nextPath = [...segments.slice(0, -1), nextName].join("/");

      try {
        if (/[/\\\0]/.test(nextName) || nextName === "." || nextName === "..") throw new Error("请输入文件或文件夹名称，不要包含路径。");
        await relocateEntry(path, nextPath, false);
      } catch (error) {
        setErrorMessage(
          error instanceof Error ? error.message : "Failed to rename",
        );
      }
    }
  }, [
    documents,
    handleRenameNoteToTitle,
    relocateEntry,
    promptFn,
    setErrorMessage,
  ]);

  // ── Move a file/folder into another folder (drag & drop) ─────────────────
  // Performs a real filesystem move and keeps open tabs / active note pointing
  // at the new path. Wiki links keep resolving because the target's basename
  // is unchanged (the resolver matches by basename), so no link rewrite is
  // needed for a relocation.
  const handleMovePath = useCallback(
    async (sourcePath: string, targetFolderPath: string) => {
      const snapshot = vaultStore.getSnapshot();
      const plan = buildMoveEntryPlan({
        existingPaths: snapshot.entries.map((entry) => entry.path),
        sourcePath,
        targetFolderPath,
      });

      if (plan.type === "noop") {
        return;
      }

      if (plan.type === "invalid") {
        setErrorMessage(
          plan.reason === "collision"
            ? NOTES_UI_COPY.errors.moveEntryCollision
            : NOTES_UI_COPY.errors.moveEntryIntoSelf,
        );
        return;
      }

      try {
        if (await relocateEntry(sourcePath, plan.nextPath, true)) setErrorMessage(null);
      } catch (error) {
        setErrorMessage(
          error instanceof Error ? error.message : NOTES_UI_COPY.errors.moveEntry,
        );
      }
    },
    [relocateEntry, setErrorMessage, vaultStore],
  );

  const handleCopyPath = useCallback(async (path: string) => {
    const root = renderedRoot;
    if (client.rootPath !== root || (client.rootScopedIo && root === null)) return;
    if (!client.copyEntry) {
      setErrorMessage("当前运行环境不支持复制文件。");
      return;
    }
    const nextPath = getCopyPath(
      path,
      vaultStore.getSnapshot().entries.map((entry) => entry.path),
    );
    try {
      await client.copyEntry(path, nextPath, client.rootScopedIo ? root ?? undefined : undefined);
      if (await refreshCreated(nextPath, root, true)) setErrorMessage(null);
    } catch (error) {
      if (client.rootPath === root) setErrorMessage(error instanceof Error ? error.message : "复制失败");
    }
  }, [client, refreshCreated, renderedRoot, setErrorMessage, vaultStore]);

  const handleRevealPath = useCallback(async (path: string) => {
    try {
      await client.revealEntry?.(path);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "无法在文件管理器中显示",
      );
    }
  }, [client, setErrorMessage]);

  const handleRestoreLastDeleted = useCallback(async () => {
    const root = renderedRoot;
    if (client.rootPath !== root || (client.rootScopedIo && root === null)) return;
    try {
      const restoredPath = await client.restoreLastDeletedEntry?.(client.rootScopedIo ? root ?? undefined : undefined);
      if (client.rootPath !== root) return;
      if (!restoredPath) {
        setErrorMessage("回收站中没有可恢复的项目。");
        return;
      }
      if (!(await refreshCreated(restoredPath, root, true))) return;
      const snapshot = vaultStore.getSnapshot();
      if (client.rootPath !== root || snapshot.rootPath !== root) return;
      if (snapshot.entries.some((entry) => entry.path === restoredPath && entry.kind === "file")) {
        setWorkspace((current) => openWorkspacePath(current, restoredPath));
      }
      setErrorMessage(null);
    } catch (error) {
      if (client.rootPath === root) setErrorMessage(error instanceof Error ? error.message : "恢复失败");
    }
  }, [client, refreshCreated, renderedRoot, setErrorMessage, setWorkspace, vaultStore]);

  // ── Delete any path ───────────────────────────────────────────────────────
  const handleDeletePath = useCallback(async (
    path: string,
    kind: "directory" | "file",
  ) => {
    const root = renderedRoot;
    if (client.rootPath !== root || (client.rootScopedIo && root === null)) return;
    const label = kind === "directory" ? `文件夹 "${path}"` : `"${path}"`;
    const message = client.restoreLastDeletedEntry
      ? `将 ${label} 移到 Auris 回收站？`
      : `确定删除 ${label}？此操作无法撤销。`;
    if (!(await confirmFn(message, "删除")) || client.rootPath !== root) return;

    try {
      const retained = await runDocumentDeletion(path, kind, async () => {
        if (client.rootScopedIo && root !== null) await client.deleteEntry(path, root);
        else await client.deleteEntry(path);
        if (client.rootPath !== root) return;
        await refreshSnapshot({
          changedPaths: [path],
          structuralPaths: [path],
          expectedRoot: root,
          showLoading: false,
        }).catch((error) => {
          // Trash has already committed. Do not leave the old editor open if
          // refreshing its view failed; the next watcher signal can reconcile.
          if (client.rootPath === root) {
            setErrorMessage(error instanceof Error ? error.message : NOTES_UI_COPY.errors.loadVault);
          }
        });
      });
      if (retained === null || client.rootPath !== root) return;
      const snapshot = vaultStore.getSnapshot();
      if (snapshot.rootPath !== root) return;
      const outside = (candidate: string) => candidate !== path && !candidate.startsWith(`${path}/`);
      const fallback = snapshot.documents.find((doc) => outside(doc.path))?.path ??
        snapshot.entries.find((entry) => entry.kind === "file" && outside(entry.path) &&
          getVaultEntryDisplayKind(entry.path) === "markdown")?.path;
      // Publish the tab change with the refreshed tree. Otherwise the empty
      // workspace effect can reopen the just-deleted last document.
      startTransition(() => setWorkspace((current) => {
        let next = removeWorkspacePath(current, path);
        for (const draft of retained) next = openWorkspacePath(next, draft);
        return next.activePath || !fallback ? next : openWorkspacePath(next, fallback);
      }));
      if (retained.length) {
        setErrorMessage("删除期间又有输入，已保留未保存的草稿。请先复制内容或恢复原笔记。");
      }
    } catch (error) {
      if (client.rootPath === root) {
        setErrorMessage(error instanceof Error ? error.message : NOTES_UI_COPY.errors.deleteNote);
      }
    }
  }, [client, confirmFn, refreshSnapshot, renderedRoot, runDocumentDeletion, setErrorMessage, setWorkspace, vaultStore]);

  // ── Convenience wrappers for the active document ──────────────────────────
  const handleRenameActiveNote = useCallback(async () => {
    if (!activeDocument) return;
    await handleRenamePath(activeDocument.path, "file");
  }, [activeDocument, handleRenamePath]);

  const handleDeleteActiveNote = useCallback(async () => {
    if (!activeDocument) return;
    await handleDeletePath(activeDocument.path, "file");
  }, [activeDocument, handleDeletePath]);

  // ── Directory picker ──────────────────────────────────────────────────────
  const handlePickDirectory = useCallback(async () => {
    if (!client.pickDirectory) return null;

    try {
      const nextInfo = await client.pickDirectory();
      setDirectoryInfo(nextInfo);
      await refreshSnapshot();
      return nextInfo;
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : NOTES_UI_COPY.errors.chooseDirectory,
      );
      return null;
    }
  }, [client, refreshSnapshot, setDirectoryInfo, setErrorMessage]);

  const handlePickFile = useCallback(async () => {
    if (!client.pickFile) return null;

    try {
      const selection = await client.pickFile();
      setDirectoryInfo(selection.directoryInfo);
      await refreshSnapshot({
        eagerPaths: selection.selectedFilePath
          ? [selection.selectedFilePath]
          : undefined,
      });
      if (selection.selectedFilePath) {
        setWorkspace((current) => openWorkspacePath(current, selection.selectedFilePath!));
      }
      return selection.selectedFilePath;
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Failed to open note file",
      );
      return null;
    }
  }, [client, refreshSnapshot, setDirectoryInfo, setErrorMessage, setWorkspace]);

  // ── Desktop commands ──────────────────────────────────────────────────────
  const handleRunDesktopCommand = useCallback(
    async (commandId: string) => {
      if (!desktopBridge) return;

      try {
        const result = await desktopBridge.commands.run(commandId);

        if (result.executed) {
          setLastRunCommandTitle(
            desktopCommands.find((c) => c.id === commandId)?.title ?? commandId,
          );
        }
      } catch (error) {
        setErrorMessage(
          error instanceof Error ? error.message : NOTES_UI_COPY.errors.runDesktopCommand,
        );
      }
    },
    [desktopBridge, desktopCommands, setErrorMessage],
  );

  return {
    handleCopyPath,
    handleCreateNote,
    handleCreateNoteInPath,
    handleCreateFolderInPath,
    handleDeleteActiveNote,
    handleDeletePath,
    handleEnsureWikiLinkNote,
    handleMovePath,
    handleRevealPath,
    handleRestoreLastDeleted,
    handleOpenWikiLink,
    handlePickDirectory,
    handlePickFile,
    handleRenameActiveNote,
    handleRenameNoteToTitle,
    handleRenamePath,
    handleRunDesktopCommand,
    lastRunCommandTitle,
  };
}
