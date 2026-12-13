import { buildBacklinksIndex, hasSameBacklinkInputs } from "@/features/notes/documents/backlinks";
import {
  getParsedDocumentCount,
  loadNoteDocument,
  resetParsedDocumentCount,
} from "@/features/notes/documents/document-repository";
import type { NoteDocument } from "@/features/notes/documents/document-types";
import { searchDocuments } from "@/features/notes/documents/document-search";
import { getFormatDescriptor } from "@/features/notes/formats/format-registry";
import {
  VAULT_READ_CONCURRENCY,
  mapWithConcurrency,
} from "@/features/notes/vault/map-with-concurrency";
import { insertVaultEntries, sortVaultEntries } from "@/features/notes/vault/vault-entry-sort";
import {
  getVaultParentPath,
  isHiddenVaultPath,
  normalizeVaultPath,
} from "@/features/notes/vault/vault-path";
import type {
  VaultClient,
  VaultEntry,
  VaultSnapshot,
  VaultSnapshotEnvelope,
} from "@/features/notes/vault/vault-types";

const UNLISTED_AT = new Date(0).toISOString();

export type VaultStoreOptions = {
  generation?: number;
  rootId?: string;
};

export type VaultRefreshOptions = {
  eagerPaths?: readonly string[];
  changedPaths?: readonly string[];
  structuralPaths?: readonly string[];
  loadAll?: boolean;
  forceReload?: boolean;
  onInitialListing?: (snapshot: VaultSnapshot) => void;
  onDeferredDocument?: (snapshot: VaultSnapshot) => void;
};

export type VaultStoreDebugStats = {
  listEntriesCalls: number;
  readFileCalls: number;
  parsedDocumentCount: number;
  executedRefreshCount: number;
  coalescedRefreshCount: number;
  reusedDocumentCount: number;
  backlinkDocumentVisits: number;
};

type CachedVaultDocument = {
  document: NoteDocument;
  mtime: string | null;
  size: number | null;
};

