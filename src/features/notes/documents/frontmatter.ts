import YAML from "yaml";

export type ParsedFrontmatterDocument = {
  bodySource: string;
  frontmatter: Record<string, unknown>;
  rawFrontmatter: string | null;
};

type NoteSource = ParsedFrontmatterDocument & {
  prefix: string;
  invalidFrontmatter: boolean;
};

// Like VMark's frontmatter atom, keep the original block outside the editable
// body. The prefix includes both fences, the BOM and the exact newline bytes.
export function splitFrontmatterBlock(source: string) {
  const opening = /^\uFEFF?---\r?\n/u.exec(source);
  if (!opening) return null;
  const closing = /^---(?:\r?\n|$)/gmu;
  closing.lastIndex = opening[0].length;
  const end = closing.exec(source);
  if (!end) return null;
  return {
    prefix: source.slice(0, closing.lastIndex),
    rawFrontmatter: source.slice(opening[0].length, end.index).replace(/\r?\n$/u, ""),
    bodySource: source.slice(closing.lastIndex),
  };
}

export function joinFrontmatter(prefix: string, body: string) {
  if (prefix && body && !prefix.endsWith("\n")) {
    return prefix + (prefix.includes("\r\n") ? "\r\n" : "\n") + body;
  }
  return prefix + body;
}

// Only metadata decoding is recoverable. File reads, Markdown indexing and
// disk writes remain outside this boundary. Never trust a partial YAML tree.
export function readNoteSource(source: string, strict = false): NoteSource {
  const block = splitFrontmatterBlock(source);
  if (!block) {
    return { bodySource: source, frontmatter: {}, rawFrontmatter: null, prefix: "", invalidFrontmatter: false };
  }
  try {
    const doc = YAML.parseDocument(block.rawFrontmatter, { uniqueKeys: true });
    if (doc.errors.length) throw doc.errors[0];
    const parsed = doc.toJS({ maxAliasCount: 100 });
    // Alias cycles are legal YAML but unsuitable for the JSON-backed index.
    if (block.rawFrontmatter.includes("*")) JSON.stringify(parsed);
    if (!doc.contents || YAML.isMap(doc.contents)) {
      return { ...block, frontmatter: parsed ?? {}, invalidFrontmatter: false };
    }
  } catch (error) {
    if (strict || !(
      error instanceof YAML.YAMLError ||
      error instanceof ReferenceError || // unresolved or excessive aliases
      error instanceof RangeError ||
      (error instanceof TypeError && /circular|cyclic/i.test(error.message))
    )) throw error;
  }
  return { ...block, frontmatter: {}, invalidFrontmatter: true };
}

// Validation and explicit metadata operations must still reject broken YAML.
export function parseFrontmatterDocument(source: string): ParsedFrontmatterDocument {
  const { bodySource, rawFrontmatter, frontmatter } = readNoteSource(source, true);
  return { bodySource: bodySource.trim(), rawFrontmatter, frontmatter };
}
