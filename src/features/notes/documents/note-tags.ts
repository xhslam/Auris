import YAML from "yaml";
import { readNoteSource } from "@/features/notes/documents/frontmatter";

const BOUNDARY = "---";

/**
 * Insert/replace the `tags` entry inside a note's YAML frontmatter while
 * leaving every other frontmatter key and the body untouched.
 *
 * Tags written here are searchable and shown in the Properties panel, but the
 * frontmatter block is stripped from both the rich-text and reading views, so
 * the visible note never changes. CJK tags are fully supported (unlike inline
 * `#tag`, which only matches ASCII).
 */
export function setNoteTags(rawSource: string, tags: string[]): string {
  const normalized = Array.from(
    new Set(tags.map((tag) => tag.trim().replace(/^#+/, "").trim()).filter(Boolean)),
  );

  const { rawFrontmatter, bodySource: body, invalidFrontmatter } = readNoteSource(rawSource);
  if (invalidFrontmatter) throw new Error("笔记元数据格式有误，未修改标签。");
  const bom = rawSource.startsWith("\uFEFF") ? "\uFEFF" : "";
  const newline = rawSource.includes("\r\n") ? "\r\n" : "\n";
  if (rawFrontmatter === null) {
    if (!normalized.length) return rawSource;
    const block = YAML.stringify({ tags: normalized }).trimEnd().replaceAll("\n", newline);
    const content = rawSource.slice(bom.length).replace(/^(?:\r?\n)+/, "");
    return bom + [BOUNDARY, block, BOUNDARY, "", content].join(newline);
  }

  const lines = rawFrontmatter.split(/\r?\n/);
  const kept: string[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    if (/^(tags|tag)\s*:/i.test(lines[index])) {
      // Drop this entry plus any indented list items that belong to it.
      let next = index + 1;
      while (next < lines.length && /^\s+\S/.test(lines[next])) {
        next += 1;
      }
      index = next - 1;
      continue;
    }
    kept.push(lines[index]);
  }

  const keptText = kept.join("\n").trim();
  const tagsBlock =
    normalized.length > 0 ? YAML.stringify({ tags: normalized }).replace(/\n+$/, "") : "";
  const nextFrontmatter = [keptText, tagsBlock].filter(Boolean).join("\n");

  if (!nextFrontmatter) {
    // Nothing left in the frontmatter — drop the block entirely.
    return bom + body.replace(/^(?:\r?\n)+/, "");
  }

  return bom + [BOUNDARY, nextFrontmatter.replaceAll("\n", newline), BOUNDARY, body].join(newline);
}
