import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { createVaultStore } from "@/features/notes/vault/vault-store";
import type {
  VaultClient,
  VaultEntry,
  VaultListingMetadata,
  VaultSnapshot,
} from "@/features/notes/vault/vault-types";

const ROOT_A = "C:/cold-vault-a";
const ROOT_B = "C:/cold-vault-b";
const FIRST = "a-slow.md";
const SECOND = "b-ready.md";
const MTIME = "2026-12-08T00:00:00.000Z";

function metadata(path: string, source: string, listing: VaultListingMetadata = "complete"): VaultEntry {
  return {
    kind: "file",
    path,
    name: path,
    mtime: listing === "complete" ? MTIME : null,
    size: listing === "complete" ? Buffer.byteLength(source) : null,
  };
}

function createFixture() {
  const files = new Map<string, Map<string, string>>([
    [ROOT_A, new Map([[FIRST, "# A old"], [SECOND, "# A ready"]])],
    [ROOT_B, new Map([[FIRST, "# B own"], [SECOND, "# B ready"]])],
  ]);
  const heldRead = Promise.withResolvers<string | null>();
  const aReadStarted = Promise.withResolvers<void>();
  const coldTree = Promise.withResolvers<VaultSnapshot>();
  let holdFirstARead = true;
  const listEntries = vi.fn(async (root?: string, listing?: VaultListingMetadata) =>
    Array.from(files.get(root ?? "") ?? [], ([path, source]) => metadata(path, source, listing)),
  );
  const readFile = vi.fn(async (path: string, root?: string) => {
    if (root === ROOT_A && path === FIRST && holdFirstARead) {
      holdFirstARead = false;
      aReadStarted.resolve();
      return heldRead.promise;
    }
    return files.get(root ?? "")?.get(path) ?? null;
  });
  const statEntry = vi.fn(async (path: string, root?: string) => {
    const source = files.get(root ?? "")?.get(path);
    return source === undefined ? null : metadata(path, source);
  });
  const client: VaultClient = {
    createDirectory: vi.fn(async () => {}),
    deleteEntry: vi.fn(async () => {}),
    listEntries,
    moveEntry: vi.fn(async () => {}),
    readFile,
    renameEntry: vi.fn(async () => {}),
    rootPath: ROOT_A,
    rootScopedIo: true,
    statEntry,
    subscribeToChanges: () => () => {},
    writeFile: vi.fn(async (path, text, root) => {
      files.get(root ?? "")!.set(path, text);
    }),
  };
  const store = createVaultStore(client);
  const initial = store.refresh({ onInitialListing: coldTree.resolve });
  // Observe a cancelled generation without an unhandled promise rejection when
  // a root switch completes before its original body read.
  const initialDone = initial.catch(() => null);

  return {
    aReadStarted, client, coldTree, files, heldRead, initial, initialDone,
    listEntries, readFile, statEntry, store,
  };
}

