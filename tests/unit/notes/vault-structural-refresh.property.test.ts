import fc from "fast-check";
import { expect, it, vi } from "vitest";
import { insertVaultEntries, sortVaultEntries } from "@/features/notes/vault/vault-entry-sort";
import { createVaultStore } from "@/features/notes/vault/vault-store";
import type { VaultClient, VaultEntry } from "@/features/notes/vault/vault-types";

function fixture() {
  const disk = new Map<string, { kind: VaultEntry["kind"]; body: string }>();
  const entry = (path: string): VaultEntry | null => {
    const record = disk.get(path);
    return record ? {
      kind: record.kind, path, name: path.split("/").at(-1)!,
      mtime: "2026-12-12T00:00:00.000Z", size: record.body.length,
    } : null;
  };
  const client: VaultClient = {
    rootPath: "/vault", rootScopedIo: true,
    listEntries: vi.fn(async () => [...disk.keys()].map((path) => entry(path)!)),
    statEntry: vi.fn(async (path, _root, inspect) => {
      const record = entry(path);
      if (!inspect || record?.kind !== "directory") return record;
      const children = [...disk.keys()]
        .filter((name) => name.startsWith(path + "/") && !name.slice(path.length + 1).includes("/"))
        .map((name) => name.slice(path.length + 1));
      return { ...record, directoryChildren: children.length > 16 ? null : children };
    }),
    readFile: vi.fn(async (path) => disk.get(path)?.body ?? null),
    subscribeToChanges: () => () => {},
    writeFile: async (path, body) => { disk.set(path, { kind: "file", body }); },
    createDirectory: async (path) => { disk.set(path, { kind: "directory", body: "" }); },
    deleteEntry: async (path) => {
      for (const key of disk.keys()) {
        if (key === path || key.startsWith(path + "/")) disk.delete(key);
      }
    },
    renameEntry: async () => {}, moveEntry: async () => {},
  };
  return { client, disk };
}

function apply(store: ReturnType<typeof createVaultStore>, paths: string[], eagerPaths: string[] = []) {
  return store.refresh({ changedPaths: paths, structuralPaths: paths, eagerPaths });
}

it("updates a 10k Vault without listing or reading unrelated files", async () => {
  const { client, disk } = fixture();
  await client.createDirectory("Work");
  for (let i = 0; i < 10_000; i++) {
    disk.set(`Work/Note-${i}.md`, { kind: "file", body: "# Existing note" });
  }
  const store = createVaultStore(client);
  await store.refresh();
  vi.mocked(client.statEntry!).mockClear();
  vi.mocked(client.readFile).mockClear();
  vi.mocked(client.listEntries).mockClear();

  await client.createDirectory("Inbox");
  await client.createDirectory("Inbox/空文件夹");
  const created = await apply(store, ["Inbox", "Inbox/空文件夹"]);
  expect(created.entries).toContainEqual(expect.objectContaining({ path: "Inbox/空文件夹", kind: "directory" }));
  expect(await apply(store, ["Inbox/空文件夹"])).toBe(created);

  const note = "Inbox/空文件夹/未命名.md";
  await client.writeFile(note, "");
  const added = await apply(store, [note], [note]);
  expect(added.documents).toContainEqual(expect.objectContaining({ path: note, rawSource: "" }));
  await client.deleteEntry("Inbox/空文件夹");
  const removed = await apply(store, ["Inbox/空文件夹"]);
  expect(removed.entries.some(({ path }) => path.startsWith("Inbox/空文件夹"))).toBe(false);
  expect(removed.documents.some(({ path }) => path === note)).toBe(false);
  expect(removed.entries).toHaveLength(10_002);
  expect(client.listEntries).not.toHaveBeenCalled();
  expect(client.statEntry).toHaveBeenCalledTimes(5);
  expect(client.readFile).toHaveBeenCalledExactlyOnceWith(note, "/vault");
});

