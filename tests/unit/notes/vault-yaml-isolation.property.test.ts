import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { createNoteDocument } from "@/features/notes/documents/document-repository";
import { parseFrontmatterDocument } from "@/features/notes/documents/frontmatter";
import { composeEditableNoteSource, parseEditableNoteSource, parseVisibleNoteBody } from "@/features/notes/documents/note-editing-source";
import { setNoteTags } from "@/features/notes/documents/note-tags";
import { buildRenameNotePlan } from "@/features/notes/documents/rename-note-plan";
import { parseMarkdownNote, serializeMarkdownNote } from "@/features/notes/markdown-codec";
import { createVaultStore } from "@/features/notes/vault/vault-store";
import type { VaultClient } from "@/features/notes/vault/vault-types";
import { getEditedFilenameTitle } from "@/features/notes/workbench/notes-filename-title";
import { saveNoteToVault } from "@/features/notes/workbench/notes-save-to-vault";

const errorLine = "description: Example catalog: sample";
const broken = fc.constantFrom(
  errorLine,
  "description: [unfinished",
  "name: repeated",
  "name2: *missing",
  "loop: &loop [*loop]",
  "map: { child: [1 }",
);
const eol = fc.constantFrom("\r\n", "\n");
const bom = fc.constantFrom("", "\uFEFF");
const letters = fc.stringMatching(/^[a-z]{2,16}$/);
const path = "fixtures/catalog/SKILL.md";
const header = (line: string, nl = "\n", prefix = "") =>
  prefix + ["---", "name: sample", line, "# 中文API [[old]]", "tags: [hidden]", "---", ""].join(nl);

function vault(files: Map<string, string>): VaultClient {
  return {
    rootPath: "C:/test",
    listEntries: async () => [...files].map(([path, source]) => ({
      kind: "file", path, name: path.split("/").at(-1)!, size: source.length,
      mtime: "2026-12-14T00:00:00.000Z",
    })),
    readFile: async (path) => files.get(path) ?? null,
    writeFile: async (path, text) => { files.set(path, text); },
    deleteEntry: vi.fn(), createDirectory: vi.fn(), moveEntry: vi.fn(),
    renameEntry: vi.fn(), subscribeToChanges: () => () => undefined,
  };
}

