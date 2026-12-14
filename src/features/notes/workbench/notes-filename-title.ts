import {
  NEW_NOTE_BODY_PLACEHOLDER,
  parseEditableNoteSource,
} from "@/features/notes/documents/note-editing-source";

function explicitTitle(path: string, rawSource: string): string | null | undefined {
  // A BOM or a change of line endings is not a title edit. Use the editor's
  // own title rules: YAML title or leading H1, never a body section heading.
  const source = rawSource.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const note = parseEditableNoteSource(source, path);
  if (note.retained?.invalid) return undefined;
  return note.titleStorage === "virtual" ? null : note.title;
}

export function getEditedFilenameTitle(
  path: string,
  before: string,
  edited: string,
  settled: string,
): string | null {
  if (before === edited) return null;
  const title = explicitTitle(path, edited);
  if (!title || title === NEW_NOTE_BODY_PLACEHOLDER) return null;
  // Invalid intermediate YAML must never cause a filesystem rename.
  const previous = explicitTitle(path, before);
  if (previous === undefined || previous === title) return null;
  // A newer external version or conflict resolution can supersede this edit.
  if (settled !== edited && title !== explicitTitle(path, settled)) return null;
  return title;
}
