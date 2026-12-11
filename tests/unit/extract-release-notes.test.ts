import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { extractReleaseNotes } = require("../../scripts/extract-release-notes.cjs") as {
  extractReleaseNotes: (markdown: string, version: string) => string;
};

describe("versioned changelog", () => {
  it("includes subsections and ignores version-looking headings inside fences", () => {
    const input = [
      "# Changes", "## [1.2.3] - 2026-12-11", "### Fixed", "- Save before restart",
      "```md", "## 2.0.0", "```", "## 1.2.2", "- Older", "",
    ].join("\r\n");
    expect(extractReleaseNotes(input, "1.2.3")).toBe(
      "### Fixed\n- Save before restart\n```md\n## 2.0.0\n```",
    );
  });

  it("fails closed on missing, empty, duplicate, or prerelease versions", () => {
    expect(() => extractReleaseNotes("## Unreleased\n- changes", "1.2.3")).toThrow();
    expect(() => extractReleaseNotes("## 1.2.3\n", "1.2.3")).toThrow();
    expect(() => extractReleaseNotes("## 1.2.3\n- A\n## 1.2.3\n- B", "1.2.3")).toThrow();
    expect(() => extractReleaseNotes("## 1.2.3\n- Good", "1.2.3-alpha")).toThrow();
  });
});