describe("cold Vault opening: progress and isolation", () => {
  it("looks up the last open note while the complete listing is still blocked", async () => {
    const heldListing = Promise.withResolvers<VaultEntry[]>();
    const source = "# Last open";
    const listEntries = vi.fn(() => heldListing.promise);
    const readFile = vi.fn(async () => source);
    const client: VaultClient = {
      createDirectory: vi.fn(async () => {}),
      deleteEntry: vi.fn(async () => {}),
      listEntries,
      moveEntry: vi.fn(async () => {}),
      readFile,
      renameEntry: vi.fn(async () => {}),
      rootPath: ROOT_A,
      rootScopedIo: true,
      statEntry: vi.fn(async () => metadata(SECOND, source)),
      subscribeToChanges: () => () => {},
      writeFile: vi.fn(async () => {}),
    };
    const store = createVaultStore(client);
    const refresh = store.refresh();
    const lastNote = store.restoreColdDocument(SECOND, ROOT_A);
    try {
      await setImmediate();
      expect(listEntries).toHaveBeenCalledExactlyOnceWith(ROOT_A, "names-only");
      expect(readFile).toHaveBeenCalledWith(SECOND, ROOT_A);
      expect(await lastNote).toMatchObject({ entries: [], documents: [expect.objectContaining({ path: SECOND, rawSource: source })] });
      expect(store.isFullyIndexed()).toBe(false);
    } finally {
      heldListing.resolve([metadata(SECOND, source, "names-only")]);
      await Promise.allSettled([refresh, lastNote]);
    }
  });

  it.each(["wrong-root", "traversal", "hidden", "not-file", "listing-first", "changed-root"] as const)(
    "does not publish a stale or ineligible cold restoration (%s)", async (caseName) => {
      const heldRead = Promise.withResolvers<string | null>();
      const readStarted = Promise.withResolvers<void>();
      const fixture = createFixture();
      fixture.heldRead.resolve("# Old fixture");
      await fixture.initialDone;
      const { client } = fixture;
      const statEntry = vi.fn(async (path: string) => caseName === "not-file"
        ? { ...metadata(path, ""), kind: "directory" as const } : metadata(path, "Cold body"));
      const readFile = vi.fn(async (_path: string, root?: string) => {
        if (root !== ROOT_A) return "# New root";
        readStarted.resolve();
        return heldRead.promise;
      });
      const scoped = { ...client, statEntry, readFile,
        listEntries: async (root?: string) => root === ROOT_A ? [] : [metadata(SECOND, "# New root")],
      };
      const store = createVaultStore(scoped);
      const path = caseName === "traversal" ? "sub/../note.md"
        : caseName === "hidden" ? ".obsidian/config.md" : SECOND;
      const pending = store.restoreColdDocument(path, caseName === "wrong-root" ? ROOT_B : ROOT_A);
      try {
        if (caseName === "listing-first" || caseName === "changed-root") {
          await readStarted.promise;
          if (caseName === "changed-root") scoped.rootPath = ROOT_B;
          await store.refresh();
        }
      } finally {
        heldRead.resolve("# Cold body");
      }
      const final = await pending;
      expect(final.documents.map((doc) => doc.rawSource)).not.toContain("# Cold body");
      if (["wrong-root", "traversal", "hidden"].includes(caseName)) expect(statEntry).not.toHaveBeenCalled();
      if (caseName === "not-file") expect(readFile).not.toHaveBeenCalled();
      if (caseName === "changed-root") expect(final).toMatchObject({
        rootPath: ROOT_B, documents: [expect.objectContaining({ rawSource: "# New root" })],
      });
    },
  );

  it("can read and publish another listed note while the default body is still blocked", async () => {
    const fixture = createFixture();
    const { aReadStarted, coldTree, heldRead, initialDone, listEntries, readFile, store } = fixture;
    const openOther = (async () => {
      await coldTree.promise;
      await aReadStarted.promise;
      return store.loadDocuments([SECOND]);
    })();
    try {
      const tree = await coldTree.promise;
      expect(tree.documents).toHaveLength(0);
      expect(tree.entries.map(({ path }) => path)).toEqual([FIRST, SECOND]);
      await aReadStarted.promise;
      // Let nonblocked microtasks and immediately runnable IO finish, without
      // releasing the first note or guessing an elapsed time threshold.
      await setImmediate();
      expect(readFile).toHaveBeenCalledWith(SECOND, ROOT_A);
      expect(store.getSnapshot().documents).toContainEqual(
        expect.objectContaining({ path: SECOND, rawSource: "# A ready" }),
      );
      expect(listEntries).toHaveBeenCalledExactlyOnceWith(ROOT_A, "names-only");
    } finally {
      heldRead.resolve("# A old");
      await Promise.allSettled([initialDone, openOther]);
    }
  });

  it("opens a new root before the old root body and rejects an old ABA completion", async () => {
    const { aReadStarted, client, files, heldRead, initialDone, listEntries, readFile, store } = createFixture();
    const pending: Promise<unknown>[] = [initialDone];
    try {
      await aReadStarted.promise;
      const generationA1 = store.getEnvelope().generation;
      const previousFirst = store.loadDocuments([FIRST]);
      pending.push(previousFirst);
      void previousFirst.catch(() => {});
      client.rootPath = ROOT_B;
      pending.push(store.refresh());
      await setImmediate();

      expect(listEntries).toHaveBeenCalledWith(ROOT_B, "names-only");
      expect(store.getSnapshot()).toMatchObject({
        rootPath: ROOT_B,
        documents: [expect.objectContaining({ path: FIRST, rawSource: "# B own" })],
      });
      const generationB = store.getEnvelope().generation;
      expect(generationB).toBeGreaterThan(generationA1);

      files.get(ROOT_A)!.set(FIRST, "# A new");
      client.rootPath = ROOT_A;
      pending.push(store.refresh());
      await setImmediate();

      expect(store.getEnvelope().generation).toBeGreaterThan(generationB);
      expect(readFile.mock.calls.filter(([path, root]) => path === FIRST && root === ROOT_A)).toHaveLength(2);
      const current = store.getSnapshot();
      expect(current).toMatchObject({
        rootPath: ROOT_A,
        documents: [expect.objectContaining({ path: FIRST, rawSource: "# A new" })],
      });

      heldRead.resolve("# A old");
      await Promise.allSettled([initialDone, previousFirst]);
      expect(store.getSnapshot()).toBe(current);
    } finally {
      heldRead.resolve("# A old");
      await Promise.allSettled(pending);
    }
  });

  it("keeps a published tree usable after the default note read fails", async () => {
    const { aReadStarted, heldRead, client, coldTree, initial, readFile, store } = createFixture();
    await coldTree.promise;
    await aReadStarted.promise;
    const failedReads = Promise.allSettled([initial, store.loadDocuments([FIRST])]);
    heldRead.reject(new Error("first body unavailable"));
    expect(await failedReads).toContainEqual({
      status: "rejected",
      reason: expect.objectContaining({ message: "first body unavailable" }),
    });
    expect(store.getSnapshot().entries).toHaveLength(2);
    expect(store.getSnapshot().rootPath).toBe(ROOT_A);
    expect(client.rootPath).toBe(ROOT_A);
    expect((await store.loadDocuments([SECOND])).documents).toContainEqual(
      expect.objectContaining({ path: SECOND, rawSource: "# A ready" }),
    );
    expect(readFile).toHaveBeenLastCalledWith(SECOND, ROOT_A);
  });

  it("does not publish a speculative body superseded by a same-fingerprint path event", async () => {
    const { aReadStarted, files, heldRead, initialDone, listEntries, readFile, statEntry, store } = createFixture();
    const pending: Promise<unknown>[] = [initialDone];
    try {
      await aReadStarted.promise;
      const joinedOld = store.loadDocuments([FIRST]);
      pending.push(joinedOld);
      void joinedOld.catch(() => {});
      files.get(ROOT_A)!.set(FIRST, "# A new");
      const invalidation = store.refresh({ changedPaths: [FIRST] });
      pending.push(invalidation);
      void invalidation.catch(() => {});
      await setImmediate();
      expect(statEntry.mock.calls).toEqual([[FIRST, ROOT_A], [FIRST, ROOT_A]]);
      await invalidation;

      const opened = store.loadDocuments([FIRST]);
      pending.push(opened);
      void opened.catch(() => {});
      await setImmediate();
      expect(readFile.mock.calls).toEqual([[FIRST, ROOT_A], [FIRST, ROOT_A]]);
      const latest = store.getSnapshot();
      expect(latest.documents).toEqual([
        expect.objectContaining({ path: FIRST, rawSource: "# A new" }),
      ]);

      heldRead.resolve("# A old");
      await Promise.allSettled(pending);
      expect(store.getSnapshot()).toBe(latest);
      expect(listEntries).toHaveBeenCalledExactlyOnceWith(ROOT_A, "names-only");
    } finally {
      heldRead.resolve("# A old");
      await Promise.allSettled(pending);
    }
  });

  it("preserves the single-path refresh after a cold names-only listing", async () => {
    const { client, files, heldRead, initial, listEntries, readFile, statEntry, store } = createFixture();
    heldRead.resolve("# A old");
    await initial;
    await store.loadDocuments([FIRST]);
    await store.loadDocuments([SECOND]);
    listEntries.mockClear();
    readFile.mockClear();
    statEntry.mockClear();

    await client.writeFile(FIRST, "# A new", ROOT_A); // Same byte count and mtime.
    const refreshed = await store.refresh({ changedPaths: [FIRST] });

    expect(listEntries).not.toHaveBeenCalled();
    expect(statEntry).toHaveBeenCalledExactlyOnceWith(FIRST, ROOT_A);
    expect(readFile).toHaveBeenCalledExactlyOnceWith(FIRST, ROOT_A);
    expect(refreshed.documents).toEqual([
      expect.objectContaining({ path: FIRST, rawSource: "# A new" }),
      expect.objectContaining({ path: SECOND, rawSource: "# A ready" }),
    ]);
    expect(files.get(ROOT_B)?.get(FIRST)).toBe("# B own");
  });
});
