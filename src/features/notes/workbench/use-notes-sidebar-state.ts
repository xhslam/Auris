"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWorkspacePersistence } from "@/components/notes-v2/use-workspace-persistence";
import {
  closeWorkspacePath,
  getEditorMode,
  setEditorMode,
  openWorkspacePath,
  recordWorkspaceCommand,
  setLeftSidebarCollapsed,
  setLeftSidebarMode,
  setRightSidebarCollapsed,
  setRightSidebarMode,
} from "@/features/notes/workspace/workspace-store";
import type { NotesEditorMode } from "@/features/notes/editor/editor-types";
import type { NotesRightSidebarMode } from "@/features/notes/workspace/workspace-types";

export function useNotesSidebarState(
  vaultRoot: string | null,
  waitingForRoot = false,
  entries?: readonly { path: string }[],
) {
  const [workspace, setWorkspace, getVerifiedRestoredPath, restorationReady] = useWorkspacePersistence(vaultRoot, waitingForRoot);
  const [isCommandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [learningQuery, setLearningQuery] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [editorActiveLine, setEditorActiveLine] = useState(0);
  const [historyStack, setHistoryStack] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const historyStackRef = useRef<string[]>([]);
  const historyIndexRef = useRef(-1);

  // The back/forward stack is independent of tabs and recent files. Only
  // retain a lookup for paths actually visited, not the entire Vault.
  const missing = useMemo(() => {
    const paths = new Set(entries ? historyStack : []);
    if (entries && paths.size) {
      for (const entry of entries) {
        paths.delete(entry.path);
        if (!paths.size) break;
      }
    }
    return paths;
  }, [entries, historyStack]);
  const target = useCallback((stack: string[], index: number, step: -1 | 1) => {
    for (let i = index + step; i >= 0 && i < stack.length; i += step) {
      if (!missing.has(stack[i])) return i;
    }
    return -1;
  }, [missing]);

  useEffect(() => {
    historyStackRef.current = [];
    historyIndexRef.current = -1;
    setHistoryStack([]);
    setHistoryIndex(-1);
  }, [vaultRoot]);

  const recordHistoryPath = useCallback((path: string) => {
    const currentStack = historyStackRef.current;
    const currentIndex = historyIndexRef.current;

    if (currentStack[currentIndex] === path) {
      return;
    }

    const nextStack = [...currentStack.slice(0, currentIndex + 1), path];
    const nextIndex = nextStack.length - 1;

    historyStackRef.current = nextStack;
    historyIndexRef.current = nextIndex;
    setHistoryStack(nextStack);
    setHistoryIndex(nextIndex);
  }, []);

  useEffect(() => {
    if (!restorationReady || !workspace.activePath || missing.has(workspace.activePath)) return;
    const stack = historyStackRef.current;
    if (!stack.length) recordHistoryPath(workspace.activePath);
    else if (missing.has(stack[historyIndexRef.current])) {
      // Removing the current note may have activated another tab.
      const index = stack.lastIndexOf(workspace.activePath);
      if (index < 0) recordHistoryPath(workspace.activePath);
      else { historyIndexRef.current = index; setHistoryIndex(index); }
    }
  }, [missing, recordHistoryPath, restorationReady, workspace.activePath]);

  const handleOpenPath = useCallback(
    (path: string) => {
      recordHistoryPath(path);
      setWorkspace((current) => openWorkspacePath(current, path));
    },
    [recordHistoryPath, setWorkspace],
  );

  const handleGoBack = useCallback(() => {
    const nextIndex = target(historyStackRef.current, historyIndexRef.current, -1);
    const path = historyStackRef.current[nextIndex];

    if (!path) {
      return;
    }

    historyIndexRef.current = nextIndex;
    setHistoryIndex(nextIndex);
    setWorkspace((current) => openWorkspacePath(current, path));
  }, [setWorkspace, target]);

  const handleGoForward = useCallback(() => {
    const nextIndex = target(historyStackRef.current, historyIndexRef.current, 1);
    const path = historyStackRef.current[nextIndex];

    if (!path) {
      return;
    }

    historyIndexRef.current = nextIndex;
    setHistoryIndex(nextIndex);
    setWorkspace((current) => openWorkspacePath(current, path));
  }, [setWorkspace, target]);

  const handleClosePath = useCallback(
    (path: string) => {
      setWorkspace((current) => closeWorkspacePath(current, path));
    },
    [setWorkspace],
  );

  const handleSetRightSidebarMode = useCallback(
    (mode: NotesRightSidebarMode) => {
      setWorkspace((current) => setRightSidebarMode(current, mode));
    },
    [setWorkspace],
  );

  const handleSetRightSidebarCollapsed = useCallback(
    (collapsed: boolean) => {
      setWorkspace((current) => setRightSidebarCollapsed(current, collapsed));
    },
    [setWorkspace],
  );

  const handleSetEditorMode = useCallback(
    (mode: NotesEditorMode) => {
      setWorkspace((current) =>
        current.activePath
          ? setEditorMode(current, current.activePath, mode)
          : current,
      );
    },
    [setWorkspace],
  );

  const handleSetLeftSidebarCollapsed = useCallback(
    (collapsed: boolean) => {
      setWorkspace((current) => setLeftSidebarCollapsed(current, collapsed));
    },
    [setWorkspace],
  );

  const handleSetLeftSidebarMode = useCallback(
    (mode: "files" | "outline" | "search") => {
      setWorkspace((current) =>
        setLeftSidebarCollapsed(setLeftSidebarMode(current, mode), false),
      );
    },
    [setWorkspace],
  );

  const handleCommand = useCallback(
    (commandId: string, action: () => void) => {
      setWorkspace((current) => recordWorkspaceCommand(current, commandId));
      action();
    },
    [setWorkspace],
  );

  return {
    editorActiveLine,
    handleClosePath,
    handleCommand,
    handleGoBack,
    handleGoForward,
    handleOpenPath,
    handleSetLeftSidebarCollapsed,
    handleSetLeftSidebarMode,
    handleSetEditorMode,
    handleSetRightSidebarCollapsed,
    handleSetRightSidebarMode,
    isCommandPaletteOpen,
    learningQuery,
    canGoBack: target(historyStack, historyIndex, -1) >= 0,
    canGoForward: historyIndex >= 0 && target(historyStack, historyIndex, 1) >= 0,
    editorMode: getEditorMode(workspace, workspace.activePath),
    searchQuery,
    setCommandPaletteOpen,
    setEditorActiveLine,
    setLearningQuery,
    setSearchQuery,
    setWorkspace,
    workspace,
    getVerifiedRestoredPath,
    restorationReady,
  };
}
