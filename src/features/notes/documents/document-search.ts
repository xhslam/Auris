import type { NoteDocument } from "@/features/notes/documents/document-types";

export type ParsedSearchQuery = {
  tagFilters: string[];
  textTerms: string[];
};

export type DocumentTagSummary = {
  count: number;
  tag: string;
};

function stripTagPrefix(value: string) {
  return value.replace(/^#+/, "").trim();
}

export function parseSearchQuery(query: string): ParsedSearchQuery {
  const tagFilters: string[] = [];
  const textTerms: string[] = [];

  query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .forEach((token) => {
      const lower = token.toLowerCase();

      if (lower.startsWith("tag:")) {
        const value = stripTagPrefix(token.slice(4)).toLowerCase();

        if (value) {
          tagFilters.push(value);
        }

        return;
      }

      if (token.startsWith("#") && token.length > 1) {
        const value = stripTagPrefix(token).toLowerCase();

        if (value) {
          tagFilters.push(value);
        }

        return;
      }

      textTerms.push(lower);
    });

  return { tagFilters, textTerms };
}

export type SearchableDocument = {
  bodyLower: string;
  headingsLower: string[];
  pathLower: string;
  tagsLower: string[];
  tagSetLower: Set<string>;
  titleLower: string;
};

const searchableCache = new WeakMap<NoteDocument, SearchableDocument>();

export function getSearchableDocument(document: NoteDocument): SearchableDocument {
  let cached = searchableCache.get(document);
  if (!cached) {
    const tagsLower = document.parsed.tags.map((tag) => tag.toLowerCase());
    cached = {
      bodyLower: document.rawSource.toLowerCase(),
      headingsLower: document.parsed.headings.map((heading) => heading.text.toLowerCase()),
      pathLower: document.path.toLowerCase(),
      tagsLower,
      tagSetLower: new Set(tagsLower),
      titleLower: (document.parsed.title ?? "").toLowerCase(),
    };
    searchableCache.set(document, cached);
  }
  return cached;
}

function scoreMatch(document: SearchableDocument, { tagFilters, textTerms }: ParsedSearchQuery) {
  for (const tag of tagFilters) {
    if (!document.tagSetLower.has(tag)) return -1;
  }

  let score = 0;
  for (const term of textTerms) {
    const weight = (document.titleLower.includes(term) ? 4 : 0) +
      (document.headingsLower.some(heading => heading.includes(term)) ? 2 : 0) +
      (document.tagsLower.some(tag => tag.includes(term)) ? 2 : 0) +
      (document.pathLower.includes(term) ? 1 : 0) +
      (document.bodyLower.includes(term) ? 1 : 0);
    if (!weight) return -1;
    score += weight;
  }
  return score;
}

export function searchDocuments(documents: NoteDocument[], query: string) {
  const parsed = parseSearchQuery(query);
  if (parsed.tagFilters.length === 0 && parsed.textTerms.length === 0) return documents;

  // All tag-matching documents have the same tag bonus. Group by text score
  // and keep vault order within a score, rather than sorting every match.
  const byScore = new Map<number, NoteDocument[]>();
  for (const document of documents) {
    const score = scoreMatch(getSearchableDocument(document), parsed);
    if (score < 0) continue;
    const bucket = byScore.get(score);
    if (bucket) bucket.push(document);
    else byScore.set(score, [document]);
  }
  if (byScore.size <= 1) return byScore.values().next().value ?? [];
  const results: NoteDocument[] = [];
  for (const [, bucket] of [...byScore].sort(([left], [right]) => right - left)) {
    for (const document of bucket) results.push(document);
  }
  return results;
}

export function collectDocumentTags(
  documents: NoteDocument[],
): DocumentTagSummary[] {
  const counts = new Map<string, DocumentTagSummary>();

  documents.forEach((document) => {
    const seen = new Set<string>();

    document.parsed.tags.forEach((tag) => {
      const key = tag.toLowerCase();

      if (seen.has(key)) {
        return;
      }

      seen.add(key);
      const existing = counts.get(key);

      if (existing) {
        existing.count += 1;
        return;
      }

      counts.set(key, { count: 1, tag });
    });
  });

  return Array.from(counts.values()).sort((left, right) =>
    left.tag.localeCompare(right.tag),
  );
}
