"use client";

import { createStore, useStore, type StoreApi } from "zustand";
import { useDesktopChromeActivity } from "@/components/desktop/use-desktop-chrome-activity";

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { getNotesImageAction, isNotesImagePath, type NotesInspectedImage } from "./notes-image-actions";
import { NotesExplorer, type NotesExplorerHandle } from "./notes-explorer";
import { NOTES_ROOT_NAVIGATE_EVENT, NOTES_FOLDER_NAVIGATE_EVENT } from "./notes-navigation";
import { NotesBreadcrumbBar } from "@/components/notes-v2/notes-breadcrumb-bar";
import {
  NotesCommandPalette,
  type NotesCommandPaletteItem,
} from "@/components/notes-v2/notes-command-palette";
import { NotesWorkbenchCenter } from "@/components/notes-v2/notes-workbench-center";
import { NotesWriteConflictDialog } from "@/components/notes-v2/notes-write-conflict-dialog";
import { NotesMcpEditReviewDialog } from "@/components/notes-v2/notes-mcp-edit-review-dialog";
import { useNotesCommandInfrastructure } from "@/components/notes-v2/use-notes-command-infrastructure";
import { NotesWorkbenchBottomLeft } from "@/components/notes-v2/notes-workbench-bottom-left";
import { NotesWorkbenchBottomRight } from "@/components/notes-v2/notes-workbench-bottom-right";
import { getNotesDocumentSaveState } from "@/features/notes/workbench/notes-document-save-state";
import { findMarkdownHeadingLine } from "@/features/notes/documents/markdown-link-navigation";
import { applyLearningDependencyReviewToDocument } from "@/features/learning-memory/learning-dependency-note-update";
import { readLearningDependencySnapshot } from "@/features/learning-memory/learning-dependency-sync";
import { useAppTheme } from "@/features/appearance/use-app-theme";
import { useAppWindowPreferences } from "@/features/appearance/use-app-window-preferences";
import {
  DEFAULT_NOTES_TYPOGRAPHY,
  NOTES_TYPOGRAPHY_EVENT,
  loadNotesTypography,
  notesTypographyCssVars,
  type NotesTypographySettings,
} from "@/features/notes/formatting/notes-typography";
import {
  DEFAULT_NOTES_MARKDOWN_LAYOUT,
  NOTES_MARKDOWN_LAYOUT_EVENT,
  loadNotesMarkdownLayout,
  notesMarkdownLayoutCssVars,
  type NotesMarkdownLayout,
} from "@/features/notes/formatting/notes-markdown-layout";
import { NotesTerminalPanel } from "@/components/notes-v2/notes-terminal-panel";
import { loadNotesTerminalRuntime } from "./terminal/notes-terminal-runtime";
import {
  clampBrowserSidePaneWidth,
  clampRightSidebarWidth,
  getDefaultRightSidebarWidth,
  NOTES_BROWSER_SIDEPANE_DEFAULT_WIDTH,
  NOTES_CENTER_FALLBACK_WIDTH,
  NOTES_SPLITTER_KEYBOARD_STEP,
} from "@/components/notes-v2/notes-layout-resize";
import type { NoteDocument } from "@/features/notes/documents/document-types";
import { getNoteOpenStrategy } from "@/features/notes/documents/note-open-strategy";
import type {
  NotesEditorBridge,
  NotesEditorMode,
  NotesEditorSelectionState,
  NotesLinkEditHandler,
  NotesMarkdownLinkOpenHandler,
} from "@/features/notes/editor/editor-types";
import {
  DEFAULT_NOTES_VIEW_PREFERENCES,
  loadNotesViewPreferences,
  saveNotesViewPreferences,
  type NotesViewPreferences,
} from "@/features/notes/editor/notes-view-preferences";
import type { LearningSnippet } from "@/features/notes/integrations/learning-snippets";
import type { NotesDirectoryInfo } from "@/features/notes/note-types";
import type { VaultEntry } from "@/features/notes/vault/vault-types";
import type { VaultWriteConflict } from "@/features/notes/vault/vault-write-conflict";
import type { NotesMcpPendingEdit } from "@/features/notes/workbench/notes-mcp-edit-review";
import { getLastUsedOpenTab } from "@/features/notes/workspace/workspace-store";
import { useWorkspaceInstancesStore } from "@/features/notes/workspace/workspace-instances-store";
import type {
  NotesLeftSidebarMode,
  NotesRightSidebarMode,
} from "@/features/notes/workspace/workspace-types";
import type {
  DesktopCommandRecord,
  DesktopTerminalBridge,
} from "@/platform/desktop/desktop-bridge";
import { NiaPanel, type NiaContextRequest } from "@/components/nia/nia-panel";
import type { NiaApplyProposal, NiaContext } from "@/features/nia/nia-context";
import { useNotesLocale } from "@/features/notes/i18n/notes-locale";
import { NotesNiaPicker } from "@/components/notes-v2/notes-nia-picker";
import { useNiaPickerStore } from "@/features/nia/nia-picker-store";

// The embedded browser keeps its own runtime and styling out of a plain note open.
const NotesEmbeddedBrowser = lazy(async () => ({
  default: (await import("./notes-embedded-browser")).NotesEmbeddedBrowser,
}));

const NotesImagePreview = lazy(async () => ({ default: (await import("./notes-image-preview")).NotesImagePreview }));
const NotesImageInspection = lazy(async () => ({ default: (await import("./notes-image-inspection")).NotesImageInspection }));

type CreateResult = void | Promise<string | null | void>;

