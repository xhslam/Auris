"use client";

import { useLayoutEffect, useRef } from "react";
import { NotesImagePreview } from "./notes-image-preview";
import { NotesImageViewer } from "./notes-image-viewer";
import type { NotesInspectedImage } from "./notes-image-actions";

/** VMark ImageViewer/QuickLook, xiaolai/vmark @ 1c9d5b60bbdb8496f014ef525e0d408734cc6e20 (ISC).
 * Unlike the Tauri overlay, Electron uses a native dialog top layer and existing Vault URLs.
 */
export function NotesImageInspection({
  image,
  onClose,
  onStep,
  returnFocus,
}: {
  image: NotesInspectedImage;
  onClose: () => void;
  onStep: (delta: number) => void;
  returnFocus: HTMLElement | null;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previous = returnFocus ?? document.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLButtonElement>("[data-notes-image-close]")?.focus({ preventScroll: true });
    return () => {
      if (dialog.open) dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [returnFocus]);
  return (
    <dialog
      aria-label={image.kind === "file" ? "快速查看图片" : "查看正文图片"}
      className="notes-v2__image-inspection"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onKeyDown={(event) => {
        if (image.kind !== "file" || event.defaultPrevented || event.nativeEvent.isComposing) return;
        const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1
          : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
        if (step) {
          event.preventDefault();
          event.stopPropagation();
          onStep(step);
        } else if (event.key === " " && !event.repeat) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      ref={dialogRef}
    >
      <div className="notes-v2__image-inspection-content">
        {image.kind === "file"
          ? <NotesImagePreview key={image.path} path={image.path} onClose={onClose} />
          : <NotesImageViewer source={image.source} name={image.name} alt={image.alt} onClose={onClose} />}
      </div>
    </dialog>
  );
}
