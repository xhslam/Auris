import {
  createNoteBlock,
  createNotePage,
  createStableNoteIdFromFileName,
  getDefaultNoteIcon,
  sanitizeNoteFileName,
} from "@/features/notes/note-model";
import type { NoteBlock, NotePage } from "@/features/notes/note-types";
import YAML from "yaml";
import { joinFrontmatter, readNoteSource } from "@/features/notes/documents/frontmatter";

type ParseMarkdownNoteInput = {
  fileName: string;
  markdown: string;
  relativePath?: string;
  updatedAt?: string;
};

function renderFrontmatterScalar(value: unknown, options?: { quoteStrings?: boolean }) {
  if (typeof value === "string") {
    if (options?.quoteStrings === false) {
      return value;
    }

    return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  return JSON.stringify(value);
}

function renderFrontmatterEntry(key: string, value: unknown) {
  if (Array.isArray(value)) {
    return [
      `${key}:`,
      ...value.map((item) => `  - ${renderFrontmatterScalar(item, { quoteStrings: false })}`),
    ];
  }

  if (value && typeof value === "object") {
    return YAML.stringify({ [key]: value }).trimEnd().split("\n");
  }

  return [
    `${key}: ${renderFrontmatterScalar(value, {
      quoteStrings: key !== "type",
    })}`,
  ];
}

function createCompatBlocks(markdownBody: string) {
  const trimmed = markdownBody.trim();
  const blocks: NoteBlock[] = [];

  if (!trimmed) {
    return [createNoteBlock("paragraph", "")];
  }

  const lines = trimmed.split("\n");
  const paragraphBuffer: string[] = [];

  function flushParagraph() {
    const text = paragraphBuffer.join(" ").trim();

    if (!text) {
      return;
    }

    blocks.push(createNoteBlock("paragraph", text));
    paragraphBuffer.length = 0;
  }

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (!line) {
      flushParagraph();
      continue;
    }

    if (line.startsWith("## ")) {
      flushParagraph();
      blocks.push(createNoteBlock("heading", line.slice(3).trim()));
      continue;
    }

    if (line === "---") {
      flushParagraph();
      blocks.push(createNoteBlock("divider"));
      continue;
    }

    if (line.startsWith("- [ ] ")) {
      flushParagraph();
      blocks.push({
        ...createNoteBlock("todo", line.slice(6).trim()),
        checked: false,
      });
      continue;
    }

    if (line.startsWith("- [x] ") || line.startsWith("- [X] ")) {
      flushParagraph();
      blocks.push({
        ...createNoteBlock("todo", line.slice(6).trim()),
        checked: true,
      });
      continue;
    }

    if (line.startsWith("- ")) {
      flushParagraph();
      blocks.push(createNoteBlock("bullet", line.slice(2).trim()));
      continue;
    }

    if (line.startsWith("> ")) {
      flushParagraph();
      blocks.push(createNoteBlock("quote", line.slice(2).trim()));
      continue;
    }

    paragraphBuffer.push(line);
  }

  flushParagraph();

  return blocks.length > 0 ? blocks : [createNoteBlock("paragraph", "")];
}

function extractTitleFromBody(body: string) {
  return body
    .split("\n")
    .find((line) => line.trim().startsWith("# "))
    ?.trim()
    .slice(2)
    .trim();
}

function stripH1FromBody(body: string, title?: string) {
  const lines = body.split("\n");

  if (!lines[0]?.trim().startsWith("# ")) {
    return body.trim();
  }

  const headingText = lines[0].trim().slice(2).trim();

  if (title && headingText !== title.trim()) {
    return body.trim();
  }

  return lines.slice(1).join("\n").trim();
}

export function serializeMarkdownNote(page: NotePage) {
  if (page.opaqueFrontmatter) {
    if (page.title !== page.opaqueFrontmatter.title || Object.keys(page.frontmatter ?? {}).length) {
      throw new Error("笔记元数据格式有误，未修改元数据。");
    }
    return joinFrontmatter(page.opaqueFrontmatter.prefix, page.markdownBody);
  }
  const coreKeys = new Set(["icon", "id", "title", "updatedAt"]);
  const additionalFrontmatter = Object.entries(page.frontmatter ?? {})
    .filter(([key]) => !coreKeys.has(key))
    .map(([key, value]) => renderFrontmatterEntry(key, value))
    .flat();
  const metadata = [
    "---",
    ...additionalFrontmatter,
    `id: "${page.id}"`,
    `title: "${page.title.replace(/"/g, '\\"')}"`,
    `icon: "${page.icon.replace(/"/g, '\\"')}"`,
    `updatedAt: "${page.updatedAt}"`,
    "---",
    "",
    `# ${page.title}`,
    "",
  ];

  return [...metadata, page.markdownBody.trim()].join("\n").trimEnd() + "\n";
}

export function parseMarkdownNote({
  fileName,
  markdown,
  relativePath,
  updatedAt,
}: ParseMarkdownNoteInput): NotePage | null {
  const trimmed = markdown.trim();

  if (!trimmed) {
    return null;
  }

  const { bodySource, frontmatter, invalidFrontmatter, prefix } = readNoteSource(markdown);
  const body = bodySource.trim();
  const text = (key: string) => typeof frontmatter[key] === "string" ? frontmatter[key] : undefined;
  const fallbackTitle = extractTitleFromBody(body);
  const resolvedTitle = text("title") ?? fallbackTitle ?? fileName.replace(/\.md$/i, "");
  const markdownBody = invalidFrontmatter ? bodySource : stripH1FromBody(body, resolvedTitle);

  const page = createNotePage({
    blocks: createCompatBlocks(markdownBody),
    fileName,
    frontmatter,
    icon: text("icon") ?? getDefaultNoteIcon(),
    id: text("id") ?? createStableNoteIdFromFileName(fileName),
    markdownBody,
    relativePath: relativePath ?? fileName,
    title: resolvedTitle,
    // 文件系统修改时间代表 Vault 中真实的最近变更；无法取得时才回退到
    // Auris frontmatter，避免普通 Markdown 在每次扫描时都被标记成“刚更新”。
    updatedAt: updatedAt ?? text("updatedAt"),
  });
  if (invalidFrontmatter) page.opaqueFrontmatter = { prefix, title: page.title };
  return page;
}

export function createMarkdownFileName(title: string, id: string) {
  const slug = sanitizeNoteFileName(title);
  return `${slug}--${id}.md`;
}
