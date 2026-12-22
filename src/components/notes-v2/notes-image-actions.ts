import type { MouseEvent } from "react";

// Only formats the existing Chromium Vault protocol can display.
export function isNotesImagePath(path: string) {
  return /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i.test(path);
}

const editorImage = ".notes-v2__editor-host--wysiwyg .ProseMirror img";
const readOnlyImage = ".notes-v2__cm-image-preview-media, .notes-v2__reading-pane--remark img, .notes-v2__wechat-preview-canvas img";
export type NotesInspectedImage =
  | { kind: "file"; path: string; siblings: readonly string[] }
  | { kind: "embed"; source: string; name: string; alt: string };

export function getNotesImageAction(event: MouseEvent<HTMLElement>, gesture: "view" | "menu") {
  if (!(event.target instanceof HTMLImageElement) || event.defaultPrevented) return null;
  const image = event.target;
  const rich = image.matches(editorImage);
  if ((!rich && !image.matches(readOnlyImage)) || image.hidden) return null;
  // Plain clicks in the editor still select the image or follow its link.
  // Source preview has no editable image node. Preserve linked-image behaviour there too.
  if (gesture === "view" && (
    event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey ||
    (!event.altKey && (rich || image.closest("a[href]")))
  )) return null;
  const source = image.getAttribute("src");
  // Use the exact source already resolved for the owning document. Do not rebase it
  // against the active document, fetch the anchor's href or start pending lazy loads.
  if (!source) return null;
  return { kind: "embed", source, name: image.alt || image.title || "正文图片", alt: image.alt } as const;
}
