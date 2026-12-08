import { writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createVaultStore } from "@/features/notes/vault/vault-store";
import type { VaultClient, VaultEntry, VaultListingMetadata, VaultSnapshot } from "@/features/notes/vault/vault-types";

const output = process.env.AURIS_COLD_BENCH_RESULT;
it.skipIf(!output)("times a ready document with a separately held slow default", async () => {
  const elapsed: number[] = [];
  const root = "/synthetic-cold-vault";
  const first = "aaa-held.md";
  const second = "aab-ready.md";
  const names = [first, second, ...Array.from({ length: 9998 }, (_, i) => `nested/${i}.md`)];
  const time = "2026-12-08T00:00:00.000Z";
  const makeEntry = (path: string, mode?: VaultListingMetadata): VaultEntry => ({
    kind: "file", path, name: path, mtime: mode === "names-only" ? null : time, size: mode === "names-only" ? null : 12,
  });
  for (let trial = 0; trial < 5; trial += 1) {
    const tree = Promise.withResolvers<VaultSnapshot>();
    const started = Promise.withResolvers<void>();
    const held = Promise.withResolvers<string>();
    const client: VaultClient = {
      rootPath: root, rootScopedIo: true,
      listEntries: async (_root, mode) => names.map((path) => makeEntry(path, mode)),
      statEntry: async (path) => makeEntry(path),
      readFile: async (path) => {
        if (path === first) {
          started.resolve();
          return held.promise;
        }
        return "# Ready text";
      },
      createDirectory: async () => {},
      deleteEntry: async () => {},
      moveEntry: async () => {},
      renameEntry: async () => {},
      subscribeToChanges: () => () => {},
      writeFile: async () => {},
    };
    const store = createVaultStore(client);
    const opening = store.refresh({ onInitialListing: tree.resolve });
    expect((await tree.promise).entries).toHaveLength(10000);
    await started.promise;
    const start = performance.now();
    const timeout = setTimeout(() => held.resolve("# Slow text"), 1500);
    try {
      const result = await store.loadDocuments([second]);
      elapsed.push(performance.now() - start);
      expect(result.documents.some((doc) => doc.path === second && doc.rawSource === "# Ready text")).toBe(true);
    } finally {
      clearTimeout(timeout);
      held.resolve("# Slow text");
      await opening;
      await store.loadDocuments([first]);
    }
  }
  const med = [...elapsed].sort((a, b) => a - b)[Math.floor(elapsed.length / 2)];
  writeFileSync(output!, JSON.stringify({ node: process.version, trialsMs: elapsed.map(t => +t.toFixed(2)), medianMs: +med.toFixed(2), holdMs: 1500, files: names.length }));
}, 30_000);
