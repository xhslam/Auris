"use client";

import { ArrowLeft, ArrowRight, Plus, X } from "@phosphor-icons/react";

import { useCallback } from "react";
import { NotesFileTree } from "@/components/notes-v2/notes-file-tree";
import { NotesWorkbenchPopover } from "@/components/notes-v2/notes-workbench-popover";
import { NOTES_UI_COPY } from "@/components/notes-v2/notes-ui-copy";
import type { NoteDocument } from "@/features/notes/documents/document-types";
import type { NotesDirectoryInfo } from "@/features/notes/note-types";
import type { VaultEntry } from "@/features/notes/vault/vault-types";

type NotesWorkbenchBottomLeftProps = {
  activeDocument: NoteDocument | null;
  activePath: string | null;
  activeImagePath?: string | null;
  imageTabs?: readonly string[];
  onCloseImageTab?: (path: string) => void;
  onReturnFromImage?: () => void;
  canGoBack?: boolean;
  canGoForward?: boolean;
  directoryInfo?: NotesDirectoryInfo;
  entries: VaultEntry[];
  onCopyPath?: (path: string) => void;
  onCreateNote?: () => void;
  onCreateNoteInPath?: (folderPath: string) => void;
  onCreateFolderInPath?: (parentPath: string) => void;
  onDeletePath?: (path: string, kind: "directory" | "file") => void;
  onGoBack?: () => void;
  onGoForward?: () => void;
  onRenamePath?: (path: string, kind: "directory" | "file") => void;
  onRevealPath?: (path: string) => void;
  onMovePath?: (sourcePath: string, targetFolderPath: string) => void;
  onOpenPath: (path: string) => void;
  onToggleExplorer?: () => void;
  onPickDirectory?: () => void;
  onReturnToFolder?: () => void;
  openPopover: "workspace" | null;
  returnFolderName?: string | null;
  setOpenPopover: (popover: "workspace" | null) => void;
};

function getDocumentTitle(document: NoteDocument | null) {
  return document?.parsed.title ?? document?.fileName ?? "Untitled-1";
}

export function NotesWorkbenchBottomLeft({
  activeDocument,
  activePath,
  activeImagePath,
  imageTabs = [],
  onCloseImageTab,
  onReturnFromImage,
  canGoBack = false,
  canGoForward = false,
  directoryInfo,
  entries,
  onCopyPath,
  onCreateNote,
  onCreateNoteInPath,
  onCreateFolderInPath,
  onDeletePath,
  onGoBack,
  onGoForward,
  onRenamePath,
  onRevealPath,
  onMovePath,
  onOpenPath,
  onToggleExplorer,
  onPickDirectory,
  onReturnToFolder,
  openPopover,
  returnFolderName = null,
  setOpenPopover,
}: NotesWorkbenchBottomLeftProps) {
  const closePopover = useCallback(() => setOpenPopover(null), [setOpenPopover]);
  const canReturnToFolder = Boolean(onReturnToFolder);
  const backLabel = canGoBack
    ? "返回上一个打开的文件"
    : `返回 ${returnFolderName ?? "文件夹"}`;

  const handleGoBack = () => {
    if (canGoBack) {
      onGoBack?.();
      return;
    }

    onReturnToFolder?.();
  };

  return (
    <div className="notes-v2__corner-cluster notes-v2__corner-cluster--left">
      <button
        aria-label={backLabel}
        className="notes-v2__corner-icon"
        disabled={!canGoBack && !canReturnToFolder}
        onClick={handleGoBack}
        title={
          canGoBack
            ? "返回上一个打开的文件 (Alt + ←)"
            : `返回 ${returnFolderName ?? "文件夹"}`
        }
        type="button"
      >
        <ArrowLeft aria-hidden="true" size={14} />
      </button>
      <button
        aria-label="前进到下一个打开的文件"
        className="notes-v2__corner-icon"
        disabled={!canGoForward}
        onClick={() => onGoForward?.()}
        title="前进到下一个打开的文件 (Alt + →)"
        type="button"
      >
        <ArrowRight aria-hidden="true" size={14} />
      </button>
      <button
        aria-label={onReturnFromImage ? `返回笔记 ${getDocumentTitle(activeDocument)}` : `Open workspace switcher for ${getDocumentTitle(activeDocument)}`}
        className="notes-v2__active-note-pill"
        onClick={() => {
          if (onReturnFromImage) onReturnFromImage();
          else if (onToggleExplorer) onToggleExplorer();
          else setOpenPopover(openPopover === "workspace" ? null : "workspace");
        }}
        suppressHydrationWarning
        title={activeDocument?.path ?? directoryInfo?.vaultPath ?? undefined}
        type="button"
      >
        <span className="notes-v2__active-note-title" title={getDocumentTitle(activeDocument)}>
          {getDocumentTitle(activeDocument)}
        </span>
      </button>
      {imageTabs.length ? <div aria-label="已打开的图片" className="notes-v2__image-tabs" role="group">
        {imageTabs.map((path) => {
          const name = path.split("/").at(-1) ?? path;
          return <span className="notes-v2__image-tab" data-active={activeImagePath === path || undefined} key={path}>
            <button type="button" aria-pressed={activeImagePath === path} title={path} onClick={() => onOpenPath(path)}>{name}</button>
            <button type="button" aria-label={`关闭图片标签 ${name}`} onClick={() => onCloseImageTab?.(path)}><X size={11} aria-hidden="true" /></button>
          </span>;
        })}
      </div> : null}
      <button
        aria-label={NOTES_UI_COPY.headerActions.newNote}
        className="notes-v2__corner-icon"
        onClick={() => onCreateNote?.()}
        title={NOTES_UI_COPY.headerActions.newNote}
        type="button"
      >
        <Plus aria-hidden="true" size={14} />
      </button>

      {!onToggleExplorer ? <NotesWorkbenchPopover
        anchor="bottom-left"
        labelledBy="notes-v2-workspace-popover-title"
        onClose={closePopover}
        open={openPopover === "workspace"}
        size="md"
      >
        <p className="notes-v2__sr-only" id="notes-v2-workspace-popover-title">
          Workspace
        </p>
        {directoryInfo?.isConfigured === false && onPickDirectory ? (
          <div className="notes-v2__popover-header">
            <button onClick={() => onPickDirectory()} type="button">
              {NOTES_UI_COPY.leftPane.files.chooseFolder}
            </button>
          </div>
        ) : null}
        <div className="notes-v2__workspace-popover-files notes-v2__workspace-popover-files--single">
          <NotesFileTree
            activePath={activePath}
            collapseAllByDefault
            entries={entries}
            onOpenPath={(path) => {
              onOpenPath(path);
              closePopover();
            }}
            onCopyPath={onCopyPath}
            onCreateNoteInPath={onCreateNoteInPath}
            onCreateFolderInPath={onCreateFolderInPath}
            onDeletePath={onDeletePath}
            onRenamePath={onRenamePath}
            onRevealPath={onRevealPath}
            onMovePath={onMovePath}
            variant="obsidian"
          />
        </div>
      </NotesWorkbenchPopover> : null}
    </div>
  );
}
