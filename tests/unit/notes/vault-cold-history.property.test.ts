import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { createVaultStore } from "@/features/notes/vault/vault-store";
import type { VaultClient, VaultEntry, VaultListingMetadata, VaultSnapshot } from "@/features/notes/vault/vault-types";

const A = "C:/vault-a";
const B = "C:/vault-b";
const FINGERPRINT_TIME = "2026-12-08T00:00:00.000Z";
const pathAt = (index: number) => "notes/note-" + index + ".md";
const note = (title: string, body: string) => "# " + title + "\n\n" + body;
const ioStage = fc.constantFrom("listing", "stat", "body");

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function makeDesktopClient(
  roots: Map<string, Map<string, string>>,
  before: (stage: "listing" | "stat" | "body", root: string | null) => Promise<void> = async () => {},
) {
  function entry(path: string, source: string, metadata: VaultListingMetadata = "complete"): VaultEntry {
    return {
      kind: "file",
      path,
      name: path.split("/").at(-1)!,
      mtime: metadata === "names-only" ? null : FINGERPRINT_TIME,
      size: metadata === "names-only" ? null : Buffer.byteLength(source),
    };
  }

  let activeRoot: string | null = A;
  const client = {
    get rootPath() { return activeRoot; },
    set rootPath(value: string | null) { activeRoot = value; },
    rootScopedIo: true,
    listEntries: vi.fn(async (expectedRoot?: string, metadata?: VaultListingMetadata) => {
      const root = expectedRoot ?? activeRoot;
      await before("listing", root);
      return [...(root ? roots.get(root) ?? [] : [])].map(([path, source]) => entry(path, source, metadata));
    }),
    statEntry: vi.fn(async (path: string, expectedRoot?: string) => {
      const root = expectedRoot ?? activeRoot;
      await before("stat", root);
      const source = root ? roots.get(root)?.get(path) : undefined;
      return source === undefined ? null : entry(path, source);
    }),
    readFile: vi.fn(async (path: string, expectedRoot?: string) => {
      const root = expectedRoot ?? activeRoot;
      await before("body", root);
      return (root ? roots.get(root)?.get(path) : undefined) ?? null;
    }),
    createDirectory: async () => {},
    deleteEntry: async () => {},
    moveEntry: async () => {},
    renameEntry: async () => {},
    subscribeToChanges: () => () => {},
    writeFile: async () => {},
  } satisfies VaultClient;
  return client;
}

