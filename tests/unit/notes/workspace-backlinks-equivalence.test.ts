import fc from "fast-check";
import { expect, it } from "vitest";
import type { NoteDocument } from "@/features/notes/documents/document-types";
import { selectDocumentBacklinks } from "@/features/notes/workspace/workspace-selectors";

it("finds the first document for each backlink without changing sequence, duplicates, or identity", () => {
  const path = fc.integer({ min: 0, max: 15 }).map(id => `${id}.md`);
  const note = fc.record({ path, backlinks: fc.array(path, { maxLength: 25 }) });
  fc.assert(fc.property(fc.array(note, { maxLength: 30 }), fc.option(path), (rows, activePath) => {
    const documents: NoteDocument[] = rows.map(({ path, backlinks }) => ({
      path, fileName: path, basename: path.slice(0, -3), frontmatter: {}, mtime: null, rawSource: "",
      parsed: { backlinks, embeds: [], headings: [], links: [], tags: [], tasks: [], title: null, wordCount: 0 },
    }));
    const active = documents.find(doc => doc.path === activePath);
    const expected = (active?.parsed.backlinks ?? []).map(path => documents.find(doc => doc.path === path)).filter(Boolean);
    const actual = selectDocumentBacklinks(documents, { activePath });
    expect(actual).toHaveLength(expected.length);
    expected.forEach((doc, i) => expect(actual[i]).toBe(doc));
  }), { seed: 765942, numRuns: 500 });
});