export type NotesWorkbenchProps = {
  activePath: string | null;
  backlinks?: NoteDocument[];
  commandPaletteItems?: NotesCommandPaletteItem[];
  desktopCommands?: DesktopCommandRecord[];
  desktopTerminal?: DesktopTerminalBridge | null;
  directoryInfo?: NotesDirectoryInfo;
  dirtyPaths?: Record<string, boolean>;
  documents: NoteDocument[];
  graphDocuments?: NoteDocument[];
  entries: VaultEntry[];
  errorMessage?: string | null;
  editorMode?: NotesEditorMode;
  indexRebuildMessage?: string | null;
  isCommandPaletteOpen?: boolean;
  canGoBack?: boolean;
  canGoForward?: boolean;
  isDesktopBridgeAvailable?: boolean;
  isLoading?: boolean;
  isRebuildingIndex?: boolean;
  lastRunCommandTitle?: string | null;
  leftSidebarCollapsed?: boolean;
  leftSidebarMode?: NotesLeftSidebarMode;
  learningQuery?: string;
  learningSnippets?: LearningSnippet[];
  onClosePath?: (path: string) => void;
  onCopyPath?: (path: string) => void;
  onCreateNote?: () => CreateResult;
  onCreateNoteInPath?: (folderPath: string) => CreateResult;
  onCreateFolderInPath?: (parentPath: string) => CreateResult;
  onMovePath?: (sourcePath: string, targetFolderPath: string) => void;
  onDeleteActiveNote?: () => void;
  onDeletePath?: (path: string, kind: "directory" | "file") => void;
  onRenamePath?: (path: string, kind: "directory" | "file") => void;
  onRevealPath?: (path: string) => void;
  onDocumentChange:
    | ((nextSource: string) => void)
    | ((path: string, nextSource: string) => void);
  onEditorActiveLineChange?: (line: number) => void;
  onEditorBridgeReady?: (bridge: NotesEditorBridge | null) => void;
  onEditorModeChange?: (mode: NotesEditorMode) => void;
  onInsertSnippet?: (snippet: string) => void;
  onRequestNiaContext?: (kind: NiaContextRequest) => NiaContext | null;
  onApplyNiaProposal?: (
    proposal: NiaApplyProposal,
  ) => { ok: boolean; reason?: string } | void;
  onLeftSidebarCollapsedChange?: (collapsed: boolean) => void;
  onLeftSidebarModeChange?: (mode: NotesLeftSidebarMode) => void;
  onLearningQueryChange?: (value: string) => void;
  onEnsureWikiLinkNote?: (target: string, sourcePath?: string) => void;
  onEnsureGraphDocuments?: () => Promise<void>;
  onOpenCommandPaletteChange?: (open: boolean) => void;
  onOpenMarkdownLink?: NotesMarkdownLinkOpenHandler;
  onEditLink?: NotesLinkEditHandler;
  pendingMarkdownFragment?: {
    fragment: string;
    path: string;
    requestId: number;
  } | null;
  onMarkdownFragmentHandled?: (requestId: number, found: boolean) => void;
  onOpenPath: (path: string) => void;
  onOpenWikiLink?: (target: string) => void;
  onPickDirectory?: () => void;
  onOpenFile?: () => void;
  onRebuildIndex?: () => void;
  onRefresh?: () => void;
  onRefreshDesktopCommands?: () => void;
  onRenameActiveNote?: () => void;
  onRightSidebarCollapsedChange?: (collapsed: boolean) => void;
  onRightSidebarModeChange?: (mode: NotesRightSidebarMode) => void;
  onRunDesktopCommand?: (commandId: string) => void;
  onSaveActiveDocument?: () => void;
  onSaveAllDocuments?: () => void;
  onSearchQueryChange?: (value: string) => void;
  onUpdateTags?: (tags: string[]) => void;
  onCopyWriteConflictDiff?: () => void;
  onExportActiveDocumentHtml?: () => void;
  onExportActiveDocumentPdf?: () => void;
  onExportVault?: () => void;
  onFormatCjk?: () => void;
  onKeepWriteConflict?: () => void;
  onAcceptPendingMcpEdit?: () => void;
  onGoBack?: () => void;
  onGoForward?: () => void;
  onRejectPendingMcpEdit?: () => void;
  onReloadWriteConflict?: () => void;
  onRestoreLastDeleted?: () => void;
  onReturnToFolder?: () => void;
  openTabs: string[];
  returnFolderName?: string | null;
  recentFiles?: string[];
  rightSidebarCollapsed?: boolean;
  rightSidebarMode?: NotesRightSidebarMode;
  searchQuery?: string;
  searchResults?: NoteDocument[];
  pendingMcpEdit?: NotesMcpPendingEdit | null;
  writeConflict?: VaultWriteConflict | null;
};

function getActiveDocument(
  documents: NoteDocument[],
  activePath: string | null,
) {
  return documents.find((document) => document.path === activePath) ?? null;
}

function getRecentDocuments(documents: NoteDocument[], recentFiles: string[]) {
  return recentFiles
    .map((path) => documents.find((document) => document.path === path) ?? null)
    .filter((document): document is NoteDocument => document !== null);
}

// Caret movement changes only the status footer. Keep each editor's selection
// local to its own workbench, without invalidating the explorer or the terminal.
function SelectionFooter({
  selectionStore,
  ...props
}: ComponentProps<typeof NotesWorkbenchBottomRight> & {
  selectionStore: StoreApi<NotesEditorSelectionState | null>;
}) {
  const selectionState = useStore(selectionStore);
  return <NotesWorkbenchBottomRight {...props} selectionState={selectionState} />;
}