it("keeps full reconciliation for ambiguous or failed probes", async () => {
  const { client } = fixture();
  const store = createVaultStore(client);
  await store.refresh();
  vi.mocked(client.listEntries).mockClear();
  await client.createDirectory("External");
  await client.writeFile("External/A.md", "# Seen by a full walk");
  await client.writeFile("Local.md", "");
  const next = await store.refresh({
    changedPaths: ["External", "Local.md"], structuralPaths: ["Local.md"], eagerPaths: ["Local.md"],
  });
  expect(next.entries.map(({ path }) => path)).toContain("External/A.md");
  expect(client.listEntries).toHaveBeenCalledTimes(1);

  vi.mocked(client.statEntry!).mockRejectedValueOnce(new Error("EACCES"));
  expect((await apply(store, ["Local.md"])).entries.map(({ path }) => path)).toContain("Local.md");
  expect(client.listEntries).toHaveBeenCalledTimes(2);
});

it("discovers an unexpected child created before a local folder's stat", async () => {
  const { client } = fixture();
  const store = createVaultStore(client);
  await store.refresh();
  vi.mocked(client.listEntries).mockClear();
  await client.createDirectory("New");
  await client.writeFile("New/external.md", "# New sibling");
  const actual = await apply(store, ["New"]);
  expect(actual.entries.map(({ path }) => path)).toEqual(["New", "New/external.md"]);
  expect(client.listEntries).toHaveBeenCalledTimes(1);
});

it("matches full reloads through generated create, duplicate-signal and trash sequences", async () => {
  const names = ["alpha", "中文", "beta"];
  const command = fc.record({
    root: fc.constantFrom(...names), child: fc.constantFrom(...names),
    kind: fc.constantFrom("mkdir", "create", "trash", "repeat"),
  });
  await fc.assert(fc.asyncProperty(fc.array(command, { minLength: 1, maxLength: 25 }), async (commands) => {
    const { client, disk } = fixture();
    await client.writeFile("root.md", "# Root\n[[alpha]] [[中文]]");
    const store = createVaultStore(client);
    await store.refresh({ loadAll: true });
    for (const { root, child, kind } of commands) {
      const paths = [root];
      const eager: string[] = [];
      if (kind === "mkdir" || kind === "create") await client.createDirectory(root);
      if (kind === "create") {
        const note = `${root}/${child}.md`;
        paths.push(note);
        eager.push(note);
        await client.writeFile(note, `# ${child}\n[[root]]`);
      }
      if (kind === "trash") await client.deleteEntry(root);
      vi.mocked(client.listEntries).mockClear();
      const actual = await apply(store, paths, eager);
      expect(client.listEntries).not.toHaveBeenCalled();
      const expected = await createVaultStore(client).refresh({ loadAll: true });
      expect(actual.entries).toEqual(expected.entries);
      expect(actual.documents).toEqual(expected.documents);
      expect(actual.backlinks).toEqual(expected.backlinks);
      expect(actual.entries).toHaveLength(disk.size);
    }
  }), { numRuns: 45 });
});

function sparseVault(count: number) {
  const { client, disk } = fixture();
  for (let i = 0; i < count; i++) disk.set(`Stock-${i}.md`, { kind: "file", body: "# Stock" });
  const list = client.listEntries;
  client.listEntries = vi.fn<VaultClient["listEntries"]>(async (root, metadata) => {
    const entries = await list(root);
    return metadata === "names-only" ? entries.map((e) => ({ ...e, mtime: null, size: null })) : entries;
  });
  return { client, disk, store: createVaultStore(client) };
}

it("does one names-only walk and two probes for a 10k external add, without losing an unseen removal", async () => {
  const { client, disk, store } = sparseVault(10_000);
  await store.refresh({ eagerPaths: ["Stock-0.md"] });
  vi.mocked(client.statEntry!).mockClear();
  vi.mocked(client.readFile).mockClear();
  vi.mocked(client.listEntries).mockClear();
  disk.delete("Stock-1.md");
  await client.writeFile("导入.md", "# 新增");
  const next = await store.refresh({ changedPaths: ["导入.md", "导入.md"] });
  expect(next.entries.length).toBe(10_000);
  expect(next.entries.some((e) => e.path === "Stock-1.md")).toBe(false);
  expect(next.documents).toContainEqual(expect.objectContaining({ path: "导入.md", rawSource: "# 新增" }));
  expect(client.listEntries).toHaveBeenCalledExactlyOnceWith("/vault", "names-only");
  expect(client.statEntry).toHaveBeenCalledTimes(2);
  expect(client.readFile).toHaveBeenCalledExactlyOnceWith("导入.md", "/vault");
});

