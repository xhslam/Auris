import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { createVaultStore } from "@/features/notes/vault/vault-store";
import { safeWriteVaultFile } from "@/features/notes/vault/vault-safe-write";
import type { VaultClient, VaultEntry } from "@/features/notes/vault/vault-types";

const names = ["one.md", "two.md", "source.md"] as const;
const mtime = "2026-12-07T00:00:00.000Z";

function fixture() {
  const files = new Map<string, string>([
    ["one.md", "# One\nBody AA"],
    ["two.md", "# Two\nBody BB"],
    ["source.md", "# Source\n[[Team]] [[one]]"],
  ]);
  const entry = (path: string): VaultEntry | null => files.has(path) ? {
    kind: "file", mtime, name: path, path, size: Buffer.byteLength(files.get(path)!),
  } : null;
  const client: VaultClient = {
    rootPath: "/vault",
    listEntries: vi.fn(async () => [...files.keys()].map((path) => entry(path)!)),
    statEntry: vi.fn(async (path) => entry(path)),
    readFile: vi.fn(async (path) => files.get(path) ?? null),
    writeFile: vi.fn(async (path, source) => { files.set(path, source); }),
    createDirectory: async () => {},
    deleteEntry: async (path) => { files.delete(path); },
    moveEntry: async () => {},
    renameEntry: async () => {},
    subscribeToChanges: () => () => {},
  };
  return { client, files };
}

