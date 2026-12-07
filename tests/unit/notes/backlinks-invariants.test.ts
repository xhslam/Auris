import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildBacklinksIndex, buildTargetLookup, buildWikiLinkTargetIndex, updateBacklinksIndex } from "@/features/notes/documents/backlinks";
import type { NoteDocument } from "@/features/notes/documents/document-types";
import { createVaultStore } from "@/features/notes/vault/vault-store";
import { createLargeVaultFixture } from "../../fixtures/notes/create-large-vault-fixture";

const paths = ["a.md", "b.md", "c.md"] as const;
const targets = ["a", "b", "c", "missing"] as const;

function note(path: string, outgoing: string[] = [], alias?: string): NoteDocument {
  return {
    path, fileName: path.split("/").at(-1)!, basename: path.split("/").at(-1)!.slice(0, -3),
    formatId: "markdown", rawSource: "", mtime: null, frontmatter: alias ? { aliases: [alias] } : {},
    parsed: {
      backlinks: [], embeds: [], headings: [], tags: [], tasks: [], title: null,
      wordCount: 0, links: outgoing.map(target => ({ target, alias: null, heading: null })),
    },
  };
}

describe("Notes backlinks correctness", () => {
  it("matches an independent simple-path oracle, with exact source order and deduplication", () => {
    fc.assert(fc.property(fc.array(fc.tuple(fc.constantFrom(...paths), fc.array(fc.constantFrom(...targets), { maxLength: 6 })), { maxLength: 12 }), graph => {
      const docs = graph.map(([path, links]) => note(path, links));
      const expected = Object.fromEntries(graph.map(([targetPath]) => [targetPath, [...new Set(graph
        .filter(([sourcePath, links]) => sourcePath !== targetPath && links.some(link => `${link}.md` === targetPath))
        .map(([sourcePath]) => sourcePath))]]));
      expect(buildBacklinksIndex(docs)).toEqual(expected);
    }), { seed: 181973, numRuns: 300 });
  });

  it("recovers exact full-rebuild backlinks after vault edits; reuses them on body-only edits (18f36eb)", async () => {
    const edits = fc.array(fc.record({
      slot: fc.integer({ min: 0, max: 2 }),
      targets: fc.array(fc.constantFrom("a", "b", "c", "same", "name", "missing", "../a"), { maxLength: 4 }),
      alias: fc.constantFrom("same", "name", "别名"),
      kind: fc.constantFrom("write", "delete", "rename", "body"),
    }), { minLength: 1, maxLength: 8 });
    await fc.assert(fc.asyncProperty(edits, async operations => {
      const { client, entries, files } = createLargeVaultFixture({ fileCount: 0 });
      const write = (path: string, rawSource: string) => {
        files.set(path, rawSource);
        const existing = entries.findIndex(entry => entry.path === path);
        const entry = { path, kind: "file" as const, name: path.split("/").at(-1)!, mtime: new Date(entries.length + tick++).toISOString(), size: rawSource.length };
        if (existing < 0) entries.push(entry);
        else entries[existing] = entry;
      };
      let tick = 0;
      const slots = [...paths] as string[];
      slots.forEach((path, i) => write(path, `# Title ${i}\n\n[[${targets[(i + 1) % 3]}]]\n`));
      const store = createVaultStore(client);
      let previous = await store.refresh({ loadAll: true });
      for (const { slot, targets, alias, kind } of operations) {
        const path = slots[slot];
        const contents = files.get(path);
        if (kind === "body" && contents !== undefined) {
          write(path, `${contents}\nBody only.\n`);
        } else if (kind === "delete") {
          await client.deleteEntry(path);
        } else if (kind === "rename") {
          if (contents === undefined) continue;
          const newPath = path.includes("/") ? path.split("/").at(-1)! : `folder/${path}`;
          await client.deleteEntry(path);
          write(newPath, contents);
          slots[slot] = newPath;
        } else {
          write(path, `---\naliases: [${alias}]\n---\n# Title ${slot}\n\n${targets.map(target => `[[${target}]]`).join(" ")}\n`);
        }
        const current = await store.refresh({ loadAll: true });
        expect(current.backlinks).toEqual(buildBacklinksIndex(current.documents.filter(doc => doc.formatId === "markdown")));
        if (kind === "body" && contents !== undefined) expect(current.backlinks).toBe(previous.backlinks);
        previous = current;
      }
    }), { seed: 93618, numRuns: 80 });
  });

  it("exhausts all 64 directed graphs on three fixed notes in every order", () => {
    const orders = [
      ["a.md", "b.md", "c.md"], ["a.md", "c.md", "b.md"],
      ["b.md", "a.md", "c.md"], ["b.md", "c.md", "a.md"],
      ["c.md", "a.md", "b.md"], ["c.md", "b.md", "a.md"],
    ];
    for (const order of orders) {
      const edge = (source: number, target: number) => source * 2 + (target < source ? target : target - 1);
      for (let mask = 0; mask < 64; mask++) {
        const includes = (source: number, target: number) => source !== target && (mask & (1 << edge(source, target))) !== 0;
        const docs = order.map((path, source) => note(path, order.flatMap((targetPath, target) =>
          includes(source, target) ? [targetPath, targetPath.slice(0, -3)] : [])));
        const expected = Object.fromEntries(order.map((path, target) => [path, order.filter((_, source) => includes(source, target))]));
        expect(buildBacklinksIndex(docs)).toEqual(expected);
      }
    }
  });

  it("does not assume target lookup is invariant under document reordering", () => {
    const first = note("one/x.md");
    const second = note("two/x.md");
    const source = note("src.md", ["x"]);
    expect(buildBacklinksIndex([first, second, source])[first.path]).toEqual([source.path]);
    expect(buildBacklinksIndex([second, first, source])[first.path]).toEqual([]);
  });

  it("does not reuse a target resolver after distinct aliases collide in its fingerprint", () => {
    const previous = buildWikiLinkTargetIndex([note("note.md", [], "an")]);
    const fresh = buildWikiLinkTargetIndex([note("note.md", [], "c0")]);
    expect(fresh.version).toBe(previous.version); // the fingerprint alone is insufficient
    const next = buildWikiLinkTargetIndex([note("note.md", [], "c0")], previous);
    expect(next.resolver("an")).toBeNull();
    expect(next.resolver("c0")).toBe("note.md");
  });
});

it("keeps the existing index for body and link label edits under a stable lookup", () => {
  const out = fc.array(fc.constantFrom(...targets), { maxLength: 12 });
  fc.assert(fc.property(out, out, out, (a, b, c) => {
    const documents = [note("a.md", a), note("b.md", b), note("c.md", c)];
    const edited = documents.map(doc => ({
      ...doc,
      rawSource: "New text without changed targets.",
      parsed: { ...doc.parsed, links: doc.parsed.links.map(link => ({ ...link, alias: "label", heading: "section" })) },
    }));
    const previous = buildBacklinksIndex(documents);
    const next = updateBacklinksIndex(previous, {
      changedDocuments: edited,
      previousDocumentsByPath: new Map(documents.map(doc => [doc.path, doc])),
      targetLookup: buildTargetLookup(documents),
    });
    expect(next).toBe(previous);
    expect(next).toEqual(buildBacklinksIndex(edited));
  }), { seed: 115027, numRuns: 250 });
});