it("reconciles one-sided rename, external deletion, duplicate events and same-size edits with an independent full walk", async () => {
  await fc.assert(fc.asyncProperty(
    fc.constantFrom("old-only", "new-only", "both", "delete", "folder"),
    fc.integer({ min: 2, max: 511 }), fc.constantFrom("apple", "中文", "a b"), fc.boolean(),
    async (event, index, name, sameSizeEdit) => {
      const { client, disk, store } = sparseVault(512);
      const from = `Stock-${index}.md`;
      const to = `${name}.md`;
      const keep = "Stock-0.md";
      await store.refresh({ eagerPaths: [keep, from] });
      vi.mocked(client.listEntries).mockClear();
      disk.delete(from);
      if (event !== "delete") await client.writeFile(to, "# New\n[[Stock-0]]");
      const changedPaths = event === "new-only" ? [to] : event === "both" ? [from, to] : [from];
      if (event === "folder") {
        await client.createDirectory(name);
        await client.writeFile(name + "/子.md", "# Nested");
        changedPaths.splice(0, 1, name);
      }
      if (sameSizeEdit) { await client.writeFile(keep, "# Other"); changedPaths.push(keep); }
      const actual = await store.refresh({ changedPaths: [...changedPaths, ...changedPaths] });
      expect(client.listEntries).toHaveBeenCalledExactlyOnceWith("/vault", "names-only");
      const expected = await createVaultStore(client).refresh({
        forceReload: true, eagerPaths: [keep, from, ...changedPaths],
      });
      expect(actual.entries.map((e) => e.path)).toEqual(expected.entries.map((e) => e.path));
      expect(actual.documents).toEqual(expected.documents);
      expect(actual.backlinks).toEqual(expected.backlinks);
    },
  ), { numRuns: 32, seed: 57100 });
});

it("does not publish partial metadata or cross roots on an uncertain external event", async () => {
  const { client, store } = sparseVault(512);
  await store.refresh({ eagerPaths: ["Stock-0.md"] });
  vi.mocked(client.listEntries).mockClear();
  await client.writeFile("new.md", "# New");
  vi.mocked(client.statEntry!).mockRejectedValueOnce(new Error("EACCES"));
  const complete = await store.refresh({ changedPaths: ["new.md"] });
  expect(client.listEntries).toHaveBeenCalledTimes(2);
  expect(complete.entries.every((e) => e.size !== null)).toBe(true);

  const other = sparseVault(512);
  const original = await other.store.refresh();
  await other.client.writeFile("new.md", "# New");
  vi.mocked(other.client.statEntry!).mockImplementationOnce(async () => {
    other.client.rootPath = "/another";
    return null;
  });
  await expect(other.store.refresh({ changedPaths: ["new.md"] })).rejects.toThrow(/root changed/);
  expect(original.entries.some((e) => e.path === "new.md")).toBe(false);
});

it("preserves stable directory-first order for both incremental insert and batch sort, even on collation ties", () => {
  const entry = fc.record({
    kind: fc.constantFrom("file" as const, "directory" as const),
    path: fc.constantFrom("Å", "A\u030a", "中文", "A", "a", "课本/第一页.md", "课本外"),
    name: fc.string({ maxLength: 4 }), size: fc.nat(), mtime: fc.constant(null),
  });
  fc.assert(fc.property(fc.array(entry), fc.array(entry, { maxLength: 32 }), (before, incoming) => {
    const initial = sortVaultEntries(before);
    expect(insertVaultEntries(initial.slice(), incoming)).toEqual(sortVaultEntries(initial.concat(incoming)));
  }), { numRuns: 100 });
});