describe("isolated note frontmatter during edit and save", () => {
  it("does not let a sibling's invalid YAML abort a saved note's link-aware rename", async () => {
    const prefix = header(errorLine);
    const files = new Map([["old.md", "# Old"], [path, prefix + "# Guide\n[[old]]"]]);
    const client = vault(files);
    const store = createVaultStore(client);
    await store.refresh({ eagerPaths: ["old.md"] });
    const saved = await saveNoteToVault(client, {
      expectedRawSource: "# Old", path: "old.md", rawSource: "# New", saveType: "auto",
    });
    expect(saved.status).toBe("saved");
    expect(files.get("old.md")).toBe("# New");
    expect(() => parseFrontmatterDocument(prefix)).toThrow(/Nested mappings.*line 2, column 14/);
    const snapshot = await store.refresh({ loadAll: true });
    expect(snapshot.documents).toHaveLength(2);
    const plan = buildRenameNotePlan(snapshot.documents, {
      path: "old.md", nextTitle: "New", preserveTitle: true,
    });
    expect(plan.writes).toContainEqual({ path, rawSource: prefix + "# Guide\n[[new]]" });
    expect(files.get(path)).toBe(prefix + "# Guide\n[[old]]");
  });

  it("keeps malformed metadata opaque while indexing and editing the real body", () => {
    fc.assert(fc.property(broken, eol, bom, letters, (line, nl, mark, title) => {
      const prefix = header(line, nl, mark);
      const rawSource = prefix + "# " + title + nl + "hello [[seen]] #visible";
      const doc = createNoteDocument({ path, rawSource, mtime: null });
      expect(doc.rawSource).toBe(rawSource);
      expect(doc.frontmatter).toEqual({});
      expect(doc.invalidFrontmatter).toBe(true);
      expect(() => setNoteTags(rawSource, ["new"])).toThrow(/未修改标签/);
      expect(doc.parsed.title).toBe(title);
      expect(doc.parsed.tags).toEqual(["visible"]);
      expect(doc.parsed.links.map(link => link.target)).toEqual(["seen"]);
      const source = parseEditableNoteSource(rawSource, path);
      const edited = composeEditableNoteSource(source, { title, bodySource: source.bodySource + "!" });
      expect(edited).toBe(rawSource + "!");
      expect(getEditedFilenameTitle(path, "# Before", edited, edited)).toBeNull();
      expect(getEditedFilenameTitle(path, edited, "# Fixed", "# Fixed")).toBeNull();
      const page = parseMarkdownNote({ fileName: "SKILL.md", markdown: rawSource })!;
      expect(serializeMarkdownNote(page)).toBe(rawSource);
    }));
  });

  it("keeps opaque bytes through auto/manual save and rejects concurrent disk changes", async () => {
    await fc.assert(fc.asyncProperty(broken, eol, bom, letters, fc.boolean(), async (line, nl, mark, text, auto) => {
      const prefix = header(line, nl, mark);
      const source = prefix + "text";
      const files = new Map([[path, source]]);
      const client = vault(files);
      const edited = composeEditableNoteSource(parseEditableNoteSource(source, path), {
        title: "SKILL", bodySource: text,
      });
      const input = { expectedRawSource: source, path, rawSource: edited, saveType: auto ? "auto" as const : "manual" as const };
      await saveNoteToVault(client, input);
      expect(files.get(path)).toBe(prefix + text);
      files.set(path, "external change");
      expect((await saveNoteToVault(client, input)).status).toBe("conflict");
      expect(files.get(path)).toBe("external change");
    }), { numRuns: 40 });
  });

  it("protects nested fences, closed-at-EOF blocks, and valid metadata after repair", () => {
    fc.assert(fc.property(eol, bom, letters, (nl, mark, text) => {
      const prefix = header(errorLine, nl, mark);
      const body = header("description: ordinary", nl) + text;
      const editable = parseEditableNoteSource(prefix + body, path);
      expect(composeEditableNoteSource(editable, parseVisibleNoteBody(body, path))).toBe(prefix + body);

      const eof = parseEditableNoteSource(prefix.slice(0, -nl.length), path);
      expect(composeEditableNoteSource(eof, { title: eof.title, bodySource: text })).toBe(prefix + text);
      const valid = header('description: "valid: value"', nl, mark);
      const doc = createNoteDocument({ rawSource: valid + text, mtime: null, path });
      expect(doc.invalidFrontmatter).toBeFalsy();
      expect(doc.frontmatter.description).toBe("valid: value");
      expect(doc.parsed.tags).toEqual(["hidden"]);
      const repaired = parseEditableNoteSource(doc.rawSource, path);
      expect(composeEditableNoteSource(repaired, {
        title: repaired.title, bodySource: text + "!",
      })).toBe(valid + text + "!");
      expect(parseFrontmatterDocument(setNoteTags(doc.rawSource, ["new"])).frontmatter.tags).toEqual(["new"]);
    }));
  });

  it("does not hide real IO failures", async () => {
    const client = vault(new Map([[path, "original"]]));
    client.writeFile = async () => { throw new Error("ENOSPC"); };
    await expect(saveNoteToVault(client, {
      path, expectedRawSource: "original", rawSource: header(errorLine) + "body", saveType: "auto",
    })).rejects.toThrow("ENOSPC");
    client.readFile = async () => { throw new Error("EACCES"); };
    await expect(createVaultStore(client).refresh({ loadAll: true })).rejects.toThrow("EACCES");
  });
});
