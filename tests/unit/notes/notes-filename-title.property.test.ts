import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { getEditedFilenameTitle } from "@/features/notes/workbench/notes-filename-title";

const path = "imports/archive-id.md";
const word = fc.stringMatching(/^[A-Za-z]{1,16}$/);
const note = (title: string, body: string, yaml: boolean) => yaml
  ? `---\ntitle: "${title}"\n---\n# Section\n\n${body}`
  : `# ${title}\n\n${body}`;

describe("automatic filename changes", () => {
  it("never treats a body-only edit as permission to rename an imported file", () => {
    fc.assert(fc.property(word, fc.string(), fc.string(), fc.boolean(), fc.boolean(), (title, a, b, yaml, windows) => {
      const before = note(title, a, yaml);
      const edited = note(title, b, yaml);
      const stored = windows ? "\uFEFF" + before.replaceAll("\n", "\r\n") : before;
      expect(getEditedFilenameTitle(path, stored, edited, edited)).toBeNull();
    }));
  });

  it("only acts on the explicitly edited title when that same title survives settlement", () => {
    fc.assert(fc.property(fc.uniqueArray(word, { minLength: 3, maxLength: 3 }), fc.boolean(), ([a, b, c], yaml) => {
      const before = note(a, "body", yaml);
      const edited = note(b, "next body", yaml);
      expect(getEditedFilenameTitle(path, before, edited, note(b, "normalized", yaml))).toBe(b);
      expect(getEditedFilenameTitle(path, before, edited, note(c, "external", yaml))).toBeNull();
      expect(getEditedFilenameTitle(path, before, before, before)).toBeNull();
    }));
  });

  it("ignores virtual section headings and malformed metadata but accepts a newly named note", () => {
    expect(getEditedFilenameTitle(path, "body\n## One", "body\n## Two", "body\n## Two")).toBeNull();
    const broken = "---\ntitle: [broken\n---\n# Changed\n";
    expect(getEditedFilenameTitle(path, "# Old", broken, broken)).toBeNull();
    expect(getEditedFilenameTitle(path, "blank", "# Chosen", "# Chosen")).toBe("Chosen");
  });
});
