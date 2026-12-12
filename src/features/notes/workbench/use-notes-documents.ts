"use client";

import {
  markUpdateRestartRecoverySaved,
  registerUpdateRestartGuard,
  trackUpdateRestartRecovery,
} from "@/features/updates/update-restart-guard";

import {
  startTransition,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  buildTargetLookup,
  updateBacklinksIndex,
} from "@/features/notes/documents/backlinks";
import { NOTES_UI_COPY } from "@/components/notes-v2/notes-ui-copy";
import { createNoteDocument } from "@/features/notes/documents/document-repository";
import { buildRenameNotePlan } from "@/features/notes/documents/rename-note-plan";
import type { NoteDocument } from "@/features/notes/documents/document-types";
import { getFormatDescriptor } from "@/features/notes/formats/format-registry";
import { searchDocuments } from "@/features/notes/documents/document-search";
import {
  captureNotesRecoveryDraft as persistNotesRecoveryDraft,
  clearNotesRecoveryDraft,
  listNotesRecoveryDrafts,
  recordNotesHistoryVersion,
} from "@/features/notes/persistence/notes-recovery-store";
import type { NotesRuntimeClient } from "@/features/notes/workbench/use-notes-runtime";
import {
  applyBacklinksToDocuments,
  createLiveNoteDocument,
  createLiveNoteDraft,
  mergeLiveNoteDocuments,
  type LiveNoteDocuments,
} from "@/features/notes/workspace/workbench-documents";
import {
  selectActiveDocument,
  selectDocumentBacklinks,
} from "@/features/notes/workspace/workspace-selectors";
import {
  openWorkspacePath,
} from "@/features/notes/workspace/workspace-store";
import type { NotesWorkspaceState } from "@/features/notes/workspace/workspace-types";
import {
  buildVaultWriteConflictDiff,
  getVaultWriteConflictStaleReason,
  type VaultWriteConflict,
} from "@/features/notes/vault/vault-write-conflict";
import type { VaultSnapshot } from "@/features/notes/vault/vault-types";
import {
  hasPendingNoteSave,
  matchesPendingNoteSave,
} from "@/features/notes/workbench/notes-pending-saves";
import {
  saveNoteToVault,
  type NotesSaveType,
} from "@/features/notes/workbench/notes-save-to-vault";
import {
  claimSaveTarget,
  forgetSaveTarget,
  isCurrentSaveTarget,
} from "@/features/notes/persistence/save-target-claim";

// VMark-style save model: typing updates the local working copy immediately,
// while persistence follows once typing settles. The settle window stays above
// the editor derivation debounce so file IO remains off the keystroke path.
const AUTO_SAVE_SETTLE_MS = 2_000;
const DERIVED_DOCUMENT_DEBOUNCE_MS = 180;
const DERIVED_INDEX_DEBOUNCE_MS = 180;
const RECOVERY_CAPTURE_WINDOW_MS = 400;

type UseNotesDocumentsInput = {
  client: NotesRuntimeClient;
  ensureDocuments?: (paths: readonly string[]) => Promise<VaultSnapshot | null>;
  resumeNoteId?: string | null;
  searchQuery: string;
  setErrorMessage: Dispatch<SetStateAction<string | null>>;
  setWorkspace: Dispatch<SetStateAction<NotesWorkspaceState>>;
  refreshSnapshot: (options?: {
    changedPaths?: readonly string[];
    eagerPaths?: readonly string[];
    showLoading?: boolean;
  }) => Promise<VaultSnapshot | null>;
  snapshot: VaultSnapshot;
  workspace: NotesWorkspaceState;
};

type NoteSaveMeta = {
  isDivergent: boolean;
  isMissing: boolean;
  lastAutoSave: number | null;
  lastDiskContent: string | null;
  savedContent: string | null;
};

export type NotesPersistenceResult =
  | {
      persistedSource: string;
      status: "saved";
    }
  | {
      currentRawSource: string | null;
      status: "conflict";
    }
  | {
      message: string;
      status: "failed";
    }
  | {
      status: "missing";
    };

function findDocumentByPath(documents: NoteDocument[], path: string) {
  return documents.find((document) => document.path === path) ?? null;
}


function hasMutationAtOrAbove(paths: Set<string>, path: string) {
  if (paths.size === 0) return false;
  let candidate = path;
  while (candidate) {
    if (paths.has(candidate)) return true;
    const separator = candidate.lastIndexOf("/");
    if (separator < 0) break;
    candidate = candidate.slice(0, separator);
  }
  return false;
}

function resolveResumePath(
  documents: NoteDocument[],
  resumeNoteId: string | null | undefined,
) {
  if (!resumeNoteId) {
    return null;
  }

  return (
    documents.find(
      (document) =>
        document.path === resumeNoteId ||
        document.fileName === resumeNoteId ||
        document.basename === resumeNoteId ||
        document.path.includes(resumeNoteId),
    )?.path ?? null
  );
}

function captureNotesRecoveryDraft(draft: Parameters<typeof persistNotesRecoveryDraft>[0]) {
  return trackUpdateRestartRecovery(draft, persistNotesRecoveryDraft(draft));
}

