"use client";

import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listNotesRecoveryDrafts } from "@/features/notes/persistence/notes-recovery-store";
import { NOTES_UI_COPY } from "@/components/notes-v2/notes-ui-copy";
import type { NotesDirectoryInfo } from "@/features/notes/note-types";
import { createBrowserVaultClient } from "@/features/notes/vault/browser-vault-client";
import { createDesktopVaultClient } from "@/platform/desktop/vault-client";
import { createVaultStore } from "@/features/notes/vault/vault-store";
import { bumpNotesMediaReloadKey } from "@/features/notes/editor/notes-media-reload";
import { buildVaultExportManifest } from "@/features/notes/vault/vault-export-manifest";
import {
  formatVaultExportValidationIssues,
  validateVaultExportManifest,
} from "@/features/notes/vault/vault-export-validation";
import type {
  VaultClient,
  VaultSnapshot,
} from "@/features/notes/vault/vault-types";
import type { SavedSentenceRecord } from "@/features/sentencebook/local-sentencebook-store";
import { getBrowserSentencebookStorage } from "@/features/sentencebook/local-sentencebook-store";
import type { SavedWordRecord } from "@/features/wordbook/local-wordbook-store";
import { getBrowserWordbookStorage } from "@/features/wordbook/local-wordbook-store";
import type { DesktopCommandRecord } from "@/platform/desktop/desktop-bridge";
import { getDesktopBridge } from "@/platform/desktop/desktop-runtime";
import { getFileExportService } from "@/platform/services";
import { createDesktopVaultService } from "@/platform/desktop/vault-service";
import { detectRuntime } from "@/platform/runtime";

type RefreshSnapshotOptions = {
  changedPaths?: readonly string[];
  structuralPaths?: readonly string[];
  expectedRoot?: string | null;
  forceReload?: boolean;
  eagerPaths?: readonly string[];
  showLoading?: boolean;
};

type IndexRebuildState = "failed" | "idle" | "rebuilding" | "succeeded";

export type NotesRuntimeClient = VaultClient &
  Partial<{
    getDirectoryInfo: () => Promise<NotesDirectoryInfo>;
    pickDirectory: () => Promise<NotesDirectoryInfo>;
    pickFile: () => Promise<{ directoryInfo: NotesDirectoryInfo; selectedFilePath: string | null }>;
  }>;

function createEmptySnapshot(rootPath: string | null): VaultSnapshot {
  return {
    backlinks: {},
    documents: [],
    entries: [],
    generatedAt: new Date(0).toISOString(),
    rootPath,
  };
}

function createDirectoryInfo(
  runtimePlatform: ReturnType<typeof detectRuntime>["platform"],
  rootPath: string | null,
): NotesDirectoryInfo {
  return {
    connectionStatus: runtimePlatform === "desktop" ? "unknown" : "configured",
    directoryName:
      runtimePlatform === "desktop"
        ? null
        : NOTES_UI_COPY.workspace.browserFallback,
    isConfigured: runtimePlatform !== "desktop",
    isSupported: true,
    vaultPath: rootPath,
  };
}

// Leave the cold root's first direct body lookup a short head start over the
// recursive names walk. Never wait indefinitely for workspace storage or a
// slow/missing note, and don't delay an explicit URL target's authoritative list.
const INITIAL_LIST_HEAD_START_MS = 240;
type StartupListing = {
  generation: number;
  root: string;
  ready: Promise<void>;
  settled: boolean;
  release: () => void;
};

