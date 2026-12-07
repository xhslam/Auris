import fc from "fast-check";
import { expect, it } from "vitest";
import { parseSearchQuery, searchDocuments } from "@/features/notes/documents/document-search";
import type { NoteDocument } from "@/features/notes/documents/document-types";

const terms = ["a", "AB", "note", "TÉST", "é", "中", "🔎", "İ", "strasse"];
const word = fc.constantFrom(...terms);
const line = fc.array(word, { maxLength: 5 }).map(parts => parts.join(" "));

it("preserves match semantics, integer scoring, tie order and document identity", () => {
  const document = fc.record({ path: line, title: fc.option(line), body: line,
    tags: fc.array(word, { maxLength: 4 }), headings: fc.array(line, { maxLength: 4 }) });
  const query = fc.array(fc.oneof(word, word.map(s => `#${s}`), word.map(s => `TAG:#${s}`), fc.constantFrom("tag:", "#")), { maxLength: 8 })
    .map(parts => parts.join(" \t"));
  fc.assert(fc.property(fc.array(document, { maxLength: 15 }), query, (rows, query) => {
    const documents: NoteDocument[] = rows.map(row => ({
      path: row.path, fileName: row.path, basename: row.path, rawSource: row.body, frontmatter: {}, mtime: null,
      parsed: { title: row.title, tags: row.tags, headings: row.headings.map((text, i) => ({ slug: `h${i}`, text, depth: 2, line: i + 1 })),
        backlinks: [], embeds: [], links: [], tasks: [], wordCount: 0 },
    }));
    const { tagFilters, textTerms } = parseSearchQuery(query);
    const actual = searchDocuments(documents, query);
    if (!tagFilters.length && !textTerms.length) {
      expect(actual).toBe(documents);
      return;
    }
    const lower = (value: string) => value.toLowerCase();
    const expected = rows.flatMap((row, position) => {
      if (!tagFilters.every(filter => row.tags.map(lower).includes(filter))) return [];
      const groups = [[row.path], [row.title ?? ""], [row.body], row.tags, row.headings].map(values => values.map(lower));
      const weights = [1, 4, 1, 2, 2];
      const scores = textTerms.map(term => groups.reduce((score, values, index) =>
        score + (values.some(value => value.includes(term)) ? weights[index] : 0), 0));
      if (scores.includes(0)) return [];
      return [{ position, score: scores.reduce((sum, score) => sum + score, 0) }];
    }).sort((a, b) => b.score - a.score || a.position - b.position);
    expect(actual).toHaveLength(expected.length);
    expected.forEach(({ position }, index) => expect(actual[index]).toBe(documents[position]));
  }), { seed: 340600, numRuns: 400 });
});