describe("Vault cold-open history", () => {
  it("lists names before the blocked first body, stays lazy, and does no unscoped work beforehand", async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(fc.string({ maxLength: 24 }), { minLength: 2, maxLength: 18 }),
      fc.nat(200),
      async (bodies, selection) => {
        const paths = bodies.map((_, index) => pathAt(index));
        const picked = paths[selection % paths.length];
        const follow = paths[(selection + 1) % paths.length];
        const files = new Map(paths.map((path, index) => [path, note("Title " + index, bodies[index])]));
        const firstBodyBegun = gate();
        const allowBody = gate();
        const client = makeDesktopClient(new Map([[A, files]]), async (stage) => {
          if (stage === "body") {
            firstBodyBegun.resolve();
            await allowBody.promise;
          }
        });
        client.rootPath = null;
        const store = createVaultStore(client);
        expect(await store.loadDocuments([picked])).toMatchObject({ rootPath: null, entries: [], documents: [] });
        expect(client.listEntries).not.toHaveBeenCalled();
        expect(client.statEntry).not.toHaveBeenCalled();
        expect(client.readFile).not.toHaveBeenCalled();

        client.rootPath = A;
        const published: VaultSnapshot[] = [];
        const opening = store.refresh({ eagerPaths: [picked], onInitialListing: snapshot => published.push(snapshot) });
        try {
          expect(await opening).toMatchObject({ rootPath: A, documents: [] });
          await firstBodyBegun.promise;
          expect(published).toHaveLength(1);
          const tree = published[0];
          expect(tree.rootPath).toBe(A);
          expect(tree.documents).toEqual([]);
          expect(new Set(tree.entries.map(entry => entry.path))).toEqual(new Set(paths));
          expect(tree.entries.every(entry => entry.mtime === null && entry.size === null)).toBe(true);
          expect(client.listEntries).toHaveBeenCalledExactlyOnceWith(A, "names-only");
          expect(client.statEntry).toHaveBeenCalledExactlyOnceWith(picked, A);
          expect(client.readFile).toHaveBeenCalledExactlyOnceWith(picked, A);
        } finally {
          allowBody.resolve();
          await opening;
        }
        const loaded = await store.loadDocuments([picked]);
        expect(loaded.revision).toBeGreaterThan(published[0].revision!);
        expect(loaded.documents).toMatchObject([{ path: picked, rawSource: files.get(picked), mtime: FINGERPRINT_TIME }]);
        const lazy = await store.loadDocuments([follow, follow]);
        expect(lazy.documents.map(doc => doc.path).sort()).toEqual([follow, picked].sort());
        expect(client.statEntry.mock.calls).toEqual([[picked, A], [follow, A]]);
        expect(client.readFile.mock.calls).toEqual([[picked, A], [follow, A]]);

        const complete = await store.refresh();
        expect(client.listEntries.mock.calls).toEqual([[A, "names-only"], [A]]);
        expect(complete.entries.every(entry => entry.mtime === FINGERPRINT_TIME)).toBe(true);
        expect(client.readFile).toHaveBeenCalledTimes(2);
      },
    ), { numRuns: 60 });
  });

  it("does not publish a stale final projection after switching during the listing, stat, or first body", async () => {
    await fc.assert(fc.asyncProperty(ioStage, fc.nat(200), fc.string({ maxLength: 24 }), async (when, index, body) => {
      const path = pathAt(index);
      const old = note("Same title", body + "a");
      const recent = note("Same title", body + "b");
      expect(Buffer.byteLength(old)).toBe(Buffer.byteLength(recent));
      const blocked = gate();
      const allow = gate();
      const client = makeDesktopClient(new Map([
        [A, new Map([[path, old]])], [B, new Map([[path, recent]])],
      ]), async (stage, root) => {
        if (root === A && stage === when) {
          blocked.resolve();
          await allow.promise;
        }
      });
      const store = createVaultStore(client);
      const oldTrees: VaultSnapshot[] = [];
      const newTrees: VaultSnapshot[] = [];
      const oldBodies: VaultSnapshot[] = [];
      const stale = store.refresh({
        onInitialListing: snapshot => oldTrees.push(snapshot),
        onDeferredDocument: snapshot => oldBodies.push(snapshot),
      });
      const outcome = stale.then(() => "fulfilled", (error: unknown) => String(error));
      try {
        await blocked.promise;
        expect(oldTrees).toHaveLength(when === "listing" ? 0 : 1);
        const heldOld = when === "listing" ? outcome : store.loadDocuments([path]).catch(() => null);
        client.rootPath = B;
        const fresh = store.refresh({ onInitialListing: snapshot => newTrees.push(snapshot) });
        if (when === "listing") allow.resolve();
        expect(await outcome).toMatch(when === "listing" ? /Vault root changed during refresh/ : /^fulfilled$/);
        await fresh;
        const final = await store.loadDocuments([path]);
        allow.resolve();
        await heldOld;
        expect(oldBodies).toEqual([]);
        expect(store.getSnapshot()).toBe(final);
        expect(final.rootPath).toBe(B);
        expect(final.documents).toMatchObject([{ path, rawSource: recent, mtime: FINGERPRINT_TIME }]);
        expect(newTrees).toHaveLength(1);
        expect(newTrees[0]).toMatchObject({ rootPath: B, documents: [] });
        expect(newTrees[0].generation).toBeGreaterThan(oldTrees[0]?.generation ?? 1);
        expect(final.revision).toBeGreaterThan(newTrees[0].revision!);
        expect(client.listEntries.mock.calls).toEqual([[A, "names-only"], [B, "names-only"]]);
        expect(client.readFile.mock.calls.every(([target, root]) => target === path && (root === A || root === B))).toBe(true);
      } finally {
        allow.resolve();
        await outcome;
      }
    }), { numRuns: 60 });
  });

  it("matches a fresh index after structural watcher events mixed with same-fingerprint edits", async () => {
    const mutations = fc.array(fc.record({
      kind: fc.constantFrom("create", "rename", "delete", "edit"),
      body: fc.constantFrom("AA", "BB", "[[Anchor]]", "[[Subject]]"),
    }), { minLength: 1, maxLength: 8 });
    await fc.assert(fc.asyncProperty(mutations, async (operations) => {
      const files = new Map([
        ["anchor.md", note("Anchor", "[[Subject]]")],
        ["notes/subject.md", note("Subject", "AA")],
      ]);
      const roots = new Map([[A, files]]);
      const client = makeDesktopClient(roots);
      const store = createVaultStore(client);
      await store.refresh({ loadAll: true });
      let subject: string | null = "notes/subject.md";
      for (const [index, { kind, body }] of operations.entries()) {
        const prior = subject;
        const nextPath = "notes/subject-" + index + ".md";
        let paths: string[];
        if (kind === "create" || (kind === "rename" && !prior)) {
          if (prior) files.delete(prior);
          files.set(nextPath, note("Subject", body));
          subject = nextPath;
          paths = prior ? [prior, nextPath] : [nextPath];
        } else if (kind === "rename" && prior) {
          files.set(nextPath, files.get(prior)!);
          files.delete(prior);
          subject = nextPath;
          paths = [prior, nextPath];
        } else if (kind === "delete" && prior) {
          files.delete(prior);
          subject = null;
          paths = [prior];
        } else {
          const target = prior ?? "anchor.md";
          files.set(target, note(prior ? "Subject" : "Anchor", body));
          paths = [target];
        }
        client.listEntries.mockClear();
        const actual = await store.refresh({ changedPaths: [...paths, ...paths] });
        expect(client.listEntries).toHaveBeenCalledTimes(kind === "edit" || (kind === "delete" && !prior) ? 0 : 1);
        const reference = await createVaultStore(makeDesktopClient(roots)).refresh({ loadAll: true });
        expect(actual.entries).toEqual(reference.entries);
        expect(actual.documents).toEqual(reference.documents);
        expect(actual.backlinks).toEqual(reference.backlinks);
      }
    }), { numRuns: 64 });
  });
});