type Deferred<T> = {
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

type PendingRefreshRequest = {
  eagerPaths: Set<string>;
  changedPaths: Set<string> | null;
  structuralPaths: Set<string>;
  loadAll: boolean;
  forceReload: boolean;
  initialListingObservers: NonNullable<VaultRefreshOptions["onInitialListing"]>[];
  deferredDocumentObservers: NonNullable<VaultRefreshOptions["onDeferredDocument"]>[];
  deferreds: Deferred<VaultSnapshot>[];
};

type PendingLoadRequest = {
  paths: Set<string>;
  deferreds: Deferred<VaultSnapshot>[];
};

function isEditableFile(entry: VaultEntry) {
  return entry.kind === "file" && getFormatDescriptor(entry.path).canEdit;
}

function chooseInitialPath(entries: VaultEntry[]) {
  const editableEntries = entries.filter(isEditableFile);

  return (
    editableEntries.find(
      (entry) => getFormatDescriptor(entry.path).id === "markdown",
    )?.path ??
    editableEntries.find(
      (entry) => getFormatDescriptor(entry.path).id !== "unknown-text",
    )?.path ??
    editableEntries[0]?.path ??
    null
  );
}

function areBacklinksEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function createVaultStore(
  client: VaultClient,
  storeOptions?: VaultStoreOptions,
) {
  let rootId = storeOptions?.rootId ?? client.rootPath ?? "vault";
  let generation = storeOptions?.generation ?? 1;
  let revision = 0;

  let snapshot: VaultSnapshot = {
    backlinks: {},
    documents: [],
    entries: [],
    generatedAt: UNLISTED_AT,
    generation,
    revision: 0,
    rootId,
    rootPath: client.rootPath,
  };

  const documentCache = new Map<string, CachedVaultDocument>();
  const entryPositions = new Map<string, number>();
  const documentPositions = new Map<string, number>();
  let fullyIndexed = false;
  let coldRestoreRequest = 0;
  let deferredRead: {
    generation: number;
    path: string;
    root: string;
    completion: Promise<VaultSnapshot>;
  } | null = null;

  let isExecuting = false;
  let pendingRefresh: PendingRefreshRequest | null = null;
  let pendingLoad: PendingLoadRequest | null = null;

  let stats: VaultStoreDebugStats = {
    backlinkDocumentVisits: 0,
    coalescedRefreshCount: 0,
    executedRefreshCount: 0,
    listEntriesCalls: 0,
    parsedDocumentCount: 0,
    readFileCalls: 0,
    reusedDocumentCount: 0,
  };

  function getDebugStats(): VaultStoreDebugStats {
    return {
      ...stats,
      parsedDocumentCount: getParsedDocumentCount(),
    };
  }

  function resetDebugStats(): void {
    stats = {
      backlinkDocumentVisits: 0,
      coalescedRefreshCount: 0,
      executedRefreshCount: 0,
      listEntriesCalls: 0,
      parsedDocumentCount: 0,
      readFileCalls: 0,
      reusedDocumentCount: 0,
    };
    resetParsedDocumentCount();
  }

  function syncRoot() {
    if (snapshot.rootPath === client.rootPath) return;
    documentCache.clear();
    entryPositions.clear();
    documentPositions.clear();
    fullyIndexed = false;
    deferredRead = null;
    generation += 1;
    rootId = client.rootPath ?? "vault";
    snapshot = {
      backlinks: {}, documents: [], entries: [],
      generatedAt: UNLISTED_AT,
      generation, revision, rootId, rootPath: client.rootPath,
    };
  }

  function requireSameRoot(expectedRoot: string | null) {
    if (expectedRoot !== client.rootPath) throw new Error("Vault root changed during refresh.");
  }

  function publish(entries: VaultEntry[]) {
    revision += 1;
    const documents: NoteDocument[] = [];
    let backlinksNeedRebuild = false;
    entryPositions.clear();
    documentPositions.clear();
    for (const [index, entry] of entries.entries()) {
      entryPositions.set(entry.path, index);
      const document = documentCache.get(entry.path)?.document;
      if (!document) continue;

      // Lookup collisions are resolved by first match, so preserve document order
      // as well as the inputs of each changed Markdown document.
      if (!backlinksNeedRebuild) {
        const previous = snapshot.documents[documents.length];
        if (previous !== document && (
          previous?.path !== document.path ||
          previous.formatId !== document.formatId ||
          (document.formatId === "markdown" && !hasSameBacklinkInputs(previous, document))
        )) {
          backlinksNeedRebuild = true;
        }
      }
      documentPositions.set(entry.path, documents.length);
      documents.push(document);
    }

    let backlinks = snapshot.backlinks;
    if (backlinksNeedRebuild || documents.length !== snapshot.documents.length) {
      const markdownDocs = documents.filter((doc) => doc.formatId === "markdown");
      stats.backlinkDocumentVisits += markdownDocs.length * 2;
      backlinks = buildBacklinksIndex(markdownDocs);
    }

    let anyDocumentChanged = false;
    const nextDocuments = documents.map((document) => {
      const nextDocBacklinks = backlinks[document.path] ?? [];
      const currentDocBacklinks = document.parsed.backlinks ?? [];

      if (areBacklinksEqual(currentDocBacklinks, nextDocBacklinks)) {
        return document;
      }

      anyDocumentChanged = true;
      const updatedDocument: NoteDocument = {
        ...document,
        parsed: {
          ...document.parsed,
          backlinks: nextDocBacklinks,
        },
      };

      const cached = documentCache.get(document.path);
      if (cached) {
        cached.document = updatedDocument;
      }

      return updatedDocument;
    });

    const documentsReferenceUnchanged =
      !anyDocumentChanged &&
      snapshot.documents.length === nextDocuments.length &&
      snapshot.documents.every((doc, i) => doc === nextDocuments[i]);

    snapshot = {
      backlinks,
      documents: documentsReferenceUnchanged ? snapshot.documents : nextDocuments,
      entries,
      generatedAt: new Date().toISOString(),
      generation,
      revision,
      rootId,
      rootPath: client.rootPath,
    };

    return snapshot;
  }

  async function loadEntry(
    entry: VaultEntry,
    expectedRoot: string | null,
    reuseParsed: boolean,
  ) {
    const readClient = client.rootScopedIo && expectedRoot !== null ? {
      readFile: (path: string) => client.readFile(path, expectedRoot),
    } : client;
    // Cold listings omit metadata; fill it in only for text we actually read.
    if (!reuseParsed && client.rootScopedIo && client.statEntry && expectedRoot !== null &&
        entry.mtime === null && entry.size === null) {
      const metadata = await client.statEntry(entry.path, expectedRoot).catch(() => null);
      if (metadata?.path === entry.path && metadata.kind === "file") entry = metadata;
    }
    stats.readFileCalls += 1;
    const document = await loadNoteDocument(readClient, entry, reuseParsed ? documentCache.get(entry.path)?.document : undefined);
    return { document, entry };
  }

  function storeLoadedEntry({ document, entry }: Awaited<ReturnType<typeof loadEntry>>) {
    if (document) {
      documentCache.set(entry.path, { document, mtime: entry.mtime, size: entry.size });
    } else {
      documentCache.delete(entry.path);
    }
  }

  async function readEntries(
    entries: VaultEntry[],
    pathsToRead: Set<string>,
    reuseParsed = false,
  ) {
    const expectedRoot = client.rootPath;
    const entriesToRead = entries.filter(
      (entry) => isEditableFile(entry) && pathsToRead.has(entry.path),
    );
    const loaded = await mapWithConcurrency(
      entriesToRead,
      VAULT_READ_CONCURRENCY,
      (entry) => loadEntry(entry, expectedRoot, reuseParsed),
    );
    requireSameRoot(expectedRoot);
    loaded.forEach(storeLoadedEntry);
  }

  function deferFirstDocument(entry: VaultEntry, root: string, options: VaultRefreshOptions) {
    const epoch = generation;
    const isCurrent = () => deferredRead?.completion === completion &&
      generation === epoch && client.rootPath === root && snapshot.rootPath === root;
    const completion = Promise.resolve().then(async () => {
      if (!isCurrent()) return snapshot;
      try {
        const loaded = await loadEntry(entry, root, false);
        if (!isCurrent()) return snapshot;
        storeLoadedEntry(loaded);
        updateWarmCoverage();
        const next = publish(snapshot.entries);
        options.onDeferredDocument?.(next);
        return next;
      } catch (error) {
        if (isCurrent()) throw error;
        return snapshot;
      }
    }).finally(() => {
      if (deferredRead?.completion === completion) deferredRead = null;
    });
    // Automatic prefetch has no editor requesting errors. A user who has
    // explicitly opened the same note joins this promise and sees its error.
    void completion.catch(() => {});
    deferredRead = { path: entry.path, root, generation: epoch, completion };
  }

  // File-only fast path: a create, delete, directory mutation, unknown
  // notification, or stale root cannot be described by replacing these rows.
  async function refreshChangedEntries(paths: readonly string[]): Promise<VaultSnapshot | null> {
    const statEntry = client.statEntry;
    if (!statEntry || snapshot.generatedAt === UNLISTED_AT) return null;
    const expectedRoot = snapshot.rootPath;
    const changed = new Set(paths.map(normalizeVaultPath).filter((path) => !isHiddenVaultPath(path)));
    if (!changed.size) return snapshot;
    if (deferredRead && changed.has(deferredRead.path)) deferredRead = null;

    const requests: VaultEntry[] = [];
    for (const path of changed) {
      const index = entryPositions.get(path);
      const entry = index === undefined ? undefined : snapshot.entries[index];
      if (entry?.kind !== "file") return null;
      requests.push(entry);
    }

    const latest = await mapWithConcurrency(requests, VAULT_READ_CONCURRENCY, async (entry) => {
      try {
        return client.rootScopedIo && expectedRoot !== null
          ? await statEntry(entry.path, expectedRoot)
          : await statEntry(entry.path);
      } catch {
        return null;
      }
    });
    requireSameRoot(expectedRoot);
    const updates = new Map<string, VaultEntry>();
    for (let i = 0; i < latest.length; i++) {
      const entry = latest[i];
      if (!entry || entry.kind !== "file" || entry.path !== requests[i].path) return null;
      updates.set(entry.path, entry);
    }

    // Always reread a signaled, cached path, even if its mtime/size did not change.
    // Preserve the lazy loading of unvisited notes.
    const loaded = new Set([...updates.keys()].filter((path) => documentCache.has(path)));
    await readEntries([...updates.values()], loaded, true);
    if ([...loaded].some((path) => !documentCache.has(path))) return null;

    let entries = snapshot.entries;
    for (const old of requests) {
      const next = updates.get(old.path)!;
      if (old.mtime === next.mtime && old.size === next.size && old.name === next.name) continue;
      if (entries === snapshot.entries) entries = entries.slice();
      entries[entryPositions.get(old.path)!] = next;
    }

    let documents = snapshot.documents;
    for (const path of loaded) {
      const index = documentPositions.get(path);
      const cached = documentCache.get(path)!;
      if (index === undefined) return publish(entries);
      const before = snapshot.documents[index];
      const next = cached.document;
      if (before === next) continue;
      // Alias, title or link changes can affect other notes. Keep the ordered
      // whole-graph rebuild in memory, without walking disk.
      if (next.formatId === "markdown" && !hasSameBacklinkInputs(before, next)) return publish(entries);
      const backlinks = snapshot.backlinks[path] ?? [];
      if (!areBacklinksEqual(next.parsed.backlinks ?? [], backlinks)) {
        cached.document = { ...next, parsed: { ...next.parsed, backlinks } };
      }
      if (documents === snapshot.documents) documents = documents.slice();
      documents[index] = cached.document;
    }

    if (entries === snapshot.entries && documents === snapshot.documents) return snapshot;
    snapshot = { ...snapshot, entries, documents, generatedAt: new Date().toISOString(), revision: ++revision };
    return snapshot;
  }

  // Reconcile confirmed local create/trash operations inside the ordinary
  // refresh queue. Unclassified changes still go through the authoritative
  // listing rather than treating an externally renamed directory as empty.
  async function refreshStructuralEntries(
    paths: readonly string[],
    exactPaths: readonly string[],
    eagerPaths: readonly string[],
  ): Promise<VaultSnapshot | null> {
    const statEntry = client.statEntry;
    if (!statEntry || snapshot.generatedAt === UNLISTED_AT) return null;
    const root = snapshot.rootPath;
    const exact = new Set(exactPaths.map(normalizeVaultPath));
    const changed = [...new Set(paths.map(normalizeVaultPath))].filter((path) => !isHiddenVaultPath(path));
    const eager = new Set(eagerPaths.map(normalizeVaultPath));
    const fetched = await mapWithConcurrency(changed, VAULT_READ_CONCURRENCY, async (path) => ({
      path,
      entry: exact.has(path)
        ? await statEntry(path, client.rootScopedIo ? root ?? undefined : undefined, true)
        : await statEntry(path, client.rootScopedIo ? root ?? undefined : undefined),
    })).catch(() => null);
    requireSameRoot(root);
    if (!fetched) return null;

    const lookup = (path: string) => {
      const index = entryPositions.get(path);
      return index === undefined ? undefined : snapshot.entries[index];
    };
    const changes = new Map<string, VaultEntry | null>();
    const probeChildren = new Map<string, readonly string[]>();
    for (const { path, entry } of fetched) {
      const previous = lookup(path);
      if (entry && entry.path !== path) return null;
      if (!exact.has(path) && (!entry || entry.kind !== "file" || previous?.kind !== "file")) return null;
      if (previous && entry && previous.kind !== entry.kind) return null;
      if (entry?.directoryChildren === null) return null;
      if (entry?.directoryChildren) probeChildren.set(path, entry.directoryChildren);
      if (entry) {
        const { directoryChildren, ...record } = entry;
        changes.set(path, directoryChildren === undefined ? entry : record);
      } else changes.set(path, null);
    }
    const removed = new Set(fetched.filter(({ entry }) => !entry).map(({ path }) => path));
    // Deleting one ordinary file cannot remove descendants. A directory
    // boundary must include the slash ("notes" must never match "notes2").
    const removedPrefixes = [...removed].filter((path) => lookup(path)?.kind !== "file").map((path) => path + "/");
    const removedAncestor = (path: string) => {
      if (!removedPrefixes.length) return false;
      if (removedPrefixes.length <= 16) return removedPrefixes.some((prefix) => path.startsWith(prefix));
      for (let parent = getVaultParentPath(path); parent; parent = getVaultParentPath(parent)) {
        if (removed.has(parent)) return true;
      }
      return false;
    };
    const resultingEntry = (path: string) =>
      removedAncestor(path) ? undefined : changes.has(path) ? changes.get(path) ?? undefined : lookup(path);
    for (const { path, entry } of fetched) {
      const parent = getVaultParentPath(path);
      if (entry && parent && resultingEntry(parent)?.kind !== "directory") return null;
    }
    for (const [path, children] of probeChildren) {
      // The stat is bounded to one level and new ancestors can only claim
      // exact additions in the batch. An external unsignaled child requires
      // reconciliation, not silently replacing the subtree with an empty one.
      const observed = new Set(children.map((child) => normalizeVaultPath(`${path}/${child}`)));
      if ([...observed].some((child) => !resultingEntry(child))) return null;
      const prefix = path + "/";
      for (const previous of snapshot.entries) {
        if (previous.path.startsWith(prefix) && getVaultParentPath(previous.path) === path &&
            resultingEntry(previous.path) && !observed.has(previous.path)) return null;
      }
      for (const [changedPath, entry] of changes) {
        if (entry && getVaultParentPath(changedPath) === path &&
            resultingEntry(changedPath) && !observed.has(changedPath)) return null;
      }
    }
    for (const path of eager) {
      if (!resultingEntry(path)) return null;
    }
    // The speculative cold read must not repopulate a trashed prefix.
    if (deferredRead && (changes.has(deferredRead.path) || removedAncestor(deferredRead.path))) deferredRead = null;
    const toRead = [...new Set([...changed, ...eager])].flatMap((path) => {
      const entry = resultingEntry(path);
      return entry && isEditableFile(entry) && (eager.has(path) || documentCache.has(path)) ? [entry] : [];
    });
    const loaded = await mapWithConcurrency(toRead, VAULT_READ_CONCURRENCY,
      (entry) => loadEntry(entry, root, true));
    requireSameRoot(root);
    if (loaded.some(({ document }) => !document)) return null;

    const changedShape = fetched.some(({ path, entry }) => Boolean(entry) !== Boolean(lookup(path)));
    const sameDocuments = loaded.every(({ entry, document }) => documentCache.get(entry.path)?.document === document);
    if (!changedShape && sameDocuments && fetched.every(({ path, entry }) => {
      const old = lookup(path);
      return !old || (entry?.mtime === old.mtime && entry.size === old.size && entry.name === old.name);
    })) return snapshot;

    if (removed.size) {
      for (const path of documentCache.keys()) {
        if (removed.has(path) || removedAncestor(path)) documentCache.delete(path);
      }
    }
    loaded.forEach(storeLoadedEntry);
    // Unchanged rows are already sorted. Avoid splitting every path and
    // sorting the entire Vault on every single-file create or trash.
    const additions: VaultEntry[] = [];
    let entries = snapshot.entries.slice();
    for (const [path, entry] of changes) {
      if (!entry) continue;
      const index = entryPositions.get(path);
      if (index === undefined) additions.push(entry);
      else entries[index] = entry;
    }
    if (removed.size) entries = entries.filter(({ path }) => !removed.has(path) && !removedAncestor(path));
    if (additions.length) entries = insertVaultEntries(entries, additions);
    fullyIndexed = entries.every((entry) => !isEditableFile(entry) || documentCache.has(entry.path));
    return publish(entries);
  }

  // An external add may be the only half of a rename reported by fs.watch.
  // Keep an authoritative names walk in that case, but a cold 10k tree
  // doesn't need 10k stat calls. Re-check *all* previously known metadata,
  // hydrated notes, and named paths. Manual refresh and full rebuild keep
  // their complete metadata; never trust a partial probe on error.
  async function listAfterWatch(root: string, options: VaultRefreshOptions): Promise<VaultEntry[] | null> {
    const statEntry = client.statEntry;
    if (!statEntry || !options.changedPaths?.length || options.forceReload || options.loadAll ||
        snapshot.entries.length < 512 || documentCache.size > 64) return null;
    const check = new Set([...documentCache.keys(), ...options.changedPaths.map(normalizeVaultPath),
      ...(options.eagerPaths ?? []).map(normalizeVaultPath)]);
    for (const entry of snapshot.entries) {
      if (entry.kind === "file" && (entry.size !== null || entry.mtime !== null)) check.add(entry.path);
      if (check.size > 64) return null;
    }

    const listing = await client.listEntries(root, "names-only");
    requireSameRoot(root);
    const probes = listing.filter((entry) => check.has(entry.path) && entry.kind === "file");
    const facts = await mapWithConcurrency(probes, VAULT_READ_CONCURRENCY,
      (entry) => statEntry(entry.path, root)).catch(() => null);
    requireSameRoot(root);
    if (!facts || facts.some((entry, i) => entry?.kind !== "file" || entry.path !== probes[i].path)) {
      stats.listEntriesCalls += 1; // the caller will request a complete listing
      return null;
    }
    const metadata = new Map(facts.map((entry) => [entry!.path, entry!]));
    return listing.map((entry) => metadata.get(entry.path) ?? entry);
  }

  async function performRefresh(options: VaultRefreshOptions = {}): Promise<VaultSnapshot> {
    syncRoot();
    if (options.changedPaths && options.structuralPaths?.length && !options.loadAll && !options.forceReload) {
      const incremental = await refreshStructuralEntries(options.changedPaths, options.structuralPaths, options.eagerPaths ?? []);
      if (incremental) return incremental;
    } else if (options.changedPaths && !options.loadAll && !options.forceReload && !options.eagerPaths?.length) {
      const incremental = await refreshChangedEntries(options.changedPaths);
      if (incremental) return incremental;
    }
    // A complete listing may remove or replace the speculative note without
    // a named event. Only its old owner can retire a live speculative result.
    deferredRead = null;
    stats.listEntriesCalls += 1;
    stats.executedRefreshCount += 1;

    const expectedRoot = client.rootPath;
    // No cached metadata exists for a fresh root. Loading formats, recovery,
    // and file actions only need its authoritative names/paths. Explicit
    // refresh/rebuilds and warm listings still request complete metadata.
    const initialDesktopListing = client.rootScopedIo && expectedRoot !== null &&
      snapshot.generatedAt === UNLISTED_AT && !options.loadAll;
    const namesOnly = initialDesktopListing && client.statEntry && !options.forceReload;
    const watchListing = options.changedPaths?.length && client.rootScopedIo && expectedRoot !== null && !initialDesktopListing
      ? await listAfterWatch(expectedRoot, options) : null;
    const rawEntries = watchListing ?? (client.rootScopedIo && expectedRoot === null
      ? []
      : namesOnly
        ? await client.listEntries(expectedRoot, "names-only")
        : await client.listEntries(client.rootScopedIo ? expectedRoot ?? undefined : undefined));
    // During initial startup the directory-info request may resolve in parallel.
    if (expectedRoot !== null) requireSameRoot(expectedRoot);
    syncRoot();
    const entries = sortVaultEntries(
      rawEntries.filter((entry) => !isHiddenVaultPath(entry.path)),
    );
    const editablePaths = new Set(
      entries.filter(isEditableFile).map((entry) => entry.path),
    );

    documentCache.forEach((_cached, path) => {
      if (!editablePaths.has(path)) {
        documentCache.delete(path);
      }
    });

    const eagerSet = new Set([...(options.eagerPaths ?? []), ...(options.changedPaths ?? [])].map(normalizeVaultPath));

    const targetPaths = options.loadAll
      ? editablePaths
      : new Set([
          ...documentCache.keys(),
          ...eagerSet,
        ]);

    const autoPath = !options.loadAll && targetPaths.size === 0
      ? chooseInitialPath(entries)
      : null;
    if (autoPath) targetPaths.add(autoPath);

    const pathsToRead = new Set<string>();

    for (const entry of entries) {
      if (!targetPaths.has(entry.path) || !isEditableFile(entry)) {
        continue;
      }

      if (options.forceReload || eagerSet.has(entry.path)) {
        pathsToRead.add(entry.path);
        continue;
      }

      const cached = documentCache.get(entry.path);
      if (!cached) {
        pathsToRead.add(entry.path);
        continue;
      }

      if (entry.mtime === null || cached.mtime === null) {
        pathsToRead.add(entry.path);
        continue;
      }

      if (cached.mtime === entry.mtime && cached.size === entry.size) {
        stats.reusedDocumentCount += 1;
        continue;
      }

      pathsToRead.add(entry.path);
    }

    if (pathsToRead.size > 0) {
      if (client.rootScopedIo && expectedRoot !== null &&
          (initialDesktopListing || autoPath) && pathsToRead.size === 1 &&
          (options.onInitialListing || options.onDeferredDocument)) {
        // Names are authoritative now; an opportunistic first body is not a
        // directory transaction. Don't keep later opens or a root switch
        // behind one slow provider. Full rebuilds and warm refreshes of cached
        // content still use the ordinary serialized path.
        const listing = publish(entries);
        const entry = entries.find((entry) => pathsToRead.has(entry.path))!;
        deferFirstDocument(entry, expectedRoot, options);
        options.onInitialListing?.(listing);
        return listing;
      }
      if (initialDesktopListing && options.onInitialListing) {
        options.onInitialListing(publish(entries));
      }
      await readEntries(entries, pathsToRead);
    }

    const isCovered =
      editablePaths.size > 0 &&
      Array.from(editablePaths).every((p) => documentCache.has(p));
    fullyIndexed = options.loadAll === true || isCovered;
    return publish(entries);
  }

  function updateWarmCoverage() {
    if (!fullyIndexed) fullyIndexed = snapshot.entries.every((entry) =>
      !isEditableFile(entry) || documentCache.has(entry.path),
    );
  }

  async function triggerDrain(): Promise<void> {
    if (isExecuting) return;
    if (pendingRefresh === null && pendingLoad === null) return;

    isExecuting = true;
    try {
      while (pendingRefresh !== null || pendingLoad !== null) {
        if (pendingRefresh !== null) {
          const req = pendingRefresh;
          pendingRefresh = null;

          // If there were pending loads, merge their paths into eagerPaths
          if (pendingLoad !== null) {
            const cachedRootMatches = snapshot.rootPath === client.rootPath;
            pendingLoad.paths.forEach((p) => {
              if (!cachedRootMatches || !documentCache.has(p)) req.eagerPaths.add(p);
            });
            const loadDeferreds = pendingLoad.deferreds;
            pendingLoad = null;
            req.deferreds.push(...loadDeferreds);
          }

          try {
            const result = await performRefresh({
              changedPaths: req.changedPaths === null ? undefined : [...req.changedPaths],
              eagerPaths: Array.from(req.eagerPaths),
              structuralPaths: [...req.structuralPaths],
              forceReload: req.forceReload,
              loadAll: req.loadAll,
              onInitialListing: req.initialListingObservers.length
                ? (listing) => req.initialListingObservers.forEach((observe) => observe(listing))
                : undefined,
              onDeferredDocument: req.deferredDocumentObservers.length
                ? (next) => req.deferredDocumentObservers.forEach((observe) => observe(next))
                : undefined,
            });
            req.deferreds.forEach((d) => d.resolve(result));
          } catch (error) {
            req.deferreds.forEach((d) => d.reject(error));
          }
        } else if (pendingLoad !== null) {
          const req = pendingLoad;
          pendingLoad = null;

          try {
            syncRoot();
            if (snapshot.generatedAt === UNLISTED_AT) {
              const result = await performRefresh({ eagerPaths: [...req.paths] });
              req.deferreds.forEach((d) => d.resolve(result));
              continue;
            }
            const missingPaths = Array.from(req.paths).filter(
              (path) => !documentCache.has(path),
            );
            if (missingPaths.length > 0) {
              await readEntries(snapshot.entries, new Set(missingPaths));
              updateWarmCoverage();
            }
            const result = missingPaths.length > 0 ? publish(snapshot.entries) : snapshot;
            req.deferreds.forEach((d) => d.resolve(result));
          } catch (error) {
            req.deferreds.forEach((d) => d.reject(error));
          }
        }
      }
    } finally {
      isExecuting = false;
      if (pendingRefresh !== null || pendingLoad !== null) {
        triggerDrain().catch(() => {});
      }
    }
  }

  function scheduleRefresh(options: VaultRefreshOptions = {}): Promise<VaultSnapshot> {
    if (isExecuting) {
      stats.coalescedRefreshCount += 1;

      if (pendingRefresh === null) {
        pendingRefresh = {
          deferreds: [],
          changedPaths: options.changedPaths === undefined ? null : new Set(options.changedPaths),
          eagerPaths: new Set((options.eagerPaths ?? []).map(normalizeVaultPath)),
          structuralPaths: new Set(options.structuralPaths),
          forceReload: !!options.forceReload,
          loadAll: !!options.loadAll,
          initialListingObservers: options.onInitialListing ? [options.onInitialListing] : [],
          deferredDocumentObservers: options.onDeferredDocument ? [options.onDeferredDocument] : [],
        };
      } else {
        (options.eagerPaths ?? []).forEach((path) =>
          pendingRefresh!.eagerPaths.add(normalizeVaultPath(path)),
        );
        if (pendingRefresh.changedPaths === null || options.changedPaths === undefined) {
          pendingRefresh.changedPaths?.forEach((path) => pendingRefresh!.eagerPaths.add(path));
          options.changedPaths?.forEach((path) => pendingRefresh!.eagerPaths.add(path));
          pendingRefresh.changedPaths = null;
        } else {
          options.changedPaths.forEach((path) => pendingRefresh!.changedPaths!.add(path));
        }
        options.structuralPaths?.forEach((path) => pendingRefresh!.structuralPaths.add(path));
        pendingRefresh.loadAll = pendingRefresh.loadAll || !!options.loadAll;
        if (options.onInitialListing) pendingRefresh.initialListingObservers.push(options.onInitialListing);
        if (options.onDeferredDocument) pendingRefresh.deferredDocumentObservers.push(options.onDeferredDocument);
        pendingRefresh.forceReload = pendingRefresh.forceReload || !!options.forceReload;
      }

      return new Promise<VaultSnapshot>((resolve, reject) => {
        pendingRefresh!.deferreds.push({ reject, resolve });
      });
    }

    const run = async (): Promise<VaultSnapshot> => {
      isExecuting = true;
      try {
        const result = await performRefresh(options);
        return result;
      } finally {
        isExecuting = false;
        if (pendingRefresh !== null || pendingLoad !== null) {
          triggerDrain().catch(() => {});
        }
      }
    };

    return run();
  }

  // Restore only an exact, already-authorized path for the current root.
  // This snapshot deliberately stays "unlisted": browsing and search cannot
  // mistake the one document for an authoritative directory transaction.
  async function restoreColdDocument(
    path: string,
    root: string,
    matchesRecoveryDraft: (document: NoteDocument) => boolean = () => true,
  ): Promise<VaultSnapshot> {
    const stat = client.statEntry;
    if (!client.rootScopedIo || !stat || root !== client.rootPath ||
        normalizeVaultPath(path) !== path || path.split("/").some((part) => !part || part === "." || part === "..") ||
        isHiddenVaultPath(path)) return snapshot;
    syncRoot();
    if (snapshot.generatedAt !== UNLISTED_AT) return snapshot;
    const epoch = generation;
    const request = ++coldRestoreRequest;
    const canPublish = () => snapshot.generatedAt === UNLISTED_AT &&
      coldRestoreRequest === request && generation === epoch &&
      client.rootPath === root && snapshot.rootPath === root && pendingRefresh === null;
    try {
      const entry = await stat(path, root);
      if (!canPublish() || !entry || entry.path !== path || !isEditableFile(entry)) return snapshot;
      const loaded = await loadEntry(entry, root, false);
      if (!canPublish() || !loaded.document || !matchesRecoveryDraft(loaded.document)) return snapshot;
      storeLoadedEntry(loaded);
      snapshot = { ...snapshot, documents: [loaded.document], revision: ++revision };
    } catch {
      // A missing/stale hot-exit hint is not a Vault failure. The normal
      // listing and scoped open path remain the source of truth.
    }
    return snapshot;
  }

  function refresh(options: VaultRefreshOptions = {}) {
    return scheduleRefresh(options);
  }

  function loadDocuments(paths: readonly string[]): Promise<VaultSnapshot> {
    const requested = paths.map(normalizeVaultPath);
    const first = deferredRead;
    if (!first || first.root !== client.rootPath || first.generation !== generation || !requested.includes(first.path)) {
      return scheduleDocumentLoad(requested);
    }

    // Opening the same note joins its existing read without monopolizing the
    // serializer. Other paths may be loaded while this one is unresolved.
    const otherPaths = requested.filter((path) => path !== first.path);
    const others = otherPaths.length ? scheduleDocumentLoad(otherPaths) : Promise.resolve(snapshot);
    return Promise.all([first.completion, others]).then(() => {
      if (client.rootPath !== first.root || generation !== first.generation) return snapshot;
      return documentCache.has(first.path) ? snapshot : scheduleDocumentLoad([first.path]);
    });
  }

  function scheduleDocumentLoad(normalizedRequested: readonly string[]): Promise<VaultSnapshot> {
    if (isExecuting) {
      if (pendingLoad === null) {
        pendingLoad = {
          deferreds: [],
          paths: new Set(normalizedRequested),
        };
      } else {
        normalizedRequested.forEach((path) => pendingLoad!.paths.add(path));
      }

      return new Promise<VaultSnapshot>((resolve, reject) => {
        pendingLoad!.deferreds.push({ reject, resolve });
      });
    }

    syncRoot();
    if (snapshot.generatedAt === UNLISTED_AT) {
      return scheduleRefresh({ eagerPaths: normalizedRequested });
    }

    const missingPaths = normalizedRequested.filter((path) => !documentCache.has(path));

    if (missingPaths.length === 0) {
      return Promise.resolve(snapshot);
    }

    const run = async (): Promise<VaultSnapshot> => {
      isExecuting = true;
      try {
        await readEntries(snapshot.entries, new Set(missingPaths));
        updateWarmCoverage();
        return publish(snapshot.entries);
      } finally {
        isExecuting = false;
        if (pendingRefresh !== null || pendingLoad !== null) {
          triggerDrain().catch(() => {});
        }
      }
    };

    return run();
  }

  function getSnapshot() {
    return snapshot;
  }

  function search(query: string) {
    return searchDocuments(snapshot.documents, query);
  }

  return {
    getDebugStats,
    getEnvelope: (): VaultSnapshotEnvelope => ({
      generation,
      revision: snapshot.revision ?? revision,
      rootId,
      snapshot,
    }),
    getSnapshot,
    isFullyIndexed: () => fullyIndexed,
    loadDocuments,
    rebuildIndex: () => refresh({ forceReload: true, loadAll: true }),
    refresh,
    restoreColdDocument,
    resetDebugStats,
    search,
    subscribeToExternalChanges: client.subscribeToChanges,
  };
}
