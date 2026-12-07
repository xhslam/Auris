import type { NoteDocument } from "@/features/notes/documents/document-types";
import type { NotesWorkspaceState } from "@/features/notes/workspace/workspace-types";

export function selectActiveDocument(
  documents: NoteDocument[],
  state: Pick<NotesWorkspaceState, "activePath">,
) {
  return documents.find((document) => document.path === state.activePath) ?? null;
}

export function selectOpenDocuments(
  documents: NoteDocument[],
  state: Pick<NotesWorkspaceState, "openTabs">,
) {
  return state.openTabs
    .map((path) => documents.find((document) => document.path === path) ?? null)
    .filter((document): document is NoteDocument => document !== null);
}

export function selectDocumentBacklinks(
  documents: NoteDocument[],
  state: Pick<NotesWorkspaceState, "activePath">,
) {
  const activeDocument = selectActiveDocument(documents, state);

  if (!activeDocument) {
    return [];
  }

  const paths = activeDocument.parsed.backlinks;
  // A few direct lookups cost less than indexing the entire vault.
  if (paths.length <= 24) {
    return paths
      .map(path => documents.find(document => document.path === path))
      .filter((document): document is NoteDocument => document !== undefined);
  }

  const firstByPath = new Map<string, NoteDocument>();
  for (const document of documents) {
    if (!firstByPath.has(document.path)) firstByPath.set(document.path, document);
  }
  const backlinks: NoteDocument[] = [];
  for (const path of paths) {
    const document = firstByPath.get(path);
    if (document) backlinks.push(document);
  }
  return backlinks;
}