describe("Vault changes", () => {
  it("exhaustively checks the fixed-root, quiescent change-batch model", () => {
    // Each path is absent (0), or contains one of two same-size bodies (1/2).
    // The mask represents notifications accumulated before a flush.
    let traces = 0;
    let discrepancies = 0;
    for (const a of [0, 1, 2]) for (const b of [0, 1, 2]) {
      const baseline = [a, b];
      const visit = (disk: number[], mask: number, depth: number) => {
        traces++;
        for (let key = 0; key < 2; key++) {
          const observed = mask & (1 << key) ? disk[key] : baseline[key];
          if (observed !== disk[key]) discrepancies++;
        }
        if (depth >= 4) return;
        for (let key = 0; key < 2; key++) for (const value of [0, 1, 2]) {
          const next = disk.slice();
          next[key] = value;
          visit(next, mask | (1 << key), depth + 1); // known path
          visit(next, 3, depth + 1); // unknown notification covers both paths
        }
      };
      visit(baseline, 0, 0);
    }
    expect(traces).toBe(203_589);
    expect(discrepancies).toBe(0);
  });

  it("matches full rebuilds after edits, including alias collisions and repeated notifications", async () => {
    const mutation = fc.record({
      path: fc.constantFrom(...names),
      title: fc.constantFrom("One", "Two", "Team"),
      body: fc.constantFrom("AA", "BB", "[[one]]", "[[two]]", "[[Team]]"),
      alias: fc.boolean(),
    });
    await fc.assert(fc.asyncProperty(fc.array(mutation, { minLength: 1, maxLength: 10 }), async (edits) => {
      const { client, files } = fixture();
      const delta = createVaultStore(client);
      await delta.refresh({ loadAll: true });
      for (const edit of edits) {
        const source = (edit.alias ? "---\naliases: [Team]\n---\n" : "") +
          `# ${edit.title}\n${edit.body}`;
        files.set(edit.path, source);
        vi.mocked(client.listEntries).mockClear();
        vi.mocked(client.statEntry!).mockClear();
        vi.mocked(client.readFile).mockClear();
        const actual = await delta.refresh({ changedPaths: [edit.path, edit.path] });
        expect(client.listEntries).not.toHaveBeenCalled();
        expect(client.statEntry).toHaveBeenCalledExactlyOnceWith(edit.path);
        expect(client.readFile).toHaveBeenCalledExactlyOnceWith(edit.path);
        const expected = await createVaultStore(client).refresh({ loadAll: true });
        expect(actual.entries).toEqual(expected.entries);
        expect(actual.documents).toEqual(expected.documents);
        expect(actual.backlinks).toEqual(expected.backlinks);
      }
    }), { numRuns: 80 });
  });

  it("does not turn two path refreshes and a queued warm search into a full listing", async () => {
    const { client, files } = fixture();
    const store = createVaultStore(client);
    await store.refresh({ loadAll: true });
    store.resetDebugStats();
    const stat = client.statEntry!;
    let release!: () => void;
    let entered!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const began = new Promise<void>(resolve => { entered = resolve; });
    vi.mocked(stat).mockImplementationOnce(async (path) => {
      entered();
      await blocked;
      return { kind: "file", mtime, name: path, path, size: files.get(path)!.length };
    });
    files.set("one.md", "# One\nChanged");
    files.set("two.md", "# Two\nChanged");
    const first = store.refresh({ changedPaths: ["one.md"] });
    await began;
    const watcher = store.refresh({ changedPaths: ["two.md"] });
    const search = store.loadDocuments(names);
    release();
    await Promise.all([first, watcher, search]);
    expect(store.getDebugStats()).toMatchObject({ listEntriesCalls: 0, readFileCalls: 2 });
    expect(store.getSnapshot().documents.filter(doc => doc.rawSource.includes("Changed"))).toHaveLength(2);
  });

  it("does not swallow an immediate same-size, same-mtime external edit", async () => {
    const { client, files } = fixture();
    const store = createVaultStore(client);
    await store.refresh({ loadAll: true });
    files.set("one.md", "# One\nBody BB");
    const selfSave = await store.refresh({ changedPaths: ["one.md"] });
    files.set("one.md", "# One\nBody CC");
    const external = await store.refresh({ changedPaths: ["one.md"] });
    expect(external.documents.find((doc) => doc.path === "one.md")?.rawSource).toBe("# One\nBody CC");
    expect(external.entries).toBe(selfSave.entries);
    expect(await store.refresh({ changedPaths: ["one.md"] })).toBe(external);
    expect(store.getDebugStats().listEntriesCalls).toBe(1);
  });

  it("does not reuse old-root bodies when the new root has identical fingerprints", async () => {
    const { client, files } = fixture();
    const store = createVaultStore(client);
    const previous = await store.refresh({ loadAll: true });
    client.rootPath = "/other";
    files.set("one.md", "# One\nBody BB");
    const current = await store.refresh({ changedPaths: ["one.md"] });
    expect(current.rootId).toBe("/other");
    expect(current.generation).toBeGreaterThan(previous.generation!);
    expect(current.documents.find((doc) => doc.path === "one.md")?.rawSource).toBe("# One\nBody BB");
  });

  it("reconciles additions and removals by falling back to a listing", async () => {
    const { client, files } = fixture();
    const store = createVaultStore(client);
    await store.refresh({ loadAll: true });
    files.delete("one.md");
    files.set("new.md", "# New");
    const next = await store.refresh({ changedPaths: ["one.md", "new.md"] });
    expect(next.entries.map(({ path }) => path)).toEqual(["new.md", "source.md", "two.md"]);
    expect(next.documents.map(({ path }) => path)).toEqual(["new.md", "source.md", "two.md"]);
    expect(store.getDebugStats().listEntriesCalls).toBe(2);
  });

  it("never writes on conflict or an unchanged save, for arbitrary note bodies", async () => {
    await fc.assert(fc.asyncProperty(fc.option(fc.string(), { nil: null }), fc.string(), fc.string(),
      fc.constantFrom("ordinary", "baseline", "unchanged"), async (disk, original, replacement, mode) => {
        const expectedRawSource = mode === "baseline" ? disk : original;
        const nextRawSource = mode === "unchanged" && disk !== null ? disk : replacement;
        const client = { readFile: vi.fn(async () => disk), writeFile: vi.fn(async () => {}) };
        const result = await safeWriteVaultFile(client, { expectedRawSource, nextRawSource, path: "note.md" });
        if (disk === nextRawSource) {
          expect(result).toEqual({ status: "unchanged" });
          expect(client.writeFile).not.toHaveBeenCalled();
        } else if (disk === expectedRawSource) {
          expect(result).toEqual({ status: "saved" });
          expect(client.writeFile).toHaveBeenCalledExactlyOnceWith("note.md", nextRawSource);
        } else {
          expect(result).toEqual({ status: "conflict", currentRawSource: disk });
          expect(client.writeFile).not.toHaveBeenCalled();
        }
      }));
  });
});