export function useNotesDocuments(input: UseNotesDocumentsInput) {
  const {
    client,
    ensureDocuments,
    refreshSnapshot,
    resumeNoteId,
    searchQuery,
    setErrorMessage,
    setWorkspace,
    snapshot,
    workspace,
  } = input;
  const renderedRoot = client.rootPath;
  const vaultScopeRef = useRef({ root: renderedRoot });
  const renderScope = vaultScopeRef.current;
  const usesCurrentRoot = renderScope.root === renderedRoot && snapshot.rootPath === renderedRoot;
  const deriveTimerRef = useRef<Map<string, number>>(new Map());
  const saveBaselineRef = useRef<Map<string, string | null>>(new Map());
  const awaitingSavedSnapshotRef = useRef(new Map<string, { previousSource: string | null }>());
  const verifiedConflictCandidatesRef = useRef(new Map<string, {
    revision: number | string;
    baseline: string;
  }>());
  const saveMetaRef = useRef<Map<string, NoteSaveMeta>>(new Map());
  const dirtyPathsRef = useRef<Record<string, boolean>>({});
  const documentsRef = useRef<NoteDocument[]>([]);
  const recoveryCaptureTimerRef = useRef<Map<string, number>>(new Map());
  const recoveryPendingDraftRef = useRef<
    Map<
      string,
      Parameters<typeof captureNotesRecoveryDraft>[0]
    >
  >(new Map());
  // Serializes in-flight writes per path so overlapping autosaves cannot run
  // concurrently. Concurrent writes were reading a stale baseline and falsely
  // reporting an "external editor conflict" while the user was simply typing.
  const saveChainRef =
    useRef<Map<string, Promise<NotesPersistenceResult>>>(new Map());
  const mutationPathsRef = useRef(new Set<string>());
  // If trash succeeded but refresh failed, the old listing can still contain
  // the last tab. Never auto-select it again from that same listing.
  const trashedSinceListingRef = useRef(new Set<string>());
  useLayoutEffect(() => { trashedSinceListingRef.current.clear(); }, [snapshot.entries, renderedRoot]);
  const backlinksTimerRef = useRef<number | null>(null);
  const liveDocumentsRef = useRef<LiveNoteDocuments>({});
  // The resume target (?resumeNoteId=…) must only seed the *initial* active
  // note. Once honored, it must never win again, otherwise every later click /
  // newly created note gets yanked back to the resume note on the next render.
  const resumeConsumedRef = useRef(false);
  const cancelPendingResume = useCallback(() => {
    resumeConsumedRef.current = true;
  }, []);
  const settledRecoveryPathsRef = useRef<Set<string>>(new Set());

  const [liveDocuments, setLiveDocuments] = useState<LiveNoteDocuments>({});
  const [backlinksIndex, setBacklinksIndex] = useState<
    Record<string, string[]>
  >({});
  const [dirtyPaths, setDirtyPaths] = useState<Record<string, boolean>>({});
  const [writeConflict, setWriteConflict] = useState<VaultWriteConflict | null>(
    null,
  );

  useLayoutEffect(() => {
    if (vaultScopeRef.current.root === renderedRoot) return;
    const previousRoot = vaultScopeRef.current.root;
    vaultScopeRef.current = { root: renderedRoot };
    for (const [path, document] of Object.entries(liveDocumentsRef.current)) {
      if (!dirtyPathsRef.current[path]) continue;
      const draft = recoveryPendingDraftRef.current.get(path) ?? {
        baseRawSource: saveBaselineRef.current.get(path) ?? null,
        path,
        rawSource: document.rawSource,
        vaultRoot: previousRoot,
      };
      void captureNotesRecoveryDraft(draft).catch(() => undefined);
    }
    for (const timer of deriveTimerRef.current.values()) window.clearTimeout(timer);
    for (const timer of recoveryCaptureTimerRef.current.values()) window.clearTimeout(timer);
    if (backlinksTimerRef.current !== null) window.clearTimeout(backlinksTimerRef.current);
    backlinksTimerRef.current = null;
    deriveTimerRef.current.clear();
    recoveryCaptureTimerRef.current.clear();
    recoveryPendingDraftRef.current.clear();
    saveBaselineRef.current.clear();
    awaitingSavedSnapshotRef.current.clear();
    verifiedConflictCandidatesRef.current.clear();
    saveMetaRef.current.clear();
    saveChainRef.current.clear();
    mutationPathsRef.current.clear();
    pendingChangedDocumentsRef.current.clear();
    settledRecoveryPathsRef.current.clear();
    dirtyPathsRef.current = {};
    liveDocumentsRef.current = {};
    documentsRef.current = [];
    setDirtyPaths({});
    setLiveDocuments({});
    setWriteConflict(null);
    setBacklinksIndex({});
  }, [renderedRoot]);

  useEffect(() => {
    const resumePath =
      !resumeConsumedRef.current && resumeNoteId &&
      snapshot.entries.find(
        (entry) =>
          entry.kind === "file" &&
          (entry.path === resumeNoteId ||
            entry.name === resumeNoteId ||
            entry.path.includes(resumeNoteId)),
      )?.path;
    const paths = Array.from(
      new Set([
        ...workspace.openTabs,
        ...(workspace.activePath ? [workspace.activePath] : []),
        ...workspace.recentFiles.slice(0, 8),
        ...(resumePath ? [resumePath] : []),
      ]),
    );

    if (ensureDocuments && paths.length > 0) {
      // Don't wait for unrelated, slow recently-opened files before the user
      // can see the currently selected note.
      const foregroundPath = workspace.activePath ?? resumePath;
      if (foregroundPath) void ensureDocuments([foregroundPath]);
      const backgroundPaths = paths.filter((path) => path !== foregroundPath);
      if (backgroundPaths.length) void ensureDocuments(backgroundPaths);
    }
  }, [
    ensureDocuments,
    resumeNoteId,
    snapshot.entries,
    workspace.activePath,
    workspace.openTabs,
    workspace.recentFiles,
  ]);

  useEffect(() => {
    if (!ensureDocuments || !searchQuery.trim()) {
      return;
    }

    const searchablePaths = snapshot.entries
      .filter(
        (entry) =>
          entry.kind === "file" && getFormatDescriptor(entry.path).canEdit,
      )
      .map((entry) => entry.path);

    void ensureDocuments(searchablePaths);
  }, [ensureDocuments, searchQuery, snapshot.entries]);

  useEffect(() => {
    startTransition(() => {
      setBacklinksIndex(snapshot.backlinks);
    });
  }, [snapshot.backlinks]);

  const deferredSearchQuery = useDeferredValue(searchQuery);
  const documents = useMemo(
    () => {
      if (!usesCurrentRoot) return snapshot.rootPath === renderedRoot ? snapshot.documents : [];
      const snapshotPaths = new Set(snapshot.documents.map((document) => document.path));
      const renamedLiveDocuments = Object.values(liveDocuments).filter(
        (document) => !snapshotPaths.has(document.path),
      );

      return applyBacklinksToDocuments(
        [
          ...mergeLiveNoteDocuments(snapshot.documents, liveDocuments),
          ...renamedLiveDocuments,
        ],
        backlinksIndex,
      );
    },
    [backlinksIndex, liveDocuments, renderedRoot, snapshot.documents, snapshot.rootPath, usesCurrentRoot],
  );
  useEffect(() => {
    documentsRef.current = documents;
  }, [documents]);
  const deferredDocuments = useDeferredValue(documents);
  const activeDocument = useMemo(
    () => selectActiveDocument(documents, workspace),
    [documents, workspace],
  );
  const backlinks = useMemo(
    () => selectDocumentBacklinks(documents, workspace),
    [documents, workspace],
  );
  const searchResults = useMemo(
    () =>
      deferredSearchQuery
        ? searchDocuments(deferredDocuments, deferredSearchQuery)
        : deferredDocuments,
    [deferredDocuments, deferredSearchQuery],
  );

  useEffect(() => {
    if (documents.length === 0) {
      return;
    }

    // Only consult the resume target the first time documents are available;
    // after that the user's own activePath is the source of truth so navigation
    // and freshly created notes actually stick.
    const resumePath = resumeConsumedRef.current
      ? null
      : resolveResumePath(documents, resumeNoteId);
    const nextPath = resumePath ?? workspace.activePath ?? documents[0]?.path ?? null;

    if (!nextPath || hasMutationAtOrAbove(trashedSinceListingRef.current, nextPath)) {
      return;
    }

    resumeConsumedRef.current = true;

    if (
      workspace.activePath === nextPath &&
      workspace.openTabs.includes(nextPath)
    ) {
      return;
    }

    // Session hydration may still be pending: this updater can be queued and
    // replayed against the restored workspace. Re-check its live activePath so
    // the eager first document never overwrites the last viewed note (or an
    // earlier queued user navigation / explicit resume target).
    setWorkspace((current) => {
      const path = resumePath ?? current.activePath ?? nextPath;
      return current.activePath === path && current.openTabs.includes(path)
        ? current
        : openWorkspacePath(current, path);
    });
  }, [
    documents,
    resumeNoteId,
    setWorkspace,
    workspace.activePath,
    workspace.openTabs,
  ]);

  useEffect(() => {
    const deriveTimers = deriveTimerRef.current;
    const recoveryCaptureTimers = recoveryCaptureTimerRef.current;
    const recoveryPendingDrafts = recoveryPendingDraftRef.current;

    return () => {
      if (backlinksTimerRef.current) {
        window.clearTimeout(backlinksTimerRef.current);
      }

      deriveTimers.forEach((timerId) => window.clearTimeout(timerId));
      deriveTimers.clear();
      recoveryCaptureTimers.forEach((timerId) =>
        window.clearTimeout(timerId),
      );
      recoveryCaptureTimers.clear();
      // Leaving Notes cancels autosave/derivation timers, but must durably
      // capture the LAST input in the recovery window before discarding it.
      recoveryPendingDrafts.forEach((draft) => {
        void captureNotesRecoveryDraft(draft).then((captured) => {
          if (captured === false) setErrorMessage(NOTES_UI_COPY.errors.recovery);
        }).catch(() => setErrorMessage(NOTES_UI_COPY.errors.recovery));
      });
      recoveryPendingDrafts.clear();
    };
  }, [setErrorMessage]);

  const dropCleanLiveDocument = useCallback((path: string) => {
    if (dirtyPathsRef.current[path]) return;
    const timer = deriveTimerRef.current.get(path);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      deriveTimerRef.current.delete(path);
    }
    const next = { ...liveDocumentsRef.current };
    delete next[path];
    liveDocumentsRef.current = next;
    startTransition(() => setLiveDocuments(next));
  }, []);

  const adoptCleanDiskDocument = useCallback((document: NoteDocument) => {
    const { path, rawSource } = document;
    if (dirtyPathsRef.current[path]) return;
    const meta = saveMetaRef.current.get(path);
    if (!meta) return;
    const awaiting = awaitingSavedSnapshotRef.current.delete(path);
    if (saveBaselineRef.current.has(path)) saveBaselineRef.current.set(path, rawSource);
    saveMetaRef.current.set(path, { ...meta, isMissing: false, lastDiskContent: rawSource, savedContent: rawSource });

    const local = liveDocumentsRef.current[path];
    // A rename can briefly project a document before the listing catches up.
    // Do not discard it just because an older snapshot still has the same path.
    if (!local || (!awaiting && local.rawSource !== rawSource)) return;
    dropCleanLiveDocument(path);
  }, [dropCleanLiveDocument]);

  useEffect(() => {
    const candidates = verifiedConflictCandidatesRef.current;
    return () => candidates.clear();
  }, []);

  useEffect(() => {
    if (snapshot.rootPath !== client.rootPath || snapshot.generatedAt === new Date(0).toISOString()) return;
    const currentDirtyPaths = dirtyPathsRef.current;
    const revision = snapshot.revision ?? snapshot.generatedAt;
    const candidates = verifiedConflictCandidatesRef.current;

    snapshot.documents.forEach((document) => {
      if (candidates.get(document.path)?.revision !== revision) candidates.delete(document.path);
      const existing = saveMetaRef.current.get(document.path);

      if (!existing) {
        saveMetaRef.current.set(document.path, {
          isDivergent: false,
          isMissing: false,
          lastAutoSave: null,
          lastDiskContent: document.rawSource,
          savedContent: document.rawSource,
        });
        return;
      }

      const isDirty = currentDirtyPaths[document.path] === true;
      // A successful read proves presence even when an earlier snapshot was
      // missing or unloaded; this must not leave autosave permanently disabled.
      if (existing.isMissing) {
        saveMetaRef.current.set(document.path, { ...existing, isMissing: false });
      }

      if (!isDirty) {
        const awaiting = awaitingSavedSnapshotRef.current.get(document.path);
        // The dirty flag flips at write completion, before the disk reread.
        // An already-rendered pre-save snapshot must not be shown or become
        // the baseline for the next edit while we wait for that reread.
        if (awaiting && document.rawSource === awaiting.previousSource &&
          document.rawSource !== existing.savedContent) return;
        if (!awaiting && liveDocumentsRef.current[document.path] &&
          liveDocumentsRef.current[document.path]?.rawSource !== document.rawSource) return;
        adoptCleanDiskDocument(document);
        return;
      }

      if (
        hasPendingNoteSave(document.path) ||
        matchesPendingNoteSave(document.path, document.rawSource)
      ) {
        return;
      }

      if (
        existing.lastDiskContent !== null &&
        document.rawSource !== existing.lastDiskContent
      ) {
        // A watcher can publish bytes from before our own write. Use that
        // projection only as a hint, not as authority to interrupt the editor.
        const { path } = document;
        const baseline = existing.lastDiskContent;
        const previous = candidates.get(path);
        if (previous?.revision === revision && previous.baseline === baseline) return;
        const candidate = { revision, baseline };
        candidates.set(path, candidate);
        const expectedRoot = client.rootScopedIo ? renderedRoot ?? undefined : undefined;
        const diskRead = expectedRoot === undefined
          ? client.readFile(path)
          : client.readFile(path, expectedRoot);
        void diskRead.then((remoteRawSource) => {
          if (candidates.get(path) !== candidate || vaultScopeRef.current !== renderScope ||
              client.rootPath !== renderedRoot || !dirtyPathsRef.current[path] ||
              mutationPathsRef.current.has(path) || hasPendingNoteSave(path) ||
              saveMetaRef.current.get(path)?.isMissing ||
              saveMetaRef.current.get(path)?.lastDiskContent !== baseline ||
              remoteRawSource === baseline) return;
          const localDocument = liveDocumentsRef.current[path];
          if (!localDocument) return;
          setWriteConflict({
            expectedRawSource: baseline,
            localRawSource: localDocument.rawSource,
            path,
            remoteRawSource,
          });
        }).catch(() => {
          // The write path still checks the actual disk before saving.
          if (candidates.get(path) === candidate) candidates.delete(path);
        });
      }
    });

    const snapshotPaths = new Set(
      snapshot.entries.filter((entry) => entry.kind === "file").map((entry) => entry.path),
    );

    saveMetaRef.current.forEach((meta, path) => {
      if (snapshotPaths.has(path) || !currentDirtyPaths[path]) {
        return;
      }

      saveMetaRef.current.set(path, {
        ...meta,
        isMissing: true,
      });
    });
  }, [adoptCleanDiskDocument, client, dirtyPaths, renderedRoot, renderScope, snapshot]);

  const previousBacklinksIndexRef = useRef<Record<string, string[]>>({});
  const previousDerivedDocumentsRef = useRef<Map<string, NoteDocument>>(new Map());
  const pendingChangedDocumentsRef = useRef<Map<string, NoteDocument>>(new Map());
  const targetLookupRef = useRef<Map<string, string>>(new Map());
  const lastBacklinksRootRef = useRef<string | null>(snapshot.rootPath);

  useEffect(() => {
    if (snapshot.rootPath !== lastBacklinksRootRef.current) {
      lastBacklinksRootRef.current = snapshot.rootPath;
      if (backlinksTimerRef.current) {
        window.clearTimeout(backlinksTimerRef.current);
        backlinksTimerRef.current = null;
      }
      pendingChangedDocumentsRef.current.clear();
      previousDerivedDocumentsRef.current.clear();
    }
  }, [snapshot.rootPath]);

  useEffect(() => {
    targetLookupRef.current = buildTargetLookup(snapshot.documents);
    previousBacklinksIndexRef.current = snapshot.backlinks;

    const nextMap = new Map<string, NoteDocument>();
    snapshot.documents.forEach((d) => nextMap.set(d.path, d));
    previousDerivedDocumentsRef.current.forEach((doc, path) => {
      if (nextMap.has(path)) {
        nextMap.set(path, doc);
      }
    });
    previousDerivedDocumentsRef.current = nextMap;
  }, [snapshot.backlinks, snapshot.documents]);

  const scheduleDerivedBacklinksRefresh = useCallback(
    (changedDocument: NoteDocument) => {
      pendingChangedDocumentsRef.current.set(changedDocument.path, changedDocument);

      if (backlinksTimerRef.current) {
        window.clearTimeout(backlinksTimerRef.current);
      }

      backlinksTimerRef.current = window.setTimeout(() => {
        startTransition(() => {
          const changedDocs = Array.from(pendingChangedDocumentsRef.current.values());
          pendingChangedDocumentsRef.current.clear();

          if (changedDocs.length === 0) {
            backlinksTimerRef.current = null;
            return;
          }

          const previousDocsByPath = new Map(previousDerivedDocumentsRef.current);

          let titleOrAliasChanged = false;
          for (const changedDoc of changedDocs) {
            const baseDoc =
              previousDocsByPath.get(changedDoc.path) ??
              findDocumentByPath(snapshot.documents, changedDoc.path);
            if (
              baseDoc &&
              (baseDoc.parsed.title !== changedDoc.parsed.title ||
                JSON.stringify(baseDoc.frontmatter.aliases ?? baseDoc.frontmatter.alias) !==
                  JSON.stringify(
                    changedDoc.frontmatter.aliases ??
                      changedDoc.frontmatter.alias,
                  ))
            ) {
              titleOrAliasChanged = true;
              break;
            }
          }

          if (titleOrAliasChanged) {
            targetLookupRef.current = buildTargetLookup([
              ...mergeLiveNoteDocuments(snapshot.documents, liveDocumentsRef.current),
            ]);
          }

          const nextIndex = updateBacklinksIndex(
            previousBacklinksIndexRef.current,
            {
              allDocuments: snapshot.documents,
              changedDocuments: changedDocs,
              previousDocumentsByPath: previousDocsByPath,
              targetLookup: targetLookupRef.current,
              targetTopologyChanged: !!titleOrAliasChanged,
            },
          );

          changedDocs.forEach((doc) => {
            previousDerivedDocumentsRef.current.set(doc.path, doc);
          });

          previousBacklinksIndexRef.current = nextIndex;
          setBacklinksIndex(nextIndex);
        });
        backlinksTimerRef.current = null;
      }, DERIVED_INDEX_DEBOUNCE_MS);
    },
    [snapshot.documents],
  );

  const saveDocumentNow = useCallback(
    async (
      path: string,
      rawSource: string,
      saveType: NotesSaveType,
    ): Promise<NotesPersistenceResult> => {
      const scopeIsCurrent = () => vaultScopeRef.current === renderScope && client.rootPath === renderedRoot;
      if (!usesCurrentRoot || !scopeIsCurrent()) return { status: "missing" };
      const expectedRoot = client.rootScopedIo ? renderedRoot ?? undefined : undefined;
      const scopedWriter = {
        readFile: (target: string) => {
          if (!scopeIsCurrent()) throw new Error("VAULT_ROOT_CHANGED");
          return expectedRoot === undefined ? client.readFile(target) : client.readFile(target, expectedRoot);
        },
        writeFile: (target: string, source: string) => {
          if (!scopeIsCurrent()) throw new Error("VAULT_ROOT_CHANGED");
          return expectedRoot === undefined ? client.writeFile(target, source) : client.writeFile(target, source, expectedRoot);
        },
      };
      const saveClaim = claimSaveTarget(path);
      const meta = saveMetaRef.current.get(path);

      if (meta?.isMissing && saveType === "auto") {
        return { status: "missing" };
      }
      if (meta?.isDivergent) {
        return {
          currentRawSource: meta.lastDiskContent,
          status: "conflict",
        };
      }

      const runWrite = async (): Promise<NotesPersistenceResult> => {
        if (!scopeIsCurrent()) return { status: "missing" };
        const latestMeta = saveMetaRef.current.get(path) ?? meta;
        const baselineExpected = saveBaselineRef.current.has(path)
          ? (saveBaselineRef.current.get(path) ?? null)
          : (latestMeta?.lastDiskContent ?? rawSource);

        try {
          if (baselineExpected !== null) {
            await recordNotesHistoryVersion({
              path,
              rawSource: baselineExpected,
              vaultRoot: renderedRoot,
            }).catch(() => undefined);
          }
          const result = await saveNoteToVault(scopedWriter, {
            expectedRawSource: baselineExpected,
            path,
            rawSource,
            saveType,
          });

          if (!scopeIsCurrent()) return { status: "missing" };

          if (!scopeIsCurrent()) return { status: "missing" };

          if (result.status === "conflict") {
            if (saveType === "auto") {
              void refreshSnapshot({
                ...(client.statEntry ? { changedPaths: [path] } : {}),
                showLoading: false,
              });
              return {
                currentRawSource: result.currentRawSource,
                status: "conflict",
              };
            }

            saveMetaRef.current.set(path, {
              ...(latestMeta ?? {
                isDivergent: false,
                isMissing: false,
                lastAutoSave: null,
                lastDiskContent: baselineExpected,
                savedContent: baselineExpected,
              }),
              isDivergent: true,
            });
            setWriteConflict({
              expectedRawSource: baselineExpected,
              localRawSource: result.normalizedSource,
              path,
              remoteRawSource: result.currentRawSource,
            });
            setErrorMessage(null);
            return {
              currentRawSource: result.currentRawSource,
              status: "conflict",
            };
          }

          saveBaselineRef.current.set(path, result.normalizedSource);
          await recordNotesHistoryVersion({
            path,
            rawSource: result.normalizedSource,
            vaultRoot: renderedRoot,
          }).catch(() => undefined);
          // If a newer save or a rename has occurred for this document path,
          // the write landed on disk safely, but we must not overwrite the
          // document's active identity or revive superseded in-memory state (F3).
          if (!scopeIsCurrent() || !isCurrentSaveTarget(saveClaim)) {
            return {
              persistedSource: result.normalizedSource,
              status: "saved",
            };
          }

          saveMetaRef.current.set(path, {
            isDivergent: false,
            isMissing: false,
            lastAutoSave:
              saveType === "auto"
                ? Date.now()
                : (latestMeta?.lastAutoSave ?? null),
            lastDiskContent: result.normalizedSource,
            savedContent: result.normalizedSource,
          });

          // Cleanup also awaits disk IO. A new edit can arrive while it is
          // running, so only clear the source actually saved and re-check the
          // live buffer AFTER that await before clearing its dirty flag.
          const hasNewerSource = () => dirtyPathsRef.current[path] === true &&
            (liveDocumentsRef.current[path]?.rawSource ?? rawSource) !== rawSource;
          if (!hasNewerSource()) {
            markUpdateRestartRecoverySaved(renderedRoot, path, rawSource);
            await clearNotesRecoveryDraft(path, renderedRoot, rawSource).catch(() => undefined);
          }
          if (!scopeIsCurrent() || !isCurrentSaveTarget(saveClaim)) {
            return { persistedSource: result.normalizedSource, status: "saved" };
          }
          const hasNewerLocalSource = hasNewerSource();
          const awaiting = !hasNewerLocalSource && liveDocumentsRef.current[path]
            ? { previousSource: baselineExpected }
            : null;
          if (awaiting) awaitingSavedSnapshotRef.current.set(path, awaiting);
          dirtyPathsRef.current = { ...dirtyPathsRef.current };
          if (hasNewerLocalSource) dirtyPathsRef.current[path] = true;
          else delete dirtyPathsRef.current[path];
          setDirtyPaths({ ...dirtyPathsRef.current });

          void refreshSnapshot({
            ...(client.statEntry ? { changedPaths: [path] } : {}),
            showLoading: false,
          }).then((observed) => {
            // An external editor can restore the pre-save bytes before this
            // reread. In that case no new React snapshot may be necessary, but
            // the returned disk projection still supersedes the clean overlay.
            if (!scopeIsCurrent() || !awaiting || awaitingSavedSnapshotRef.current.get(path) !== awaiting ||
                !isCurrentSaveTarget(saveClaim) || !observed || observed.rootPath !== client.rootPath) return;
            const disk = findDocumentByPath(observed.documents, path);
            if (disk) adoptCleanDiskDocument(disk);
            else if (!dirtyPathsRef.current[path] && !observed.entries.some((entry) => entry.path === path)) {
              awaitingSavedSnapshotRef.current.delete(path);
              saveBaselineRef.current.delete(path);
              saveMetaRef.current.delete(path);
              dropCleanLiveDocument(path);
            }
          }).catch(() => {});


          return {
            persistedSource: result.normalizedSource,
            status: "saved",
          };
        } catch (error) {
          const message =
            error instanceof Error
              ? error.message
              : NOTES_UI_COPY.errors.saveNote;
          if (!scopeIsCurrent()) return { status: "missing" };
          if (saveType === "manual") {
            setErrorMessage(message);
          }
          return { message, status: "failed" };
        }
      };

      const previous =
        saveChainRef.current.get(path) ??
        Promise.resolve<NotesPersistenceResult>({
          persistedSource: rawSource,
          status: "saved",
        });
      const next = previous.then(runWrite, runWrite);
      saveChainRef.current.set(path, next);

      try {
        return await next;
      } finally {
        if (saveChainRef.current.get(path) === next) {
          saveChainRef.current.delete(path);
        }
      }
    },
    [adoptCleanDiskDocument, client, dropCleanLiveDocument, refreshSnapshot, renderedRoot, renderScope, setErrorMessage, usesCurrentRoot],
  );

  const clearPendingDerivation = useCallback((path: string) => {
    const pendingTimer = deriveTimerRef.current.get(path);

    if (!pendingTimer) {
      return;
    }

    window.clearTimeout(pendingTimer);
    deriveTimerRef.current.delete(path);
  }, []);

  const clearPendingSave = useCallback((path: string) => {
    saveChainRef.current.delete(path);
  }, []);

  const scheduleLiveDocumentDerivation = useCallback(
    (path: string, document: NoteDocument, rawSource: string) => {
      clearPendingDerivation(path);

      const timerId = window.setTimeout(() => {
        const baseDocument =
          findDocumentByPath(snapshot.documents, path) ?? document;
        const derivedDoc = createLiveNoteDocument(baseDocument, rawSource);
        const nextLiveDocuments = {
          ...liveDocumentsRef.current,
          [path]: derivedDoc,
        };

        liveDocumentsRef.current = nextLiveDocuments;

        startTransition(() => {
          setLiveDocuments(nextLiveDocuments);
        });

        scheduleDerivedBacklinksRefresh(derivedDoc);
        deriveTimerRef.current.delete(path);
      }, DERIVED_DOCUMENT_DEBOUNCE_MS);

      deriveTimerRef.current.set(path, timerId);
    },
    [clearPendingDerivation, scheduleDerivedBacklinksRefresh, snapshot.documents],
  );

  const clearLocalDocumentState = useCallback(
    (paths: string[], afterDelete = false) => {
      if (paths.length === 0) {
        return;
      }

      const pathSet = new Set(paths);
      pathSet.forEach((path) => {
        clearPendingDerivation(path);
        const recoveryTimer = recoveryCaptureTimerRef.current.get(path);
        if (recoveryTimer) window.clearTimeout(recoveryTimer);
        recoveryCaptureTimerRef.current.delete(path);
        recoveryPendingDraftRef.current.delete(path);
        pendingChangedDocumentsRef.current.delete(path);
        previousDerivedDocumentsRef.current.delete(path);
        // Do not delete an unread recovery record just because a directory
        // containing it was removed. Only clean up drafts this editor owns.
        if (!afterDelete || settledRecoveryPathsRef.current.has(path)) {
          void clearNotesRecoveryDraft(path, client.rootPath).catch(() => setErrorMessage(NOTES_UI_COPY.errors.recovery));
        }
        saveBaselineRef.current.delete(path);
        awaitingSavedSnapshotRef.current.delete(path);
        verifiedConflictCandidatesRef.current.delete(path);
        saveMetaRef.current.delete(path);
        delete dirtyPathsRef.current[path];
      });
      const nextLiveDocuments = Object.fromEntries(
        Object.entries(liveDocumentsRef.current).filter(
          ([path]) => !pathSet.has(path),
        ),
      );

      liveDocumentsRef.current = nextLiveDocuments;

      startTransition(() => {
        setLiveDocuments(nextLiveDocuments);
      });
      setDirtyPaths((current) => {
        const next = { ...current };
        pathSet.forEach((path) => {
          delete next[path];
        });
        return next;
      });
    },
    [clearPendingDerivation, client.rootPath, setErrorMessage],
  );

  const scheduleRecoveryCapture = useCallback(
    (draft: Parameters<typeof captureNotesRecoveryDraft>[0]) => {
      recoveryPendingDraftRef.current.set(draft.path, draft);
      if (recoveryCaptureTimerRef.current.has(draft.path)) {
        return;
      }

      const capturedSource = draft.rawSource;
      void captureNotesRecoveryDraft(draft).then((captured) => {
        if (captured === false) throw new Error(NOTES_UI_COPY.errors.recovery);
      }).catch(() => {
        setErrorMessage(NOTES_UI_COPY.errors.recovery);
      });
      const timerId = window.setTimeout(() => {
        recoveryCaptureTimerRef.current.delete(draft.path);
        const pendingDraft = recoveryPendingDraftRef.current.get(draft.path);
        recoveryPendingDraftRef.current.delete(draft.path);
        if (pendingDraft && pendingDraft.rawSource !== capturedSource) {
          void captureNotesRecoveryDraft(pendingDraft).then((captured) => {
            if (captured === false) throw new Error(NOTES_UI_COPY.errors.recovery);
          }).catch(() => {
            setErrorMessage(NOTES_UI_COPY.errors.recovery);
          });
        }
      }, RECOVERY_CAPTURE_WINDOW_MS);
      recoveryCaptureTimerRef.current.set(draft.path, timerId);
    },
    [setErrorMessage],
  );

  const handleDocumentChange = useCallback(
    (path: string, rawSource: string) => {
      if (!usesCurrentRoot || client.rootPath !== renderedRoot || vaultScopeRef.current !== renderScope) return;
      const currentDocument = findDocumentByPath(documents, path);
      const snapshotDocument = findDocumentByPath(snapshot.documents, path);

      if (!currentDocument) {
        return;
      }

      // This live edit takes precedence over any recovery read still in
      // flight. Leave persisted drafts intact for actual future recovery.
      settledRecoveryPathsRef.current.add(path);
      awaitingSavedSnapshotRef.current.delete(path);
      const expectedRawSource = saveBaselineRef.current.has(path)
        ? (saveBaselineRef.current.get(path) ?? null)
        : (snapshotDocument?.rawSource ?? currentDocument.rawSource);
      saveBaselineRef.current.set(path, expectedRawSource);
      saveMetaRef.current.set(path, {
        ...(saveMetaRef.current.get(path) ?? {
          isDivergent: false,
          isMissing: false,
          lastAutoSave: null,
          lastDiskContent: expectedRawSource,
          savedContent: expectedRawSource,
        }),
        savedContent: expectedRawSource,
      });

      const nextLiveDocuments = {
        ...liveDocumentsRef.current,
        [path]: createLiveNoteDraft(currentDocument, rawSource),
      };

      liveDocumentsRef.current = nextLiveDocuments;
      dirtyPathsRef.current = {
        ...dirtyPathsRef.current,
        [path]: true,
      };
      scheduleRecoveryCapture({
        baseRawSource: expectedRawSource,
        path,
        rawSource,
        vaultRoot: client.rootPath,
      });

      startTransition(() => {
        setLiveDocuments(nextLiveDocuments);
      });
      setDirtyPaths((current) => ({
        ...current,
        [path]: true,
      }));

      scheduleLiveDocumentDerivation(path, currentDocument, rawSource);
    },
    [
      client,
      renderedRoot,
      renderScope,
      usesCurrentRoot,
      documents,
      scheduleLiveDocumentDerivation,
      scheduleRecoveryCapture,
      snapshot.documents,
    ],
  );

  useEffect(() => {
    // An empty initial snapshot is not evidence that a file is missing. The
    // runtime learns the vault root before its asynchronous listing completes.
    // Classifying recovery here used to latch isMissing and disable autosave
    // even when the next snapshot contained the exact recovered file.
    if (
      snapshot.rootPath !== client.rootPath ||
      snapshot.generatedAt === new Date(0).toISOString()
    ) return;
    let cancelled = false;
    void listNotesRecoveryDrafts(client.rootPath)
      .then(async (drafts) => {
        if (cancelled || snapshot.rootPath !== client.rootPath) return;
        const loadedPaths = new Set(
          snapshot.documents.map((document) => document.path),
        );
        const entryPaths = new Set(
          snapshot.entries
            .filter((entry) => entry.kind === "file")
            .map((entry) => entry.path),
        );
        const recoveryPathsToLoad = drafts
          .map((draft) => draft.path)
          .filter(
            (path) => !settledRecoveryPathsRef.current.has(path) && entryPaths.has(path) && !loadedPaths.has(path),
          );
        const shouldPreloadRecovery =
          Boolean(ensureDocuments) && recoveryPathsToLoad.length > 0;
        const ensuredSnapshot = shouldPreloadRecovery
          ? await ensureDocuments!(recoveryPathsToLoad)
          : null;
        if (cancelled || snapshot.rootPath !== client.rootPath) return;
        if (shouldPreloadRecovery && !ensuredSnapshot) {
          return;
        }
        const availableDocuments =
          ensuredSnapshot?.documents ?? snapshot.documents;

        drafts.forEach((draft) => {
          if (settledRecoveryPathsRef.current.has(draft.path)) return;
          const diskDocument = findDocumentByPath(
            availableDocuments,
            draft.path,
          );
          // Presence comes from the listing; an unloaded/failed read is not a
          // missing file. Keep its recovery entry until a real read is ready.
          if (!diskDocument && entryPaths.has(draft.path)) return;
          if (diskDocument?.rawSource === draft.rawSource) {
            void clearNotesRecoveryDraft(draft.path, client.rootPath, draft.rawSource);
            return;
          }

          settledRecoveryPathsRef.current.add(draft.path);
          const baseRawSource =
            draft.baseRawSource === undefined
              ? (diskDocument?.rawSource ?? null)
              : draft.baseRawSource;
          const isMissing = !diskDocument;
          const isDivergent =
            !isMissing &&
            baseRawSource !== null &&
            diskDocument.rawSource !== baseRawSource;
          const recoveredDocument = diskDocument
            ? createLiveNoteDocument(diskDocument, draft.rawSource)
            : createNoteDocument({
                mtime: null,
                path: draft.path,
                rawSource: draft.rawSource,
              });
          const nextLiveDocuments = {
            ...liveDocumentsRef.current,
            [draft.path]: recoveredDocument,
          };
          liveDocumentsRef.current = nextLiveDocuments;
          saveBaselineRef.current.set(
            draft.path,
            isMissing ? null : baseRawSource,
          );
          saveMetaRef.current.set(draft.path, {
            isDivergent,
            isMissing,
            lastAutoSave: null,
            lastDiskContent: diskDocument?.rawSource ?? null,
            savedContent: baseRawSource,
          });
          dirtyPathsRef.current = {
            ...dirtyPathsRef.current,
            [draft.path]: true,
          };
          startTransition(() => {
            setLiveDocuments(nextLiveDocuments);
          });
          setDirtyPaths((current) => ({
            ...current,
            [draft.path]: true,
          }));
          setWorkspace((current) => openWorkspacePath(current, draft.path));
          scheduleLiveDocumentDerivation(
            draft.path,
            recoveredDocument,
            draft.rawSource,
          );
          if (isDivergent && diskDocument) {
            setWriteConflict((current) =>
              current ?? {
                expectedRawSource: baseRawSource,
                localRawSource: draft.rawSource,
                path: draft.path,
                remoteRawSource: diskDocument.rawSource,
              },
            );
          }
        });
      })
      .catch(() => {
        if (!cancelled) {
          setErrorMessage(NOTES_UI_COPY.errors.recovery);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    client.rootPath,
    ensureDocuments,
    scheduleLiveDocumentDerivation,
    setErrorMessage,
    setWorkspace,
    snapshot.documents,
    snapshot.entries,
    snapshot.generatedAt,
    snapshot.rootPath,
  ]);

  const persistDirtyDocument = useCallback(
    async (
      path: string,
      saveType: NotesSaveType,
    ): Promise<NotesPersistenceResult> => {
      if (hasMutationAtOrAbove(mutationPathsRef.current, path)) {
        return { message: "笔记正在进行文件操作，请稍后保存。", status: "failed" };
      }
      const document =
        liveDocumentsRef.current[path] ??
        findDocumentByPath(documentsRef.current, path);

      if (!document) {
        return { message: NOTES_UI_COPY.errors.saveNote, status: "failed" };
      }
      if (!dirtyPathsRef.current[path]) {
        return { persistedSource: document.rawSource, status: "saved" };
      }

      return saveDocumentNow(path, document.rawSource, saveType);
    },
    [saveDocumentNow],
  );

  const saveDirtyDocument = useCallback(
    async (path: string, saveType: NotesSaveType) =>
      (await persistDirtyDocument(path, saveType)).status === "saved",
    [persistDirtyDocument],
  );

  const handleSaveDocument = useCallback(
    (path: string) => persistDirtyDocument(path, "manual"),
    [persistDirtyDocument],
  );

  // A rename must share the save queue and disk baseline, rather than deleting
  // queue tracking while its writes are still running. Edits remain enabled;
  // reconciliation below carries edits made during IO to the new identity.
  const runDocumentMutation = useCallback(async (
    paths: string[], run: () => Promise<boolean>,
  ): Promise<boolean> => {
    const scopeIsCurrent = () => vaultScopeRef.current === renderScope && client.rootPath === renderedRoot;
    if (!usesCurrentRoot || !scopeIsCurrent()) return false;
    const targets = [...new Set(paths)];
    if (targets.some((path) => hasMutationAtOrAbove(mutationPathsRef.current, path))) return false;
    targets.forEach((path) => mutationPathsRef.current.add(path));
    try {
      for (const path of targets) {
        const pending = saveChainRef.current.get(path);
        const result = pending && await pending;
        if (!scopeIsCurrent()) return false;
        if (result && result.status !== "saved") {
          setErrorMessage(result.status === "failed" ? result.message : "笔记尚未保存，请检查文件后重试。");
          return false;
        }
        if (!dirtyPathsRef.current[path]) continue;
        const document = liveDocumentsRef.current[path];
        if (!document || (await saveDocumentNow(path, document.rawSource, "manual")).status !== "saved") return false;
        if (dirtyPathsRef.current[path]) {
          setErrorMessage("正文仍在编辑，已保留草稿，请停止输入后重试。");
          return false;
        }
      }
      return scopeIsCurrent() ? await run() : false;
    } finally {
      if (scopeIsCurrent()) {
        targets.forEach((path) => mutationPathsRef.current.delete(path));
        setDirtyPaths((current) => ({ ...current }));
      }
    }
  }, [client, renderedRoot, renderScope, saveDocumentNow, setErrorMessage, usesCurrentRoot]);

  // A folder deletion owns the whole subtree, including notes opened during
  // the IPC. Drain existing writes first: dropping their Promise cannot stop
  // the main process from recreating a path after it was moved to trash.
  const runDocumentDeletion = useCallback(async (
    path: string,
    kind: "directory" | "file",
    remove: () => Promise<void>,
  ): Promise<string[] | null> => {
    const affected = (candidate: string) => candidate === path ||
      (kind === "directory" && candidate.startsWith(`${path}/`));
    if (hasMutationAtOrAbove(mutationPathsRef.current, path) ||
        (kind === "directory" && [...mutationPathsRef.current].some(affected))) {
      setErrorMessage("笔记正在移动或重命名，请稍后重试。");
      return null;
    }
    const targets = kind === "file" ? [path] : [
      path,
      ...Object.keys(liveDocumentsRef.current).filter(affected),
      ...[...saveChainRef.current.keys()].filter(affected),
    ];
    if (targets.some((target) => dirtyPathsRef.current[target] &&
        (saveMetaRef.current.get(target)?.isMissing || saveMetaRef.current.get(target)?.isDivergent))) {
      setErrorMessage("文件已变化或不存在，已保留草稿。请先解决冲突，再重试删除。");
      return null;
    }
    const retained: string[] = [];
    const committed = await runDocumentMutation(targets, async () => {
      // Another document may have been edited while the last one was saving.
      if (Object.keys(dirtyPathsRef.current).some(affected)) {
        setErrorMessage("正文仍在编辑，已保留草稿，请停止输入后重试删除。");
        return false;
      }
      await remove();
      if (client.rootPath !== renderedRoot || vaultScopeRef.current !== renderScope) return false;

      trashedSinceListingRef.current.add(path);
      const clean: string[] = [];
      const known = kind === "file" ? targets :
        new Set([...targets, ...[...saveMetaRef.current.keys()].filter(affected)]);
      for (const target of known) {
        forgetSaveTarget(target);
        if (dirtyPathsRef.current[target]) {
          // The trash contains the pre-delete bytes, not what was typed while
          // it was in flight. Keep the latter open and never autosave it back.
          retained.push(target);
          const meta = saveMetaRef.current.get(target);
          if (meta) saveMetaRef.current.set(target, { ...meta, isMissing: true });
        } else {
          clean.push(target);
        }
      }
      clearLocalDocumentState(clean, true);
      return true;
    });
    return committed ? retained : null;
  }, [clearLocalDocumentState, client, renderedRoot, renderScope, runDocumentMutation, setErrorMessage]);

  const reconcileDocumentRename = useCallback(async (input: {
    path: string; nextPath: string; nextTitle?: string; preserveTitle?: boolean;
    documents: NoteDocument[];
    persistedSources: Map<string, string>;
  }) => {
    const currentDocuments = input.documents.map((doc) => liveDocumentsRef.current[doc.path] ?? doc);
    const writes = input.nextTitle !== undefined
      ? buildRenameNotePlan(currentDocuments, {
          path: input.path, nextTitle: input.nextTitle, preserveTitle: input.preserveTitle,
        }).writes
      : currentDocuments.filter((doc) => doc.path === input.path || doc.path.startsWith(`${input.path}/`))
        .map((doc) => ({ path: input.nextPath + doc.path.slice(input.path.length), rawSource: doc.rawSource }));
    const recoveryUpdates: Promise<unknown>[] = [];
    const nextLive = { ...liveDocumentsRef.current };
    const nextDirty = { ...dirtyPathsRef.current };
    for (const write of writes) {
      const oldPath = input.nextTitle !== undefined
        ? (write.path === input.nextPath ? input.path : write.path)
        : input.path + write.path.slice(input.nextPath.length);
      const oldRawSource = currentDocuments.find((doc) => doc.path === oldPath)?.rawSource;
      clearPendingDerivation(oldPath);
      const timer = recoveryCaptureTimerRef.current.get(oldPath);
      if (timer) window.clearTimeout(timer);
      recoveryCaptureTimerRef.current.delete(oldPath);
      recoveryPendingDraftRef.current.delete(oldPath);
      const baseline = input.persistedSources.get(write.path);
      if (baseline === undefined) continue;
      const currentMeta = saveMetaRef.current.get(oldPath);
      delete nextLive[oldPath];
      delete nextDirty[oldPath];
      saveBaselineRef.current.delete(oldPath);
      awaitingSavedSnapshotRef.current.delete(oldPath);
      verifiedConflictCandidatesRef.current.delete(oldPath);
      saveMetaRef.current.delete(oldPath);
      nextLive[write.path] = createNoteDocument({ path: write.path, rawSource: write.rawSource, mtime: null });
      saveBaselineRef.current.set(write.path, baseline);
      saveMetaRef.current.set(write.path, { isDivergent: false, isMissing: false,
        lastAutoSave: currentMeta?.lastAutoSave ?? null, lastDiskContent: baseline, savedContent: baseline });
      if (write.rawSource !== baseline) {
        nextDirty[write.path] = true;
        // Capture the new identity before removing the old recovery entry.
        recoveryUpdates.push(captureNotesRecoveryDraft({ path: write.path, rawSource: write.rawSource,
          baseRawSource: baseline, vaultRoot: client.rootPath }).then((captured) => {
          if (captured === false) throw new Error(NOTES_UI_COPY.errors.recovery);
          if (oldPath !== write.path) return clearNotesRecoveryDraft(oldPath, client.rootPath, oldRawSource);
        }));
      } else {
        awaitingSavedSnapshotRef.current.set(write.path, {
          previousSource: input.documents.find((doc) => doc.path === write.path)?.rawSource ?? null,
        });
        recoveryUpdates.push(clearNotesRecoveryDraft(oldPath, client.rootPath, oldRawSource));
        if (oldPath !== write.path) recoveryUpdates.push(clearNotesRecoveryDraft(write.path, client.rootPath, write.rawSource));
      }
    }
    liveDocumentsRef.current = nextLive;
    dirtyPathsRef.current = nextDirty;
    setLiveDocuments(nextLive);
    setDirtyPaths(nextDirty);
    const results = await Promise.allSettled(recoveryUpdates);
    if (results.some((result) => result.status === "rejected")) {
      setErrorMessage(NOTES_UI_COPY.errors.recovery);
      throw new Error(NOTES_UI_COPY.errors.recovery);
    }
  }, [clearPendingDerivation, client.rootPath, setErrorMessage]);

  const handleSaveActiveDocument = useCallback(async () => {
    if (!workspace.activePath) {
      return false;
    }

    return saveDirtyDocument(workspace.activePath, "manual");
  }, [saveDirtyDocument, workspace.activePath]);

  const handleSaveAllDocuments = useCallback(async () => {
    const currentDirtyPaths = dirtyPathsRef.current;
    const dirtyOpenPaths = workspace.openTabs.filter(
      (path) => currentDirtyPaths[path],
    );
    const dirtyPathsSet = new Set([
      ...dirtyOpenPaths,
      ...Object.keys(currentDirtyPaths),
    ]);
    const results = await Promise.all(
      [...dirtyPathsSet].map((path) => saveDirtyDocument(path, "manual")),
    );

    return results.every(Boolean);
  }, [saveDirtyDocument, workspace.openTabs]);

  useEffect(() => registerUpdateRestartGuard(async () => {
    // Recheck the live set after the writes: an edit typed while saving must
    // keep the update staged rather than closing the editor with unsaved bytes.
    return await handleSaveAllDocuments() && !Object.values(dirtyPathsRef.current).some(Boolean);
  }), [handleSaveAllDocuments]);

  useEffect(() => {
    const dirtyDocumentPaths = Object.keys(dirtyPaths).filter(
      (path) => dirtyPaths[path],
    );

    if (dirtyDocumentPaths.length === 0) {
      return;
    }

    const timerId = window.setTimeout(() => {
      dirtyDocumentPaths.forEach((path) => {
        const meta = saveMetaRef.current.get(path);

        if (meta?.isMissing || meta?.isDivergent) {
          return;
        }

        void saveDirtyDocument(path, "auto");
      });
    }, AUTO_SAVE_SETTLE_MS);

    return () => window.clearTimeout(timerId);
  }, [dirtyPaths, saveDirtyDocument]);

  const clearConflictState = useCallback(
    async (path: string, nextRawSource: string | null) => {
      clearPendingDerivation(path);
      clearPendingSave(path);
      saveBaselineRef.current.delete(path);
      clearLocalDocumentState([path]);
      setWriteConflict(null);

      if (nextRawSource !== null) {
        saveBaselineRef.current.set(path, nextRawSource);
        saveMetaRef.current.set(path, {
          isDivergent: false,
          isMissing: false,
          lastAutoSave: null,
          lastDiskContent: nextRawSource,
          savedContent: nextRawSource,
        });
      }

      await refreshSnapshot({
        showLoading: false,
      });
    },
    [
      clearLocalDocumentState,
      clearPendingDerivation,
      clearPendingSave,
      refreshSnapshot,
    ],
  );

  const revalidateWriteConflict = useCallback(
    async (conflict: VaultWriteConflict) => {
      const latestSnapshot = await refreshSnapshot({
        eagerPaths: [conflict.path],
        showLoading: false,
      });
      const currentDiskContent =
        latestSnapshot?.documents.find(({ path }) => path === conflict.path)
          ?.rawSource ?? null;
      const staleReason = getVaultWriteConflictStaleReason(conflict, {
        currentDiskContent,
        dirty: dirtyPathsRef.current[conflict.path] === true,
        documentPath: liveDocumentsRef.current[conflict.path]?.path ?? null,
      });

      if (!staleReason) {
        return true;
      }

      if (
        staleReason === "disk-changed" &&
        dirtyPathsRef.current[conflict.path] === true &&
        liveDocumentsRef.current[conflict.path]?.path === conflict.path
      ) {
        setWriteConflict({
          ...conflict,
          localRawSource:
            liveDocumentsRef.current[conflict.path]?.rawSource ??
            conflict.localRawSource,
          remoteRawSource: currentDiskContent,
        });
      } else {
        setWriteConflict(null);
      }
      setErrorMessage("文件状态已再次变化，已重新读取磁盘内容，请按最新状态处理冲突。");
      return false;
    },
    [refreshSnapshot, setErrorMessage],
  );

  const handleReloadWriteConflict = useCallback(async () => {
    if (!writeConflict) {
      return;
    }

    if (!(await revalidateWriteConflict(writeConflict))) {
      return;
    }

    await clearConflictState(writeConflict.path, null);
  }, [clearConflictState, revalidateWriteConflict, writeConflict]);

  const handleKeepWriteConflict = useCallback(async () => {
    if (!writeConflict) {
      return;
    }

    if (!(await revalidateWriteConflict(writeConflict))) {
      return;
    }

    saveMetaRef.current.set(writeConflict.path, {
      ...(saveMetaRef.current.get(writeConflict.path) ?? {
        isMissing: false,
        lastAutoSave: null,
        savedContent: writeConflict.expectedRawSource,
      }),
      isDivergent: true,
      isMissing: false,
      lastDiskContent: writeConflict.remoteRawSource,
    });
    saveBaselineRef.current.set(
      writeConflict.path,
      writeConflict.remoteRawSource,
    );
    setWriteConflict(null);
    setErrorMessage(null);
  }, [revalidateWriteConflict, setErrorMessage, writeConflict]);

  const handleCopyWriteConflictDiff = useCallback(async () => {
    if (!writeConflict) {
      return;
    }

    const diff = buildVaultWriteConflictDiff(writeConflict);

    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard unavailable");
      }

      await navigator.clipboard.writeText(diff);
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : NOTES_UI_COPY.errors.saveNote,
      );
    }
  }, [setErrorMessage, writeConflict]);

  return {
    activeDocument,
    backlinks,
    cancelPendingResume,
    runDocumentDeletion,
    runDocumentMutation,
    reconcileDocumentRename,
    dirtyPaths,
    documents,
    handleDocumentChange,
    handleSaveActiveDocument,
    handleSaveAllDocuments,
    handleSaveDocument,
    handleCopyWriteConflictDiff,
    handleKeepWriteConflict,
    handleReloadWriteConflict,
    searchResults,
    writeConflict,
  };
}
