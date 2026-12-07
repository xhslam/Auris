import { mkdtemp, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createVaultFileWalker } from "../../../electron/vault/vault-file-walker.cjs";
import { buildRenameNotePlan } from "@/features/notes/documents/rename-note-plan";
import { createVaultStore } from "@/features/notes/vault/vault-store";
import { safeWriteVaultFile } from "@/features/notes/vault/vault-safe-write";
import type { VaultClient } from "@/features/notes/vault/vault-types";

// Opt-in, serial benchmark with real files and production walker, excluding IPC/UI.
it.skipIf(process.env.AURIS_VAULT_DISK_BENCHMARK !== "1")("measures a 10k-note Vault", async () => {
  const root = await mkdtemp(join(tmpdir(), "auris-vault-benchmark-"));
  const note = (i: number) => `note-${String(i).padStart(5, "0")}`;
  const path = (i: number) => `folder-${i % 20}/${note(i)}.md`;
  const subject = path(2000);
  let statCalls = 0;
  let reads = 0;
  const walk = createVaultFileWalker({ stat: async (file) => { statCalls++; return stat(file); } });
  const client: VaultClient = {
    rootPath: root,
    listEntries: async () => (await walk(root)).map((entry) => ({
      kind: entry.isDirectory ? "directory" : "file", path: entry.relativePath,
      mtime: entry.mtime ?? null, size: entry.size ?? null, name: entry.fileName,
    })),
    statEntry: async (file) => {
      statCalls++;
      const metadata = await stat(join(root, file));
      return { kind: "file", path: file, name: file.split("/").at(-1)!,
        mtime: metadata.mtime.toISOString(), size: metadata.size };
    },
    readFile: (file) => { reads++; return readFile(join(root, file), "utf8"); },
    writeFile: (file, content) => writeFile(join(root, file), content),
    renameEntry: (from, to) => rename(join(root, from), join(root, to)),
    moveEntry: (from, to) => rename(join(root, from), join(root, to)),
    deleteEntry: (file) => rm(join(root, file)),
    createDirectory: async (dir) => { await mkdir(join(root, dir), { recursive: true }); },
    subscribeToChanges: () => () => {},
  };
  const store = createVaultStore(client);
  const rows: Array<Record<string, number | string>> = [];
  const measure = async (scenario: string, run: () => Promise<unknown>) => {
    reads = statCalls = 0;
    store.resetDebugStats();
    const t = performance.now();
    const cpu = process.cpuUsage();
    await run();
    const { user, system } = process.cpuUsage(cpu);
    const { parsedDocumentCount, backlinkDocumentVisits, listEntriesCalls } = store.getDebugStats();
    rows.push({ scenario, ms: +(performance.now() - t).toFixed(1), cpuMs: +((user + system) / 1000).toFixed(1),
      reads, statCalls, parsedDocumentCount, backlinkDocumentVisits, listEntriesCalls });
  };
  try {
    for (let i = 0; i < 20; i++) await client.createDirectory(`folder-${i}`);
    const text = "Example text for Notes performance measurements. ".repeat(5);
    for (let base = 0; base < 10_000; base += 100) {
      await Promise.all(Array.from({ length: 100 }, (_, offset) => {
        const i = base + offset;
        const link = i % 4 === 0 ? `\n\n[[${note((i + 1) % 10_000)}]]` : i === 1999 ? `\n\n[[${note(2000)}#section|label]]` : "";
        return client.writeFile(path(i), `# ${note(i)}\n\n${text}${link}\n`);
      }));
    }
    await store.refresh();
    await measure("first search", async () => {
      await store.loadDocuments(store.getSnapshot().entries.filter((entry) => entry.kind === "file").map((entry) => entry.path));
      expect(store.search("for Notes performance")).toHaveLength(10_000);
    });
    for (let i = 0; i < 6; i++) {
      for (const incremental of [false, true]) {
        const original = store.getSnapshot().documents.find((doc) => doc.path === subject)!.rawSource;
        await measure(incremental ? "save + path refresh" : "save + full refresh", async () => {
          const next = `${original}\nEdit ${i} ${incremental}\n`;
          expect((await safeWriteVaultFile(client, { path: subject, expectedRawSource: original, nextRawSource: next })).status).toBe("saved");
          const snapshot = await store.refresh(incremental ? { changedPaths: [subject] } : { eagerPaths: [subject] });
          expect(snapshot.documents.find((doc) => doc.path === subject)?.rawSource).toBe(next);
        });
        expect(statCalls).toBe(incremental ? 1 : 10_000);
        expect(store.getDebugStats().listEntriesCalls).toBe(incremental ? 0 : 1);
        expect(reads).toBe(2); // baseline check and refreshed content
      }
    }
    await measure("rename + refresh", async () => {
      const nextTitle = "renamed notebook";
      const preview = buildRenameNotePlan(store.getSnapshot().documents, { path: subject, nextTitle });
      const affected = preview.writes.map((write) => write.path === preview.nextPath ? subject : write.path);
      const { documents } = await store.refresh({ eagerPaths: [preview.nextPath, ...affected] });
      const plan = buildRenameNotePlan(documents, { path: subject, nextTitle });
      const baselines = new Map<string, string>();
      for (const write of plan.writes) {
        const source = write.path === plan.nextPath ? subject : write.path;
        const actual = await client.readFile(source);
        expect(actual).toBe(documents.find((doc) => doc.path === source)?.rawSource);
        baselines.set(write.path, actual!);
      }
      await client.renameEntry(subject, plan.nextPath);
      for (const write of plan.writes) {
        expect((await safeWriteVaultFile(client, { path: write.path, expectedRawSource: baselines.get(write.path)!, nextRawSource: write.rawSource })).status).toBe("saved");
      }
      expect((await store.refresh({ eagerPaths: [plan.nextPath] })).backlinks[plan.nextPath]).toEqual([path(1999)]);
    });
    const output = process.env.AURIS_VAULT_BENCHMARK_OUTPUT;
    if (output) await writeFile(output, JSON.stringify(rows, null, 2), "utf8");
    else console.log(JSON.stringify(rows));
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}, 60_000);