export function useNotesRuntime(prioritizeLastNote = true) {
  const runtime = useMemo(() => detectRuntime(), []);
  const desktopBridge = useMemo(() => getDesktopBridge(), []);
  const desktopVaultService = useMemo(
    () => (desktopBridge ? createDesktopVaultService(desktopBridge) : null),
    [desktopBridge],
  );
  const client = useMemo<NotesRuntimeClient>(() => {
    if (runtime.isDesktopApp && desktopVaultService) {
      return createDesktopVaultClient(desktopVaultService);
    }

    return createBrowserVaultClient();
  }, [desktopVaultService, runtime.isDesktopApp]);
  const vaultStore = useMemo(() => createVaultStore(client), [client]);

  const [snapshot, setSnapshot] = useState<VaultSnapshot>(() =>
    createEmptySnapshot(client.rootPath),
  );
  const [directoryInfo, setDirectoryInfo] = useState<NotesDirectoryInfo>(() =>
    createDirectoryInfo(runtime.platform, client.rootPath),
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [indexRebuildState, setIndexRebuildState] =
    useState<IndexRebuildState>("idle");
  const [lastIndexRebuiltAt, setLastIndexRebuiltAt] = useState<string | null>(
    null,
  );
  const [isLoading, setIsLoading] = useState(true);
  const [desktopCommands, setDesktopCommands] = useState<
    DesktopCommandRecord[]
  >([]);
  const [sentences, setSentences] = useState<SavedSentenceRecord[]>([]);
  const [words, setWords] = useState<SavedWordRecord[]>([]);

  const currentRootIdRef = useRef<string>(client.rootPath ?? "vault");
  const currentGenerationRef = useRef<number>(1);
  const committedRevisionRef = useRef<number>(0);
  const activeRequestIdRef = useRef<number>(0);
  const foregroundRequestIdRef = useRef<number | null>(null);
  const isMountedRef = useRef<boolean>(true);
  const startupListingRef = useRef<StartupListing | null>(null);

  const releaseStartupListing = useCallback((root: string) => {
    const gate = startupListingRef.current;
    if (gate?.root === root && gate.generation === currentGenerationRef.current) gate.release();
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      startupListingRef.current?.release();
    };
  }, []);

  useEffect(() => {
    const nextRootId = client.rootPath ?? "vault";
    if (nextRootId !== currentRootIdRef.current) {
      currentRootIdRef.current = nextRootId;
      currentGenerationRef.current += 1;
      committedRevisionRef.current = 0;
    }
  }, [client.rootPath]);

  const refreshSnapshot = useCallback(
    async (options?: RefreshSnapshotOptions) => {
      if (options?.expectedRoot !== undefined && options.expectedRoot !== client.rootPath) return null;
      const showLoading = options?.showLoading ?? true;
      const reqId = ++activeRequestIdRef.current;
      if (showLoading) {
        foregroundRequestIdRef.current = reqId;
        setIsLoading(true);
      }

      try {
        const beforeRoot = client.rootPath;
        // A full request also reconciles a possible root switch. Read directory
        // identity before listing: racing those IPCs can publish a B label with
        // an A snapshot, or drop the only B refresh.
        const info = client.getDirectoryInfo && (!options?.changedPaths || beforeRoot === null)
          ? await client.getDirectoryInfo()
          : null;
        if (!isMountedRef.current) return null;
        if (info && info.vaultPath !== client.rootPath) return null;
        const targetRoot = client.rootPath;
        const rootId = targetRoot ?? "vault";
        if (currentRootIdRef.current !== rootId) {
          currentRootIdRef.current = rootId;
          currentGenerationRef.current += 1;
          committedRevisionRef.current = 0;
        }
        const targetGeneration = currentGenerationRef.current;
        // On initial connection the validated root can hydrate its own
        // workspace while the tree loads. Never relabel an existing tree
        // this way on a root switch.
        if (info && beforeRoot === null && committedRevisionRef.current === 0) {
          if (prioritizeLastNote && targetRoot && client.rootScopedIo && client.statEntry &&
              !startupListingRef.current) {
            const pending = Promise.withResolvers<void>();
            const release = () => {
              if (gate.settled) return;
              gate.settled = true;
              window.clearTimeout(timeout);
              pending.resolve();
            };
            const gate: StartupListing = { generation: targetGeneration, root: targetRoot, ready: pending.promise, settled: false, release };
            const timeout = window.setTimeout(release, INITIAL_LIST_HEAD_START_MS);
            startupListingRef.current = gate;
          }
          setDirectoryInfo(info);
        }
        const gate = startupListingRef.current;
        if (gate && !gate.settled && gate.root === targetRoot && gate.generation === targetGeneration) {
          await gate.ready;
          if (!isMountedRef.current || client.rootPath !== targetRoot ||
              currentGenerationRef.current !== targetGeneration) return null;
        }
        const commitSnapshot = (nextSnapshot: VaultSnapshot) => {
          if (
            !isMountedRef.current ||
            currentGenerationRef.current !== targetGeneration ||
            client.rootPath !== targetRoot ||
            currentRootIdRef.current !== rootId ||
            nextSnapshot.rootPath !== targetRoot ||
            (nextSnapshot.revision != null &&
              nextSnapshot.revision < committedRevisionRef.current)
          ) {
            return null;
          }

          if (nextSnapshot.revision === committedRevisionRef.current) {
            // Let a save caller retire its overlay even when rereading the disk
            // didn't justify publishing another React revision.
            return options?.changedPaths ? nextSnapshot : null;
          }

          if (nextSnapshot.revision != null) {
            committedRevisionRef.current = nextSnapshot.revision;
          }

          startTransition(() => {
            if (info) setDirectoryInfo(info);
            setSnapshot(nextSnapshot);
            setErrorMessage(null);
          });
          return nextSnapshot;
        };
        return commitSnapshot(await vaultStore.refresh({
          changedPaths: beforeRoot === targetRoot ? options?.changedPaths : undefined,
          structuralPaths: beforeRoot === targetRoot ? options?.structuralPaths : undefined,
          eagerPaths: beforeRoot === targetRoot ? options?.eagerPaths : undefined,
          // A full watcher signal for the previous root has no cached
          // metadata to invalidate in a different, freshly listed vault.
          forceReload: beforeRoot === targetRoot ? options?.forceReload : undefined,
          onInitialListing: commitSnapshot,
          onDeferredDocument: commitSnapshot,
        }));
      } catch (error) {
        if (isMountedRef.current && activeRequestIdRef.current === reqId) {
          setErrorMessage(
            error instanceof Error
              ? error.message
              : NOTES_UI_COPY.errors.loadVault,
          );
        }
        return null;
      } finally {
        // Watcher refreshes and background document loads use the same
        // request ordering but never own the foreground loading indicator.
        if (isMountedRef.current && foregroundRequestIdRef.current === reqId) {
          foregroundRequestIdRef.current = null;
          setIsLoading(false);
        }
      }
    },
    [client, prioritizeLastNote, vaultStore],
  );

  const ensureDocuments = useCallback(
    async (paths: readonly string[]) => {
      // Workspace tabs from a prior session can hydrate before the desktop
      // identifies its current root. A relative path isn't scoped until then.
      const targetRoot = client.rootPath;
      if (client.rootScopedIo && targetRoot === null) return null;
      const reqId = ++activeRequestIdRef.current;
      const targetGeneration = currentGenerationRef.current;
      const targetRootId = currentRootIdRef.current;

      try {
        const gate = startupListingRef.current;
        if (gate && !gate.settled && gate.root === targetRoot && gate.generation === targetGeneration) {
          await gate.ready;
          if (!isMountedRef.current || client.rootPath !== targetRoot ||
              currentGenerationRef.current !== targetGeneration) return null;
        }
        const nextSnapshot = await vaultStore.loadDocuments(paths);

        if (
          !isMountedRef.current ||
          currentGenerationRef.current !== targetGeneration ||
          currentRootIdRef.current !== targetRootId ||
          client.rootPath !== targetRoot ||
          nextSnapshot.rootPath !== targetRoot ||
          (nextSnapshot.revision != null &&
            nextSnapshot.revision <= committedRevisionRef.current)
        ) {
          return null;
        }

        if (nextSnapshot.revision != null) {
          committedRevisionRef.current = nextSnapshot.revision;
        }

        startTransition(() => {
          setSnapshot(nextSnapshot);
          setErrorMessage(null);
        });

        return nextSnapshot;
      } catch (error) {
        if (isMountedRef.current && activeRequestIdRef.current === reqId) {
          setErrorMessage(
            error instanceof Error
              ? error.message
              : NOTES_UI_COPY.errors.loadVault,
          );
        }
        return null;
      }
    },
    [client, vaultStore],
  );

  const restoreStartupDocument = useCallback(async (path: string, root: string) => {
    const generation = currentGenerationRef.current;
    if (client.rootPath !== root || currentRootIdRef.current !== root) return;
    let pendingSources: string[];
    try {
      pendingSources = (await listNotesRecoveryDrafts(root))
        .filter((draft) => draft.path === path)
        .map((draft) => draft.rawSource);
    } catch { return; }
    if (!isMountedRef.current || currentGenerationRef.current !== generation || client.rootPath !== root) return;
    // A close immediately after an atomic save can leave recovery cleanup
    // pending. Only a byte-for-byte match with the current disk body may take
    // the early path; divergent or missing files still use normal recovery.
    const next = await vaultStore.restoreColdDocument(
      path, root, (document) => pendingSources.every((source) => source === document.rawSource),
    );
    if (!isMountedRef.current || currentGenerationRef.current !== generation ||
        client.rootPath !== root || next.rootPath !== root ||
        next.revision == null || next.revision <= committedRevisionRef.current) return;
    committedRevisionRef.current = next.revision;
    setSnapshot(next);
  }, [client, vaultStore]);

  const rebuildIndex = useCallback(async () => {
    setIndexRebuildState("rebuilding");
    const reqId = ++activeRequestIdRef.current;
    const targetGeneration = currentGenerationRef.current;
    const targetRootId = currentRootIdRef.current;

    const directoryInfoPromise = client.getDirectoryInfo
      ? client.getDirectoryInfo().catch(() => null)
      : Promise.resolve(createDirectoryInfo(runtime.platform, client.rootPath));

    void directoryInfoPromise.then((info) => {
      if (!info || !isMountedRef.current) return;
      if (
        currentGenerationRef.current !== targetGeneration ||
        currentRootIdRef.current !== targetRootId
      ) {
        return;
      }
      startTransition(() => {
        setDirectoryInfo(info);
      });
    });

    try {
      const nextSnapshot = await vaultStore.rebuildIndex();
      const rebuiltAt = new Date().toISOString();

      if (
        !isMountedRef.current ||
        currentGenerationRef.current !== targetGeneration ||
        currentRootIdRef.current !== targetRootId ||
        (nextSnapshot.revision != null &&
          nextSnapshot.revision <= committedRevisionRef.current)
      ) {
        return null;
      }

      if (nextSnapshot.revision != null) {
        committedRevisionRef.current = nextSnapshot.revision;
      }

      startTransition(() => {
        setSnapshot(nextSnapshot);
        setErrorMessage(null);
        setLastIndexRebuiltAt(rebuiltAt);
        setIndexRebuildState("succeeded");
      });

      return nextSnapshot;
    } catch (error) {
      if (isMountedRef.current && activeRequestIdRef.current === reqId) {
        startTransition(() => {
          setIndexRebuildState("failed");
          setErrorMessage(
            error instanceof Error
              ? error.message
              : NOTES_UI_COPY.errors.loadVault,
          );
        });
      }
      return null;
    }
  }, [client, runtime.platform, vaultStore]);

  const indexRebuildMessage = useMemo(() => {
    if (indexRebuildState === "rebuilding") {
      return NOTES_UI_COPY.indexStatus.rebuilding;
    }

    if (indexRebuildState === "failed") {
      return NOTES_UI_COPY.indexStatus.failed;
    }

    if (indexRebuildState === "succeeded" && lastIndexRebuiltAt) {
      return `${NOTES_UI_COPY.indexStatus.rebuiltPrefix} ${new Date(
        lastIndexRebuiltAt,
      ).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      })}`;
    }

    return null;
  }, [indexRebuildState, lastIndexRebuiltAt]);

  useEffect(() => {
    void refreshSnapshot();

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const pendingPaths = new Set<string>();
    const structuralPaths = new Set<string>();
    let fullRefresh = false;
    let pendingRoot: string | null = null;
    let directoryMetadataChanged = false;

    const unsubscribe = vaultStore.subscribeToExternalChanges((change) => {
      if (!debounceTimer) pendingRoot = client.rootPath;
      else if (client.rootPath !== pendingRoot) fullRefresh = true;
      if (!change || change.full) fullRefresh = true;
      directoryMetadataChanged ||= change?.directoryMetadataChanged === true;
      change?.structuralPaths?.forEach((path) => structuralPaths.add(path));
      change?.paths.forEach((path) => pendingPaths.add(path));
      if (debounceTimer) return;
      // Native fs.watch signals are already batched. Don't debounce desktop twice.
      debounceTimer = setTimeout(async () => {
        debounceTimer = null;
        const rootChanged = client.rootPath !== pendingRoot;
        const paths = rootChanged ? [] : [...pendingPaths];
        const full = fullRefresh || rootChanged;
        const metadataChanged = directoryMetadataChanged;
        const exact = [...structuralPaths];
        structuralPaths.clear();
        pendingPaths.clear();
        fullRefresh = false;
        directoryMetadataChanged = false;
        if (metadataChanged && !full && !paths.length) {
          bumpNotesMediaReloadKey();
          return;
        }
        const result = await refreshSnapshot({
          ...(full ? { eagerPaths: paths, forceReload: !!client.statEntry } : { changedPaths: paths, structuralPaths: exact }),
          showLoading: false,
        });
        if (metadataChanged || result || (!full && paths.length > 0)) bumpNotesMediaReloadKey();
      }, client.rootScopedIo ? 0 : 75);
    });

    return () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      unsubscribe();
    };
  }, [client, refreshSnapshot, vaultStore]);

  useEffect(() => {
    const sentencebook = getBrowserSentencebookStorage();
    const wordbook = getBrowserWordbookStorage();

    void sentencebook?.listSentences().then((records) => setSentences(records));
    void wordbook?.listWords().then((records) => setWords(records));
  }, []);

  const refreshDesktopCommands = useCallback(async () => {
    if (!desktopBridge) {
      setDesktopCommands([]);
      return;
    }

    try {
      setDesktopCommands(await desktopBridge.commands.list());
    } catch {
      setDesktopCommands([]);
    }
  }, [desktopBridge]);

  const handleExportVault = useCallback(async () => {
    try {
      const exportSnapshot = await vaultStore.rebuildIndex();
      const manifest = buildVaultExportManifest(exportSnapshot, {
        sentences,
        words,
      });
      startTransition(() => {
        setSnapshot(exportSnapshot);
      });
      const validation = validateVaultExportManifest(manifest);

      if (!validation.valid) {
        throw new Error(formatVaultExportValidationIssues(validation.issues));
      }

      const exportService = getFileExportService();

      if ("exportVaultFolder" in exportService) {
        await exportService.exportVaultFolder("shadowing-vault-export", manifest);
        return;
      }

      await exportService.exportJson("shadowing-vault-manifest.json", manifest);
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : NOTES_UI_COPY.errors.exportVault,
      );
    }
  }, [sentences, setErrorMessage, vaultStore, words]);

  useEffect(() => {
    void refreshDesktopCommands();
  }, [refreshDesktopCommands]);

  return {
    client,
    desktopBridge,
    desktopCommands,
    directoryInfo,
    errorMessage,
    ensureDocuments,
    handleExportVault,
    indexRebuildMessage,
    isLoading,
    isRebuildingIndex: indexRebuildState === "rebuilding",
    rebuildIndex,
    refreshDesktopCommands,
    refreshSnapshot,
    restoreStartupDocument,
    releaseStartupListing,
    runtime,
    sentences,
    setDirectoryInfo,
    setErrorMessage,
    snapshot,
    vaultStore,
    words,
  };
}