export function NotesWorkbench({
  activePath,
  commandPaletteItems = [],
  desktopCommands = [],
  desktopTerminal = null,
  directoryInfo,
  dirtyPaths = {},
  documents,
  graphDocuments = documents,
  editorMode = "wysiwyg",
  entries,
  errorMessage = null,
  indexRebuildMessage = null,
  isCommandPaletteOpen = false,
  canGoBack = false,
  canGoForward = false,
  isDesktopBridgeAvailable = false,
  isLoading = false,
  isRebuildingIndex = false,
  lastRunCommandTitle = null,
  learningQuery = "",
  learningSnippets = [],
  onClosePath,
  onCopyPath,
  onCreateNote,
  onCreateNoteInPath,
  onCreateFolderInPath,
  onDeleteActiveNote,
  onDeletePath,
  onMovePath,
  onRenamePath,
  onRevealPath,
  onDocumentChange,
  onEditorActiveLineChange,
  onEditorBridgeReady,
  onEditorModeChange,
  onInsertSnippet,
  onRequestNiaContext,
  onApplyNiaProposal,
  onLearningQueryChange,
  onEnsureWikiLinkNote,
  onEnsureGraphDocuments,
  onOpenCommandPaletteChange,
  onOpenMarkdownLink,
  onEditLink,
  pendingMarkdownFragment = null,
  onMarkdownFragmentHandled,
  onOpenPath: onOpenDocumentPath,
  onOpenWikiLink,
  onPickDirectory,
  onOpenFile,
  onRebuildIndex,
  onRefresh,
  onRefreshDesktopCommands,
  onRenameActiveNote,
  onRunDesktopCommand,
  onSaveActiveDocument,
  onSaveAllDocuments,
  onSearchQueryChange,
  onCopyWriteConflictDiff,
  onExportActiveDocumentHtml,
  onExportActiveDocumentPdf,
  onExportVault,
  onFormatCjk,
  onKeepWriteConflict,
  onAcceptPendingMcpEdit,
  onGoBack,
  onGoForward,
  onRejectPendingMcpEdit,
  onReloadWriteConflict,
  onRestoreLastDeleted,
  onReturnToFolder,
  openTabs,
  returnFolderName = null,
  recentFiles = [],
  rightSidebarCollapsed = false,
  rightSidebarMode = "properties",
  searchQuery = "",
  searchResults = [],
  pendingMcpEdit = null,
  writeConflict = null,
}: NotesWorkbenchProps) {
  const [explorerOpen, setExplorerOpen] = useState(true);
  const explorerRef = useRef<NotesExplorerHandle>(null);
  useEffect(() => {
    const open = () => setExplorerOpen(true);
    window.addEventListener(NOTES_ROOT_NAVIGATE_EVENT, open);
    window.addEventListener(NOTES_FOLDER_NAVIGATE_EVENT, open);
    return () => {
      window.removeEventListener(NOTES_ROOT_NAVIGATE_EVENT, open);
      window.removeEventListener(NOTES_FOLDER_NAVIGATE_EVENT, open);
    };
  }, []);
  const notesLocale = useNotesLocale();
  const activeWorkspaceInstanceId = useWorkspaceInstancesStore(
    (state) => state.activeWorkspaceInstanceId,
  );
  const shellRef = useRef<HTMLElement | null>(null);
  const editorBridgeRef = useRef<NotesEditorBridge | null>(null);
  const editorBridgeDocumentPathRef = useRef<string | null>(null);
  const onEditorBridgeReadyRef = useRef(onEditorBridgeReady);
  useLayoutEffect(() => {
    onEditorBridgeReadyRef.current = onEditorBridgeReady;
  }, [onEditorBridgeReady]);
  const [editorBridgeRevision, setEditorBridgeRevision] = useState(0);
  const [editorBridgePath, setEditorBridgePath] = useState<string | null>(null);
  const terminalDragStateRef = useRef<{
    startWidth: number;
    startX: number;
  } | null>(null);
  const browserPaneDragStateRef = useRef<{
    startWidth: number;
    startX: number;
  } | null>(null);
  const [selectionStore] = useState(() =>
    createStore<NotesEditorSelectionState | null>(() => null),
  );
  const setSelectionState = useCallback((selection: NotesEditorSelectionState | null) => {
    selectionStore.setState(selection, true);
  }, [selectionStore]);
  const [viewPreferences, setViewPreferences] = useState<NotesViewPreferences>(
    DEFAULT_NOTES_VIEW_PREFERENCES,
  );
  useEffect(() => {
    setViewPreferences(loadNotesViewPreferences());
  }, []);
  const handleViewPreferencesChange = useCallback(
    (next: NotesViewPreferences) => {
      setViewPreferences(saveNotesViewPreferences(next));
    },
    [],
  );
  useEffect(() => {
    const onViewKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey)
        return;
      const key = event.key.toLowerCase();
      if (!["f", "r", "t"].includes(key)) return;
      event.preventDefault();
      handleViewPreferencesChange({
        ...viewPreferences,
        ...(key === "f"
          ? { focusMode: !viewPreferences.focusMode }
          : key === "r"
            ? { readOnly: !viewPreferences.readOnly }
            : { typewriterMode: !viewPreferences.typewriterMode }),
      });
    };
    window.addEventListener("keydown", onViewKeyDown);
    return () => window.removeEventListener("keydown", onViewKeyDown);
  }, [handleViewPreferencesChange, viewPreferences]);
  const [openLeftPopover, setOpenLeftPopover] = useState<"workspace" | null>(
    null,
  );
  const [isTerminalSplitOpen, setIsTerminalSplitOpen] = useState(false);
  useEffect(() => {
    // A slow Vault must not race optional terminal chunks for the first
    // editor. An explicit open still loads xterm alongside session recovery.
    if (!desktopTerminal || !editorBridgePath || editorBridgePath !== activePath) return;
    let idleId: number | undefined;
    const timer = window.setTimeout(() => {
      const load = () => { void loadNotesTerminalRuntime().catch(() => undefined); };
      if (typeof window.requestIdleCallback === "function") {
        idleId = window.requestIdleCallback(load, { timeout: 1500 });
      } else {
        load();
      }
    }, 500);
    return () => {
      window.clearTimeout(timer);
      if (idleId !== undefined) window.cancelIdleCallback(idleId);
    };
  }, [activePath, desktopTerminal, editorBridgePath]);
  const [isBrowserPaneOpen, setIsBrowserPaneOpen] = useState(false);
  // Match VMark's deferred activation: once shown, keep xterm's screen intact
  // while the side pane is hidden. Raw ANSI replay cannot restore a TUI screen.
  const terminalVisible = !isBrowserPaneOpen && isTerminalSplitOpen;
  const [terminalActivated, setTerminalActivated] = useState(false);
  if (terminalVisible && !terminalActivated) setTerminalActivated(true);
  const [isTerminalResizing, setIsTerminalResizing] = useState(false);
  const [isBrowserPaneResizing, setIsBrowserPaneResizing] = useState(false);
  // 打开选择器那一刻的内容快照。不在渲染时现取：用户打开选择器后光标可能移动
  // （点击列表就会移出编辑器），现取会让「改进选区」拿到一段空选区。
  const [niaPickerContent, setNiaPickerContent] = useState<{
    content: string;
    hasSelection: boolean;
  }>({ content: "", hasSelection: false });
  // 选择器合成好的提示词，交给 NiaPanel 的既有 session 发出。
  //
  // 为什么不让选择器自己持有一个 session：`useNiaSession` 认领事件的方式是
  // 「看到第一个 started 事件且自己有 start 在飞」，两个并存的 session 会认领
  // 同一个 runId，选择器的回复会同时流进面板的消息列表。started 事件不带任何
  // 能对上具体 start() 调用的关联标识，加判断绕不过去。所以全应用只有一个
  // session，选择器把提示词交给它。
  const [pendingNiaPrompt, setPendingNiaPrompt] = useState<string | null>(null);
  const [isNiaPanelOpen, setIsNiaPanelOpen] = useState(false);
  const [shellWidth, setShellWidth] = useState(NOTES_CENTER_FALLBACK_WIDTH);
  const [terminalWidth, setTerminalWidth] = useState(
    getDefaultRightSidebarWidth("terminal"),
  );
  const [browserPaneWidth, setBrowserPaneWidth] = useState(
    NOTES_BROWSER_SIDEPANE_DEFAULT_WIDTH,
  );
  // 主题由设置页的单一应用偏好提供；Notes 只在根节点消费该值。
  const readingTheme = useAppTheme();
  const windowPreferences = useAppWindowPreferences();
  const isStatusBarActive = useDesktopChromeActivity(windowPreferences.hideStatus);

  // 编辑器排版（字号/行高/块间距/字间距/宽度）：同样在「设置」里改，这里读取并应用。
  const [typography, setTypography] = useState<NotesTypographySettings>(
    DEFAULT_NOTES_TYPOGRAPHY,
  );
  useEffect(() => {
    setTypography(loadNotesTypography());

    const onTypographyEvent = (event: Event) => {
      const detail = (event as CustomEvent<NotesTypographySettings>).detail;
      if (detail) {
        setTypography(detail);
      }
    };
    const onStorage = () => setTypography(loadNotesTypography());

    window.addEventListener(NOTES_TYPOGRAPHY_EVENT, onTypographyEvent);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(NOTES_TYPOGRAPHY_EVENT, onTypographyEvent);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  // Markdown 渲染布局（块字号/标题对齐/图片边框）：同样在「设置」里改，这里读取并应用。
  const [markdownLayout, setMarkdownLayout] = useState<NotesMarkdownLayout>(
    DEFAULT_NOTES_MARKDOWN_LAYOUT,
  );
  useEffect(() => {
    setMarkdownLayout(loadNotesMarkdownLayout());

    const onLayoutEvent = (event: Event) => {
      const detail = (event as CustomEvent<NotesMarkdownLayout>).detail;
      if (detail) {
        setMarkdownLayout(detail);
      }
    };
    const onStorage = () => setMarkdownLayout(loadNotesMarkdownLayout());

    window.addEventListener(NOTES_MARKDOWN_LAYOUT_EVENT, onLayoutEvent);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(NOTES_MARKDOWN_LAYOUT_EVENT, onLayoutEvent);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  const vaultImageRoot = directoryInfo?.vaultPath ?? null;
  const [imageTabs, setImageTabs] = useState<{ root: string | null; paths: string[] }>({ root: null, paths: [] });
  const openImageTabs = useMemo(() => {
    if (imageTabs.root !== vaultImageRoot || imageTabs.paths.length === 0) return [];
    const open = new Set(imageTabs.paths);
    const existing = new Set(entries.filter((entry) => entry.kind === "file" && open.has(entry.path)).map((entry) => entry.path));
    return imageTabs.paths.filter((path) => existing.has(path));
  }, [entries, imageTabs, vaultImageRoot]);
  const [imagePreview, setImagePreview] = useState<{ path: string; root: string | null; owner: string | null } | null>(null);
  const imagePreviewPath = imagePreview?.root === (directoryInfo?.vaultPath ?? null) && imagePreview?.owner === activePath
    ? imagePreview.path : null;
  const imageOwner = JSON.stringify([directoryInfo?.vaultPath ?? null, activePath, editorMode]);
  const [inspection, setInspection] = useState<{ owner: string; image: NotesInspectedImage; returnFocus: HTMLElement | null } | null>(null);
  const [imageMenu, setImageMenu] = useState<{ owner: string; image: NotesInspectedImage; x: number; y: number; returnFocus: HTMLElement | null } | null>(null);
  const openImageInspection = (image: NotesInspectedImage, focus?: HTMLElement | null) => {
    setImageMenu(null);
    setInspection({ owner: imageOwner, image, returnFocus: focus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null) });
  };
  const stepQuickLook = (delta: number) => setInspection((current) => {
    if (current?.image.kind !== "file") return current;
    const { path, siblings } = current.image;
    const index = siblings.indexOf(path);
    const next = index < 0 ? undefined : siblings[index + delta];
    return next ? { ...current, image: { ...current.image, path: next } } : current;
  });
  const imageMenuRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!imageMenu || imageMenu.owner !== imageOwner) return;
    const trigger = document.activeElement;
    imageMenuRef.current?.focus({ preventScroll: true });
    const dismiss = (event: PointerEvent) => {
      if (!imageMenuRef.current?.contains(event.target as Node)) setImageMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setImageMenu(null);
        if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
      }
    };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("keydown", onKey);
    };
  }, [imageMenu, imageOwner]);
  // An old modal/menu must never reappear after switching away and back to a note.
  useEffect(() => {
    setInspection((state) => state?.owner === imageOwner ? state : null);
    setImageMenu((state) => state?.owner === imageOwner ? state : null);
    setImagePreview((state) => state?.root === vaultImageRoot && state?.owner === activePath ? state : null);
  }, [activePath, imageOwner, vaultImageRoot]);
  const onOpenPath = useCallback((path: string) => {
    if (isNotesImagePath(path)) {
      setImageTabs((current) => {
        const paths = current.root === vaultImageRoot ? current.paths : [];
        return paths.includes(path) ? current : { root: vaultImageRoot, paths: [...paths, path] };
      });
      setImagePreview({ path, root: vaultImageRoot, owner: activePath });
      return;
    }
    setImagePreview(null);
    onOpenDocumentPath(path);
  }, [activePath, onOpenDocumentPath, vaultImageRoot]);
  const closeImageTab = (path: string) => {
    setImageTabs((current) => ({ ...current, paths: current.paths.filter((tab) => tab !== path) }));
    if (imagePreviewPath === path) setImagePreview(null);
  };

  const activeDocument = getActiveDocument(documents, activePath);
  useLayoutEffect(() => {
    editorBridgeDocumentPathRef.current = activeDocument?.path ?? null;
  }, [activeDocument?.path]);
  const openDocuments = openTabs
    .map((path) => documents.find((document) => document.path === path) ?? null)
    .filter((document): document is NoteDocument => document !== null);
  const recentDocuments = getRecentDocuments(documents, recentFiles);
  const activeOpenStrategy = activeDocument
    ? getNoteOpenStrategy(activeDocument.rawSource.length)
    : null;
  const activeDocumentSaveState = getNotesDocumentSaveState({
    activePath,
    dirtyPaths,
    writeConflictPath: writeConflict?.path ?? null,
  });
  const activeLearningDependencyNeedsReview =
    readLearningDependencySnapshot(activeDocument?.frontmatter)?.status === "needs-review";

  useEffect(() => {
    if (
      !pendingMarkdownFragment ||
      activeDocument?.path !== pendingMarkdownFragment.path ||
      editorBridgePath !== activeDocument.path ||
      !editorBridgeRef.current
    ) {
      return;
    }

    const headingLine = findMarkdownHeadingLine(
      activeDocument.parsed.headings,
      pendingMarkdownFragment.fragment,
    );

    if (headingLine !== null) editorBridgeRef.current.revealLine(headingLine);
    onMarkdownFragmentHandled?.(
      pendingMarkdownFragment.requestId,
      headingLine !== null,
    );
  }, [
    activeDocument,
    editorBridgeRevision,
    editorBridgePath,
    onMarkdownFragmentHandled,
    pendingMarkdownFragment,
  ]);

  const handleResolveLearningDependencyReview = useCallback(() => {
    if (!activeDocument) {
      return;
    }

    const nextSource = applyLearningDependencyReviewToDocument(
      activeDocument,
      documents,
      {
        at: new Date().toISOString(),
        decision: "reviewed",
      },
    );
    if (nextSource === activeDocument.rawSource) {
      return;
    }

    if (onDocumentChange.length >= 2) {
      (onDocumentChange as (path: string, nextSource: string) => void)(
        activeDocument.path,
        nextSource,
      );
      return;
    }
    (onDocumentChange as (nextSource: string) => void)(nextSource);
  }, [activeDocument, documents, onDocumentChange]);

  // 打开选择器的那一刻就把内容定格。不在渲染期重新取：用户在选择器里打字时
  // 编辑器已经失焦，选区可能已经塌陷，再取一次会拿到空串——动作就套用到了空内容上。
  const handleOpenNiaPicker = useCallback(() => {
    const selectionContext = onRequestNiaContext?.("selection") ?? null;
    const documentContext = selectionContext
      ? null
      : (onRequestNiaContext?.("document") ?? null);
    const resolved = selectionContext ?? documentContext;
    const text =
      resolved && "text" in resolved && typeof resolved.text === "string"
        ? resolved.text
        : "";

    // content 与 hasSelection 成对走 prop：它们是同一个快照的两半。默认范围由
    // 选择器从 hasSelection 推导，不再额外经由 store 传一次——那会把这一对拆成
    // 两条通道，然后在某次改动里悄悄发散。
    setNiaPickerContent({
      content: text,
      hasSelection: Boolean(selectionContext),
    });
    useNiaPickerStore.getState().openPicker();
  }, [onRequestNiaContext, setNiaPickerContent]);

  const handleOpenLastUsedTab = useCallback(() => {
    const target = getLastUsedOpenTab({ activePath, openTabs, recentFiles });
    if (target) {
      onOpenPath(target);
    }
  }, [activePath, onOpenPath, openTabs, recentFiles]);

  const isTerminalFocused = useCallback(() => {
    if (typeof document === "undefined") return false;
    const active = document.activeElement;
    if (!active || active === document.body) return false;
    return Boolean(
      active.closest?.(".notes-v2__terminal-surface") ||
      active.closest?.(".notes-v2__terminal-host") ||
      active.closest?.(".notes-v2__minimal-terminal-pane") ||
      active.classList?.contains?.("xterm-helper-textarea"),
    );
  }, []);

  const restoreEditorFocusIfOrphaned = useCallback(() => {
    if (typeof document === "undefined") return;
    const active = document.activeElement;
    const isOrphaned =
      !active ||
      active === document.body ||
      Boolean(active.closest?.(".notes-v2__terminal-surface")) ||
      Boolean(active.closest?.(".notes-v2__terminal-host")) ||
      Boolean(active.closest?.(".notes-v2__minimal-terminal-pane")) ||
      active.classList?.contains?.("xterm-helper-textarea");
    if (isOrphaned) {
      editorBridgeRef.current?.focus();
    }
  }, []);

  const focusTerminalSurface = useCallback(() => {
    if (typeof document === "undefined") return;
    const xtermTextarea = Array.from(document.querySelectorAll<HTMLTextAreaElement>(
      ".notes-v2__terminal-surface .xterm-helper-textarea, .notes-v2__minimal-terminal-pane .xterm-helper-textarea",
    )).find((element) => {
      const session = element.closest<HTMLElement>(".notes-v2__terminal-xterm");
      return !session || session.dataset.active === "true";
    });
    if (xtermTextarea) {
      xtermTextarea.focus();
    }
  }, []);

  const commandInfrastructure = useNotesCommandInfrastructure({
    editorMode,
    hasActiveDocument: Boolean(activeDocument),
    onFocusTerminalOrEditor: () => {
      if (isTerminalSplitOpen) {
        if (isTerminalFocused()) {
          editorBridgeRef.current?.focus();
        } else {
          focusTerminalSurface();
        }
      } else {
        setIsBrowserPaneOpen(false);
        setIsTerminalSplitOpen(true);
        requestAnimationFrame(() => {
          focusTerminalSurface();
        });
      }
    },
    onOpenBrowser: () => {
      setIsTerminalSplitOpen(false);
      setIsBrowserPaneOpen((current) => !current);
    },
    onOpenLastUsedTab: handleOpenLastUsedTab,
    onOpenNiaPicker: handleOpenNiaPicker,
    onOpenPalette: () => onOpenCommandPaletteChange?.(true),
    onSave: onSaveActiveDocument,
    onSaveAll: onSaveAllDocuments,
    onSetEditorMode: onEditorModeChange,
    onToggleTerminal: () => {
      setIsBrowserPaneOpen(false);
      setIsTerminalSplitOpen((current) => {
        const next = !current;
        if (!next) {
          requestAnimationFrame(() => {
            restoreEditorFocusIfOrphaned();
          });
        }
        return next;
      });
    },
  });
  const resolvedCommandPaletteItems = useMemo(() => {
    const existingIds = new Set(commandPaletteItems.map((item) => item.id));
    return [
      ...commandPaletteItems,
      ...commandInfrastructure.commands
        .filter((command) => !existingIds.has(command.id))
        .map((command) => ({
          id: command.id,
          title: command.title,
          onSelect: () => {
            void commandInfrastructure.bus.execute(command.id, {
              activeSurface: "global",
              editorMode,
              hasActiveDocument: Boolean(activeDocument),
            });
          },
        })),
    ];
  }, [activeDocument, commandInfrastructure, commandPaletteItems, editorMode]);

  // Reserve the file strip before sizing a side pane. Without this, its
  // minimum editor budget includes the file strip and leaves no writing width.
  const sidePaneAvailableWidth = Math.max(1, shellWidth - (explorerOpen ? 250 : 0));
  const resolvedTerminalWidth = useMemo(
    () => clampRightSidebarWidth(terminalWidth, sidePaneAvailableWidth, "terminal"),
    [sidePaneAvailableWidth, terminalWidth],
  );

  const resolvedBrowserPaneWidth = useMemo(
    () => clampBrowserSidePaneWidth(browserPaneWidth, sidePaneAvailableWidth),
    [browserPaneWidth, sidePaneAvailableWidth],
  );

  const browserLayoutVersion = [
    shellWidth,
    isBrowserPaneOpen ? resolvedBrowserPaneWidth : 0,
    isBrowserPaneOpen ? "browser" : isTerminalSplitOpen ? resolvedTerminalWidth : 0,
    rightSidebarCollapsed ? "collapsed" : rightSidebarMode,
  ].join(":");

  const updateTerminalWidth = useCallback(
    (nextWidth: number) => {
      setTerminalWidth(
        clampRightSidebarWidth(nextWidth, sidePaneAvailableWidth, "terminal"),
      );
    },
    [setTerminalWidth, sidePaneAvailableWidth],
  );

  const updateBrowserPaneWidth = useCallback(
    (nextWidth: number) => {
      setBrowserPaneWidth(clampBrowserSidePaneWidth(nextWidth, sidePaneAvailableWidth));
    },
    [setBrowserPaneWidth, sidePaneAvailableWidth],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) {
        return;
      }

      if (event.key === "ArrowLeft" && canGoBack) {
        event.preventDefault();
        onGoBack?.();
      }

      if (event.key === "ArrowRight" && canGoForward) {
        event.preventDefault();
        onGoForward?.();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canGoBack, canGoForward, onGoBack, onGoForward]);

  useEffect(() => {
    const element = shellRef.current;

    if (!element || typeof ResizeObserver === "undefined") {
      return undefined;
    }

    const observer = new ResizeObserver((entries) => {
      const nextWidth =
        entries[0]?.contentRect.width ?? element.clientWidth ?? shellWidth;

      if (nextWidth > 0) {
        setShellWidth(nextWidth);
      }
    });

    observer.observe(element);
    return () => observer.disconnect();
  }, [shellWidth]);

  useEffect(() => {
    let frame = 0;
    let pendingX: number | null = null;

    const commitPendingWidth = () => {
      const current = terminalDragStateRef.current;
      if (current && pendingX !== null) {
        updateTerminalWidth(current.startWidth + current.startX - pendingX);
      }
      pendingX = null;
    };

    const handleMouseMove = (event: MouseEvent) => {
      if (!terminalDragStateRef.current) return;
      pendingX = event.clientX;
      // One workspace layout per paint, even on high-polling mice.
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          commitPendingWidth();
        });
      }
    };

    const finishDrag = () => {
      if (!terminalDragStateRef.current) return;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      commitPendingWidth();
      terminalDragStateRef.current = null;
      setIsTerminalResizing(false);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", finishDrag);
    window.addEventListener("blur", finishDrag);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", finishDrag);
      window.removeEventListener("blur", finishDrag);
      if (frame) cancelAnimationFrame(frame);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, [updateTerminalWidth]);

  useEffect(() => {
    const handleMouseMove = (event: MouseEvent) => {
      const dragState = browserPaneDragStateRef.current;

      if (!dragState) {
        return;
      }

      updateBrowserPaneWidth(
        dragState.startWidth + (dragState.startX - event.clientX),
      );
    };

    const handleMouseUp = () => {
      if (!browserPaneDragStateRef.current) {
        return;
      }

      browserPaneDragStateRef.current = null;
      setIsBrowserPaneResizing(false);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, [updateBrowserPaneWidth]);

  const handleBridgeReady = useCallback(
    (bridge: NotesEditorBridge | null) => {
      editorBridgeRef.current = bridge;
      setEditorBridgePath(bridge ? editorBridgeDocumentPathRef.current : null);
      setEditorBridgeRevision((revision) => revision + 1);
      onEditorBridgeReadyRef.current?.(bridge);
      setSelectionState(bridge?.getSelection() ?? null);
    },
    [setEditorBridgePath, setEditorBridgeRevision, setSelectionState],
  );

  const handleOpenSourcePeek = useCallback(() => {
    editorBridgeRef.current?.openSourcePeek?.();
  }, []);

  const handleTerminalResizeStart = useCallback(
    (clientX: number) => {
      terminalDragStateRef.current = {
        startWidth: resolvedTerminalWidth,
        startX: clientX,
      };
      setIsTerminalResizing(true);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
    },
    [resolvedTerminalWidth, setIsTerminalResizing],
  );

  const handleTerminalSplitterKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        updateTerminalWidth(
          resolvedTerminalWidth + NOTES_SPLITTER_KEYBOARD_STEP,
        );
      }

      if (event.key === "ArrowRight") {
        event.preventDefault();
        updateTerminalWidth(
          resolvedTerminalWidth - NOTES_SPLITTER_KEYBOARD_STEP,
        );
      }
    },
    [resolvedTerminalWidth, updateTerminalWidth],
  );

  const handleBrowserPaneResizeStart = useCallback(
    (clientX: number) => {
      browserPaneDragStateRef.current = {
        startWidth: resolvedBrowserPaneWidth,
        startX: clientX,
      };
      setIsBrowserPaneResizing(true);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
    },
    [resolvedBrowserPaneWidth, setIsBrowserPaneResizing],
  );

  const handleBrowserPaneSplitterKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        updateBrowserPaneWidth(
          resolvedBrowserPaneWidth + NOTES_SPLITTER_KEYBOARD_STEP,
        );
      }

      if (event.key === "ArrowRight") {
        event.preventDefault();
        updateBrowserPaneWidth(
          resolvedBrowserPaneWidth - NOTES_SPLITTER_KEYBOARD_STEP,
        );
      }
    },
    [resolvedBrowserPaneWidth, updateBrowserPaneWidth],
  );

  return (
    <>
      <section
        className="notes-v2 notes-v2--minimal notes-v2--explorer"
        data-explorer-open={explorerOpen ? "true" : "false"}
        data-notes-theme={readingTheme}
        data-focus-mode={viewPreferences.focusMode ? "true" : "false"}
        data-focus-dim={(["standard", "strong", "stronger"] as const)[windowPreferences.focusDim]}
        data-auto-hide-status={windowPreferences.hideStatus ? "true" : "false"}
        data-interface-active={isStatusBarActive ? "true" : "false"}
        data-read-only={viewPreferences.readOnly ? "true" : "false"}
        data-typewriter-mode={viewPreferences.typewriterMode ? "true" : "false"}
        lang={notesLocale}
        data-shortcut-conflicts={commandInfrastructure.conflicts.length}
        data-active-surface={isBrowserPaneOpen ? "note-browser" : "note"}
        data-browser-pane-open={isBrowserPaneOpen ? "true" : "false"}
        data-terminal-open={
          !isBrowserPaneOpen && isTerminalSplitOpen ? "true" : "false"
        }
        ref={shellRef}
        style={
          {
            "--notes-browser-pane-width": `${resolvedBrowserPaneWidth}px`,
            "--notes-terminal-width": `${resolvedTerminalWidth}px`,
            ...notesTypographyCssVars(typography),
            ...notesMarkdownLayoutCssVars(markdownLayout),
          } as CSSProperties
        }
      >
        <button
          aria-expanded={isBrowserPaneOpen}
          aria-label="打开内置浏览器"
          className="notes-v2__browser-launcher"
          onClick={() => {
            setOpenLeftPopover(null);
            setIsTerminalSplitOpen(false);
            setIsBrowserPaneOpen(true);
          }}
          title="打开内置浏览器"
          type="button"
        >
          <span aria-hidden="true">◎</span>
        </button>
        <div className="notes-v2__minimal-workspace">
          {explorerOpen ? <NotesExplorer
            key={directoryInfo?.vaultPath ?? "vault"} ref={explorerRef} documents={documents}
            activePath={imagePreviewPath ?? activePath} entries={entries} directoryInfo={directoryInfo}
            onOpenPath={onOpenPath} onCreateNoteInPath={onCreateNoteInPath}
            onCreateFolderInPath={onCreateFolderInPath} onDeletePath={onDeletePath}
            onRenamePath={onRenamePath} onRevealPath={onRevealPath}
            onMovePath={onMovePath} onCopyPath={onCopyPath}
            onPickDirectory={onPickDirectory} onRefresh={onRefresh} isLoading={isLoading}
            onOpenCommands={onOpenCommandPaletteChange ? () => onOpenCommandPaletteChange(true) : undefined}
            onQuickLookImage={(path, siblings) => openImageInspection({ kind: "file", path, siblings })}
            onOpenFile={onOpenFile} onCollapse={() => setExplorerOpen(false)}
          /> : null}
          <main
            className="notes-v2__minimal-canvas"
            style={imagePreviewPath ? { display: "flex", flexDirection: "column" } : undefined}
            onMouseDownCapture={(event) => {
              if (event.altKey && getNotesImageAction(event, "view")) event.preventDefault();
            }}
            onClickCapture={(event) => {
              const image = getNotesImageAction(event, "view");
              if (!image) return;
              event.preventDefault();
              event.stopPropagation();
              openImageInspection(image);
            }}
            onContextMenuCapture={(event) => {
              const image = getNotesImageAction(event, "menu");
              if (!image) return;
              event.preventDefault();
              event.stopPropagation();
              setImageMenu({
                owner: imageOwner, image,
                returnFocus: document.activeElement instanceof HTMLElement ? document.activeElement : null,
                x: Math.max(8, Math.min(event.clientX, window.innerWidth - 188)),
                y: Math.max(8, Math.min(event.clientY, window.innerHeight - 46)),
              });
            }}
          >
            <div className="notes-v2__editor-navigation">
              {!explorerOpen ? <button className="notes-explorer__reopen" type="button" onClick={() => setExplorerOpen(true)} aria-label="展开文件栏">☰</button> : null}
              <NotesBreadcrumbBar
                path={imagePreviewPath ?? activeDocument?.path ?? null}
                vaultName={directoryInfo?.directoryName}
              />
            </div>
            {imagePreviewPath ? <Suspense fallback={<p role="status">正在打开图片…</p>}><NotesImagePreview key={`${directoryInfo?.vaultPath}:${imagePreviewPath}`} path={imagePreviewPath} onClose={() => closeImageTab(imagePreviewPath)} /></Suspense> : null}
            <div style={{ display: imagePreviewPath ? "none" : "contents" }}>
            <NotesWorkbenchCenter
              activeDocument={activeDocument}
              activePath={activePath}
              editorMode={editorMode}
              documents={documents}
              errorMessage={errorMessage}
              isLoading={isLoading}
              minimalChrome
              onClosePath={onClosePath}
              onDocumentChange={onDocumentChange}
              onEditorActiveLineChange={onEditorActiveLineChange}
              onEditorBridgeReady={handleBridgeReady}
              onEditorModeChange={onEditorModeChange}
              onEditorSelectionStateChange={setSelectionState}
              onEnsureWikiLinkNote={onEnsureWikiLinkNote}
              onOpenPath={onOpenPath}
              onOpenMarkdownLink={onOpenMarkdownLink}
              onEditLink={onEditLink}
              onOpenWikiLink={onOpenWikiLink}
              openDocuments={openDocuments}
              rightToolbarActions={null}
              viewPreferences={viewPreferences}
            />
            </div>
            {imageMenu?.owner === imageOwner ? (
              <div className="notes-v2__context-menu" role="menu" aria-label="图片操作" style={{ left: imageMenu.x, top: imageMenu.y }}>
                <button className="notes-v2__context-menu-item" ref={imageMenuRef} role="menuitem" type="button" onClick={() => openImageInspection(imageMenu.image, imageMenu.returnFocus)}>查看图片…</button>
              </div>
            ) : null}
            {inspection?.owner === imageOwner ? (
              <Suspense fallback={null}><NotesImageInspection image={inspection.image} returnFocus={inspection.returnFocus} onStep={stepQuickLook} onClose={() => setInspection(null)} /></Suspense>
            ) : null}
            <footer aria-label="正文底栏" className="notes-v2__status-footer">
              <div className="notes-v2__status-track">
                <NotesWorkbenchBottomLeft
                  onToggleExplorer={() => setExplorerOpen((open) => !open)}
                  onReturnFromImage={imagePreviewPath ? () => setImagePreview(null) : undefined}
                  imageTabs={openImageTabs}
                  activeImagePath={imagePreviewPath}
                  onCloseImageTab={closeImageTab}
                  activeDocument={activeDocument}
                  activePath={activePath}
                  canGoBack={canGoBack}
                  canGoForward={canGoForward}
                  directoryInfo={directoryInfo}
                  entries={entries}
                  onCopyPath={onCopyPath}
                  onCreateNote={async () => {
                    const explorer = explorerRef.current;
                    const created = await onCreateNote?.();
                    if (created) explorer?.revealCreated(created);
                  }}
                  onCreateNoteInPath={onCreateNoteInPath}
                  onCreateFolderInPath={onCreateFolderInPath}
                  onDeletePath={onDeletePath}
                  onGoBack={onGoBack}
                  onGoForward={onGoForward}
                  onRenamePath={onRenamePath}
                  onRevealPath={onRevealPath}
                  onMovePath={onMovePath}
                  onOpenPath={onOpenPath}
                  onPickDirectory={onPickDirectory}
                  onReturnToFolder={onReturnToFolder}
                  openPopover={openLeftPopover}
                  returnFolderName={returnFolderName}
                  setOpenPopover={setOpenLeftPopover}
                />

                <SelectionFooter
                  activeDocument={activeDocument}
                  documentSaveState={activeDocumentSaveState}
                  documents={documents}
                  graphDocuments={graphDocuments}
                  editorMode={editorMode}
                  indexRebuildMessage={indexRebuildMessage}
                  isRebuildingIndex={isRebuildingIndex}
                  isTerminalSplitOpen={isTerminalSplitOpen}
                  learningDependencyNeedsReview={activeLearningDependencyNeedsReview}
                  learningQuery={learningQuery}
                  learningSnippets={learningSnippets}
                  noteOpenStrategy={activeOpenStrategy}
                  onDeleteActiveNote={onDeleteActiveNote}
                  onEditorModeChange={onEditorModeChange}
                  onExportActiveDocumentHtml={onExportActiveDocumentHtml}
                  onExportActiveDocumentPdf={onExportActiveDocumentPdf}
                  onExportVault={onExportVault}
                  onFormatCjk={onFormatCjk}
                  onInsertSnippet={onInsertSnippet}
                  onResolveLearningDependencyReview={handleResolveLearningDependencyReview}
                  onEnsureGraphDocuments={onEnsureGraphDocuments}
                  onLearningQueryChange={onLearningQueryChange}
                  onOpenSourcePeek={handleOpenSourcePeek}
                  onJumpToHeading={(line) => editorBridgeRef.current?.revealLine(line)}
                  onOpenPath={onOpenPath}
                  onRebuildIndex={onRebuildIndex}
                  onRefresh={onRefresh}
                  onRestoreLastDeleted={onRestoreLastDeleted}
                  onRenameActiveNote={onRenameActiveNote}
                  onSearchQueryChange={onSearchQueryChange}
                  onTerminalSplitToggle={() => {
                    setOpenLeftPopover(null);
                    setIsBrowserPaneOpen(false);
                    setIsTerminalSplitOpen((current) => !current);
                  }}
                  recentDocuments={recentDocuments}
                  searchQuery={searchQuery}
                  searchResults={searchResults}
                  selectionStore={selectionStore}
                  typography={typography}
                  viewPreferences={viewPreferences}
                  onViewPreferencesChange={handleViewPreferencesChange}
                />
              </div>
            </footer>
          </main>
          {isBrowserPaneOpen ? (
            <>
              <div
                aria-label="调整浏览器宽度"
                aria-orientation="vertical"
                aria-valuenow={resolvedBrowserPaneWidth}
                className="notes-v2__minimal-browser-splitter"
                data-active={isBrowserPaneResizing ? "true" : "false"}
                onKeyDown={handleBrowserPaneSplitterKeyDown}
                onMouseDown={(event) => {
                  event.preventDefault();
                  handleBrowserPaneResizeStart(event.clientX);
                }}
                role="separator"
                tabIndex={0}
              />
              <aside
                aria-label="笔记侧边受管浏览器"
                className="notes-v2__minimal-browser-pane"
                role="region"
                style={{ width: `${resolvedBrowserPaneWidth}px` }}
              >
                <Suspense
                  fallback={
                    <div>
                      <p role="status">正在打开浏览器…</p>
                      <button type="button" onClick={() => setIsBrowserPaneOpen(false)}>取消</button>
                    </div>
                  }
                >
                  <NotesEmbeddedBrowser
                    layoutVersion={browserLayoutVersion}
                    onClose={() => setIsBrowserPaneOpen(false)}
                    theme={readingTheme}
                  />
                </Suspense>
              </aside>
            </>
          ) : null}
          {terminalActivated ? (
            <>
              <div
                aria-label="调整终端宽度"
                aria-orientation="vertical"
                aria-valuenow={resolvedTerminalWidth}
                className="notes-v2__minimal-terminal-splitter"
                hidden={!terminalVisible}
                style={terminalVisible ? undefined : { display: "none" }}
                data-active={isTerminalResizing ? "true" : "false"}
                onKeyDown={handleTerminalSplitterKeyDown}
                onMouseDown={(event) => {
                  event.preventDefault();
                  handleTerminalResizeStart(event.clientX);
                }}
                role="separator"
                tabIndex={0}
              />
              <aside
                className="notes-v2__minimal-terminal-pane"
                hidden={!terminalVisible}
                aria-label="终端"
                style={{ width: `${resolvedTerminalWidth}px`, ...(terminalVisible ? {} : { display: "none" }) }}
              >
                <NotesTerminalPanel
                  commands={desktopCommands}
                  compactChrome
                  visible={terminalVisible}
                  onClosePanel={() => setIsTerminalSplitOpen(false)}
                  isDesktopBridgeAvailable={isDesktopBridgeAvailable}
                  lastRunCommandTitle={lastRunCommandTitle}
                  onRefreshCommands={onRefreshDesktopCommands}
                  onRunCommand={onRunDesktopCommand}
                  terminalBridge={desktopTerminal}
                  terminalCwd={directoryInfo?.vaultPath ?? null}
                  workspaceInstanceId={activeWorkspaceInstanceId}
                />
              </aside>
            </>
          ) : null}
        </div>

        {/* Keep one session mounted, but never put its UI after the full-height
            workspace: overflow:hidden ancestors can still scroll it into view. */}
        <div
          aria-label="笔记助手"
          className="notes-v2__nia-overlay"
          hidden={!isNiaPanelOpen}
          role="region"
        >
          <button
            aria-label="关闭笔记助手"
            className="notes-v2__nia-close"
            onClick={() => {
              setIsNiaPanelOpen(false);
              editorBridgeRef.current?.focus();
            }}
            type="button"
          >×</button>
          <NiaPanel
            onApplyProposal={onApplyNiaProposal}
            onExternalPromptConsumed={() => setPendingNiaPrompt(null)}
            onRequestContext={onRequestNiaContext}
            externalPrompt={pendingNiaPrompt}
            supportedContexts={["selection", "document"]}
          />
        </div>
      </section>
      {/* 选择器只负责挑动作与合成提示词；提交走面板那一个 session。
          绝不能在这里再挂一个 `useNiaSession`——两个并存的 session 会认领同一个
          `started` 事件（它不带任何能对上具体 start() 调用的标识），选择器的回复
          会同时流进面板的消息列表。 */}
      <NotesNiaPicker
        content={niaPickerContent.content}
        hasSelection={niaPickerContent.hasSelection}
        onSubmit={(submission) => {
          setIsNiaPanelOpen(true);
          setPendingNiaPrompt(submission.prompt);
        }}
      />
      <NotesCommandPalette
        isOpen={isCommandPaletteOpen}
        items={resolvedCommandPaletteItems}
        onOpenChange={(open) => onOpenCommandPaletteChange?.(open)}
      />
      {writeConflict ? (
        <NotesWriteConflictDialog
          conflict={writeConflict}
          onCopyDiff={() => onCopyWriteConflictDiff?.()}
          onKeepLocalVersion={() => onKeepWriteConflict?.()}
          onReload={() => onReloadWriteConflict?.()}
        />
      ) : null}
      {pendingMcpEdit ? (
        <NotesMcpEditReviewDialog
          edit={pendingMcpEdit}
          onAccept={() => onAcceptPendingMcpEdit?.()}
          onReject={() => onRejectPendingMcpEdit?.()}
        />
      ) : null}
      <div className="notes-v2__sr-only" data-testid="notes-workbench" />
    </>
  );
}
