"use client";

import { useEffect, useState } from "react";
import { resolveMarkdownImageSource } from "@/features/notes/editor/code-block-preview";
import { NotesImageViewer } from "./notes-image-viewer";

import { getDesktopBridge } from "@/platform/desktop/desktop-runtime";

export { isNotesImagePath } from "./notes-image-actions";

export function NotesImagePreview({ path, onClose }: { path: string; onClose: () => void }) {
  const [revision, setRevision] = useState(0);
  // VMark MediaViewer's per-file invalidation, via the existing Auris Vault notifications.
  // No duplicate stat/read or broad remount on unrelated note saves.
  useEffect(() => getDesktopBridge()?.vault.onDidChange((change) => {
    if (change?.paths.includes(path)) setRevision((value) => value + 1);
  }), [path]);
  // The existing Vault resolver decodes exactly once; the input here is a literal filename.
  const source = resolveMarkdownImageSource(path.split("/").map(encodeURIComponent).join("/"), null, revision);
  return (
    <NotesImageViewer
      source={source}
      showTransparencyGrid
      name={path.split("/").at(-1) ?? path}
      onClose={onClose}
      onRetry={source ? () => setRevision((value) => value + 1) : undefined}
    />
  );
}
