import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotesPageClient } from "@/components/notes-v2/notes-page-client";
import { NOTES_UI_COPY } from "@/components/notes-v2/notes-ui-copy";
import {
  createNotesFolderNavigateEvent,
} from "@/components/notes-v2/notes-navigation";
import { createWorkspaceState } from "@/features/notes/workspace/workspace-store";
import { captureNotesHotExitWorkspace, captureNotesRecoveryDraft } from "@/features/notes/persistence/notes-recovery-store";
import { NEW_NOTE_BODY_PLACEHOLDER } from "@/features/notes/documents/note-editing-source";
import { getNotesMediaReloadKey } from "@/features/notes/editor/notes-media-reload";
import { clearAllPendingNoteSaves } from "@/features/notes/workbench/notes-pending-saves";
import type { DesktopBridge } from "@/platform/desktop/desktop-bridge";
import type { EditorView as ProseMirrorEditorView } from "prosemirror-view";

type NotesRichEditorHostElement = HTMLDivElement & {
  __notesRichEditorView?: ProseMirrorEditorView;
};

type TestDesktopBridge = DesktopBridge & {
  writeExternalFile: (relativePath: string, content: string) => void;
};

const { detectRuntimeMock, getDesktopBridgeMock } = vi.hoisted(() => ({
  detectRuntimeMock: vi.fn(() => ({
    isDesktopApp: true,
    isNativeApp: false,
    platform: "desktop" as const,
  })),
  getDesktopBridgeMock: vi.fn<() => DesktopBridge | null>(),
}));

vi.mock("@/components/desktop/desktop-app-frame", () => ({
  DesktopAppFrame: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="desktop-app-frame">{children}</div>
  ),
}));

vi.mock("@/platform/runtime", () => ({
  detectRuntime: detectRuntimeMock,
}));

vi.mock("@/platform/desktop/desktop-runtime", () => ({
  getDesktopBridge: getDesktopBridgeMock,
}));

function wait(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function runPendingTimers(times = 1) {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
      await Promise.resolve();
    });
  }
}

function createDesktopBridgeWithDelayedRefresh(
  initialVaultFiles: Array<[string, string]> = [
    [
      "notes/rhythm-drill.md",
      "# Rhythm Drill\n\nRepeat the rhythm phrase until the stress pattern feels natural.\n",
    ],
  ],
): TestDesktopBridge {
  const vaultFiles = new Map<string, string>(initialVaultFiles);
  let vaultListeners: Array<() => void> = [];
  let runtimeState = {
    aiDock: {
      activeProvider: "chatgpt" as const,
      activeView: "provider" as const,
      isOpen: false,
      panelWidth: 560,
    },
    lastRoute: "/notes",
    lastVisitedAt: null,
    lastWorkspace: "notes" as const,
    legacyRuntimeMigratedAt: null,
    primaryResumeId: null,
    primaryResumeType: null,
    updatedAt: null,
    windowBounds: null,
  };

  const delayMs = 80;

  const bridge: TestDesktopBridge = {
    commands: {
      list: vi.fn(async () => []),
      run: vi.fn(async () => ({ executed: true })),
    },
    downloads: {
      exportJson: vi.fn(async () => ({
        path: "C:/Users/test/Downloads/export.json",
      })),
      getDirectoryInfo: vi.fn(async () => ({
        directoryPath: "C:/Users/test/Downloads",
      })),
      revealDirectory: vi.fn(async () => undefined),
    },
    plugins: {
      list: vi.fn(async () => []),
      openDirectory: vi.fn(async () => undefined),
      setEnabled: vi.fn(async () => []),
    },
    runtimeState: {
      get: vi.fn(async () => runtimeState),
      importLegacy: vi.fn(async (legacyState) => {
        runtimeState = {
          ...runtimeState,
          ...legacyState,
        };
        return runtimeState;
      }),
      setLastWorkspace: vi.fn(async (workspace) => {
        runtimeState = {
          ...runtimeState,
          lastWorkspace: workspace,
        };
        return runtimeState;
      }),
    },
    system: {
      openUpgrade: vi.fn(async () => ({
        didOpen: true,
        targetUrl: "https://updates.example.com",
      })),
    },
    voiceEngine: {
      generate: vi.fn(async () => ({
        audioBase64: "",
        contentType: "audio/wav",
        durationMs: 0,
        transcriptWords: [],
      })),
      getCapabilities: vi.fn(async () => ({
        locales: [],
        modes: [],
        supportsReferenceAudio: false,
        supportsStylePrompt: false,
      })),
      getStatus: vi.fn(async () => ({
        activeProvider: "openai" as const,
        platform: "test",
        reason: null,
        state: "not_configured" as const,
      })),
      start: vi.fn(async () => ({
        activeProvider: "openai" as const,
        platform: "test",
        reason: null,
        state: "not_configured" as const,
      })),
      stop: vi.fn(async () => ({
        activeProvider: "openai" as const,
        platform: "test",
        reason: null,
        state: "not_configured" as const,
      })),
    },
    vault: {
      createDirectory: vi.fn(async () => undefined),
      getDirectoryInfo: vi.fn(async () => {
        await wait(delayMs);
        return {
          directoryName: "English Vault",
          hasVault: true,
          pluginDirectory: "C:/vault/.shadowing/plugins",
          vaultPath: "C:/vault",
        };
      }),
      listFiles: vi.fn(async () => {
        await wait(delayMs);
        return [...vaultFiles.keys()].map((relativePath) => ({
          absolutePath: `C:/vault/${relativePath}`,
          fileName: relativePath.split("/").at(-1) ?? relativePath,
          relativePath,
        }));
      }),
      moveFile: vi.fn(async (fromPath: string, toPath: string) => {
        const content = vaultFiles.get(fromPath);
        if (!content) {
          return;
        }
        vaultFiles.delete(fromPath);
        vaultFiles.set(toPath, content);
        vaultListeners.forEach((listener) => listener());
      }),
      onDidChange: vi.fn((listener: () => void) => {
        vaultListeners.push(listener);

        return () => {
          vaultListeners = vaultListeners.filter((entry) => entry !== listener);
        };
      }),
      pickDirectory: vi.fn(async () => ({
        directoryName: "English Vault",
        hasVault: true,
        pluginDirectory: "C:/vault/.shadowing/plugins",
        vaultPath: "C:/vault",
      })),
      readFile: vi.fn(async (relativePath: string) => {
        await wait(delayMs);
        return vaultFiles.get(relativePath) ?? null;
      }),
      removeFile: vi.fn(async (relativePath: string) => {
        vaultFiles.delete(relativePath);
        vaultListeners.forEach((listener) => listener());
      }),
      renameFile: vi.fn(async (fromPath: string, toPath: string) => {
        const content = vaultFiles.get(fromPath);
        if (!content) {
          return;
        }
        vaultFiles.delete(fromPath);
        vaultFiles.set(toPath, content);
        vaultListeners.forEach((listener) => listener());
      }),
      revealPluginsDirectory: vi.fn(async () => undefined),
      saveFile: vi.fn(async (relativePath: string, content: string | Uint8Array) => {
        if (typeof content !== "string") throw new Error("This text-only Vault fixture does not support binary files.");
        vaultFiles.set(relativePath, content);
        vaultListeners.forEach((listener) => listener());
      }),
    },
    window: {
      showInFolder: vi.fn(async () => undefined),
    },
    writeExternalFile: (relativePath: string, content: string) => {
      vaultFiles.set(relativePath, content);
      vaultListeners.forEach((listener) => listener());
    },
  };

  return bridge;
}

describe("NotesPageClient", () => {
  beforeEach(() => {
    window.localStorage.clear();
    getDesktopBridgeMock.mockReset();
    detectRuntimeMock.mockClear();
    getDesktopBridgeMock.mockReturnValue(
      createDesktopBridgeWithDelayedRefresh(),
    );
    vi.useFakeTimers();
  });

  afterEach(() => {
    clearAllPendingNoteSaves();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("finishes foreground Vault loading even if a watcher refresh overlaps the initial listing", async () => {
    const desktopBridge = createDesktopBridgeWithDelayedRefresh([]);
    const listing = Promise.withResolvers<Awaited<ReturnType<DesktopBridge["vault"]["listFiles"]>>>();
    vi.mocked(desktopBridge.vault.listFiles).mockImplementationOnce(() => listing.promise);
    getDesktopBridgeMock.mockReturnValue(desktopBridge);
    render(<NotesPageClient />);

    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(desktopBridge.vault.listFiles).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("notes-v2-loading-state")).toBeInTheDocument();

    // A real watcher callback starts a background request. The ignored path
    // is not a file the workspace should load or display.
    await act(async () => {
      desktopBridge.writeExternalFile(".shadowing/ignored.md", "private state");
      await vi.advanceTimersByTimeAsync(180);
    });
    expect(screen.getByTestId("notes-v2-loading-state")).toBeInTheDocument();

    await act(async () => {
      listing.resolve([]);
      await vi.runAllTimersAsync();
    });

    expect(desktopBridge.vault.listFiles).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("notes-v2-loading-state")).not.toBeInTheDocument();
    expect(screen.queryByText("正在加载文件…")).not.toBeInTheDocument();
  });

  it.each(["none", "already-saved", "divergent"] as const)(
    "restores a root-scoped note before listing only if its recovery state allows it (%s)", async (draftState) => {
    const root = "C:/vault";
    const activePath = "notes/zzz-last.md";
    const body = "# Zzz Last\n\nOnly the resumed note has this text.\n";
    const desktopBridge = createDesktopBridgeWithDelayedRefresh([
      ["notes/aaa.md", "# Different note"],
      [activePath, body],
    ]);
    desktopBridge.vault.statFile = vi.fn(async (relativePath) => ({
      relativePath, absolutePath: root + "/" + relativePath,
      fileName: relativePath.split("/").at(-1)!, mtime: "2026-12-09T00:00:00.000Z", size: body.length,
    }));
    await captureNotesHotExitWorkspace(root, { ...createWorkspaceState(), activePath, openTabs: [activePath] });
    if (draftState !== "none") await captureNotesRecoveryDraft({
      vaultRoot: root,
      path: activePath,
      baseRawSource: "# Original before save",
      rawSource: draftState === "already-saved" ? body : body + " Recovered draft.",
    });
    const listing = Promise.withResolvers<Awaited<ReturnType<DesktopBridge["vault"]["listFiles"]>>>();
    const listFiles = desktopBridge.vault.listFiles.bind(desktopBridge.vault);
    vi.mocked(desktopBridge.vault.listFiles).mockImplementationOnce(() => listing.promise);
    getDesktopBridgeMock.mockReturnValue(desktopBridge);
    render(<NotesPageClient />);
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      expect(desktopBridge.vault.listFiles).toHaveBeenCalledExactlyOnceWith(root, "names-only");
      expect(screen.queryByRole("tree")).not.toBeInTheDocument();
      expect(desktopBridge.vault.readFile).toHaveBeenCalledExactlyOnceWith(activePath, root);
      if (draftState === "divergent") {
        expect(screen.queryByTestId("notes-prosemirror-host")).not.toBeInTheDocument();
      } else {
        const editor = screen.getByTestId("notes-prosemirror-host") as NotesRichEditorHostElement;
        expect(editor).toHaveTextContent("Only the resumed note has this text.");
        const view = editor.__notesRichEditorView;
        if (!view) throw new Error("Editor isn't accepting edits before the directory listing.");
        await act(async () => {
          view.dispatch(view.state.tr.insertText(" Early edit.", view.state.doc.content.size - 1));
        });
        expect(editor).toHaveTextContent("Early edit.");
        await act(async () => { await vi.advanceTimersByTimeAsync(200); });
        await act(async () => {
          fireEvent.keyDown(window, { key: "s", ctrlKey: true });
          await vi.advanceTimersByTimeAsync(200);
        });
        expect(desktopBridge.vault.saveFile).toHaveBeenCalledExactlyOnceWith(activePath, expect.stringContaining("Early edit."), root);
      }
    } finally {
      await act(async () => {
        const rows = listFiles();
        await vi.advanceTimersByTimeAsync(90);
        listing.resolve(await rows);
        await vi.runAllTimersAsync();
      });
    }
    expect(screen.getByTestId("notes-prosemirror-host")).toHaveTextContent(
      draftState === "divergent" ? "Recovered draft." : "Early edit.",
    );
    if (draftState === "divergent") expect(desktopBridge.vault.saveFile).not.toHaveBeenCalled();
  });

  it("starts the exact restored body's read before crawling, but never stalls the tree for a stuck read", async () => {
    const root = "C:/vault";
    const path = "notes/zzz-last.md";
    const source = "# Zzz Last\n\nSaved body.\n";
    const desktopBridge = createDesktopBridgeWithDelayedRefresh([
      ["notes/aaa.md", "# Other note\n"],
      [path, source],
    ]);
    desktopBridge.vault.statFile = vi.fn(async (relativePath) => ({
      relativePath, absolutePath: root + "/" + relativePath,
      fileName: relativePath.split("/").at(-1)!, mtime: "2026-12-09T00:00:00.000Z", size: source.length,
    }));
    await captureNotesHotExitWorkspace(root, { ...createWorkspaceState(), activePath: path, openTabs: [path] });
    const held = Promise.withResolvers<string>();
    vi.mocked(desktopBridge.vault.readFile).mockImplementationOnce(() => held.promise);
    getDesktopBridgeMock.mockReturnValue(desktopBridge);
    render(<NotesPageClient />);
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      expect(desktopBridge.vault.readFile).toHaveBeenCalledExactlyOnceWith(path, root);
      expect(desktopBridge.vault.listFiles).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(250); });
      await act(async () => { await vi.advanceTimersByTimeAsync(180); });
      expect(desktopBridge.vault.listFiles).toHaveBeenCalledExactlyOnceWith(root, "names-only");
      expect(screen.getByRole("tree")).toBeVisible();
    } finally {
      await act(async () => {
        held.resolve(source);
        await vi.runAllTimersAsync();
      });
    }
  });

  it("exports the active note to HTML and PDF after the lazy renderer loads", async () => {
    const desktopBridge = createDesktopBridgeWithDelayedRefresh();
    const exportText = vi.fn(async () => ({ path: "C:/Downloads/rhythm-drill.html" }));
    const exportPdf = vi.fn(async () => ({ path: "C:/Downloads/rhythm-drill.pdf" }));
    desktopBridge.downloads.exportText = exportText;
    desktopBridge.downloads.exportPdf = exportPdf;
    getDesktopBridgeMock.mockReturnValue(desktopBridge);
    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);
    await act(async () => { await vi.runAllTimersAsync(); });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "More note actions" }));
    });
    for (const name of [NOTES_UI_COPY.headerActions.exportHtml, NOTES_UI_COPY.headerActions.exportPdf]) {
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name }));
        await vi.dynamicImportSettled();
      });
    }
    const html = expect.stringContaining("Repeat the rhythm phrase");
    expect(exportText).toHaveBeenCalledExactlyOnceWith("rhythm-drill.html", html, "text/html;charset=utf-8");
    expect(exportPdf).toHaveBeenCalledExactlyOnceWith("rhythm-drill.pdf", html, undefined);
  });

  it("renders the Vault explorer while its first note is still reading", async () => {
    const desktopBridge = createDesktopBridgeWithDelayedRefresh();
    const first = Promise.withResolvers<string>();
    vi.mocked(desktopBridge.vault.readFile).mockImplementationOnce(() => first.promise);
    getDesktopBridgeMock.mockReturnValue(desktopBridge);
    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);

    await act(async () => { await vi.advanceTimersByTimeAsync(240); });
    expect(desktopBridge.vault.readFile).toHaveBeenCalledWith("notes/rhythm-drill.md", "C:/vault");
    expect(screen.getByRole("button", { name: "rhythm-drill.md" })).toBeVisible();
    expect(screen.queryByTestId("notes-v2-loading-state")).not.toBeInTheDocument();

    await act(async () => {
      first.resolve("# Rhythm Drill\n\nRead after the tree.");
      await vi.runAllTimersAsync();
    });
    expect(screen.queryByTestId("notes-v2-loading-state")).not.toBeInTheDocument();
    expect(screen.getByTestId("notes-prosemirror-host")).toHaveTextContent("Read after the tree.");
  });

  it.each([false, true])(
    "honors selection while the resumed note is pending (first finishes before selected note: %s)",
    async (completeFirstEarly) => {
      const firstPath = "notes/aaa-slow.md";
      const secondPath = "notes/bbb-ready.md";
      const desktopBridge = createDesktopBridgeWithDelayedRefresh([
        [firstPath, "# Aaa Slow\n\nFirst note has not finished."],
        [secondPath, "# Bbb Ready\n\nReady to edit."],
      ]);
      const desktopRead = desktopBridge.vault.readFile;
      const slow = Promise.withResolvers<string>();
      const selected = Promise.withResolvers<string>();
      const firstSource = "# Aaa Slow\n\nFirst note has not finished.";
      const secondSource = "# Bbb Ready\n\nReady to edit.";
      vi.mocked(desktopRead)
        .mockImplementationOnce(() => slow.promise)
        .mockImplementationOnce(() => selected.promise);
      getDesktopBridgeMock.mockReturnValue(desktopBridge);
      render(<NotesPageClient resumeNoteId={firstPath} />);

      try {
        await act(async () => { await vi.advanceTimersByTimeAsync(240); });
        expect(desktopRead).toHaveBeenCalledExactlyOnceWith(firstPath, "C:/vault");
        const button = screen.getByRole("button", { name: "bbb-ready.md" });
        await act(async () => {
          fireEvent.click(button);
          await vi.runAllTimersAsync();
        });
        expect(desktopRead).toHaveBeenCalledWith(secondPath, "C:/vault");
        if (completeFirstEarly) {
          await act(async () => {
            slow.resolve(firstSource);
            await vi.runAllTimersAsync();
          });
          expect(button).toHaveAttribute("data-active", "true");
        }
        await act(async () => {
          selected.resolve(secondSource);
          await vi.runAllTimersAsync();
        });
        expect(button).toHaveAttribute("data-active", "true");
        const host = screen.getByTestId("notes-prosemirror-host") as NotesRichEditorHostElement;
        expect(host).toHaveTextContent("Ready to edit.");
        expect(desktopRead).toHaveBeenCalledWith(secondPath, "C:/vault");
        expect(vi.mocked(desktopRead).mock.calls.filter(([path]) => path === firstPath)).toHaveLength(1);

        const editor = host.__notesRichEditorView;
        if (!editor) throw new Error("Expected the second note's editor.");
        await act(async () => {
          editor.dispatch(editor.state.tr.insertText(" Still ready.", editor.state.doc.content.size - 1));
        });
        expect(host).toHaveTextContent("Ready to edit. Still ready.");
        await act(async () => {
          slow.resolve(firstSource);
          await vi.runAllTimersAsync();
        });
        expect(button).toHaveAttribute("data-active", "true");
        expect(host).toHaveTextContent("Ready to edit. Still ready.");
      } finally {
        await act(async () => {
          slow.resolve(firstSource);
          selected.resolve(secondSource);
          await vi.runAllTimersAsync();
        });
      }
    },
  );

  it("lists a newly activated watcher root by name but retains same-root complete refresh", async () => {
    const desktopBridge = createDesktopBridgeWithDelayedRefresh();
    let vaultPath = "C:/vault";
    vi.mocked(desktopBridge.vault.getDirectoryInfo).mockImplementation(async () => ({
      directoryName: vaultPath.split("/").at(-1) ?? null,
      hasVault: true,
      pluginDirectory: `${vaultPath}/.shadowing/plugins`,
      vaultPath,
    }));
    desktopBridge.vault.statFile = vi.fn(async (path, root) => ({
      absolutePath: `${root}/${path}`,
      fileName: path.split("/").at(-1) ?? path,
      relativePath: path,
      mtime: "2026-12-08T00:00:00.000Z",
      size: 100,
    }));
    getDesktopBridgeMock.mockReturnValue(desktopBridge);
    render(<NotesPageClient />);
    await act(async () => { await vi.runAllTimersAsync(); });
    expect(desktopBridge.vault.listFiles).toHaveBeenLastCalledWith("C:/vault", "names-only");

    // Root changes and unknown same-root changes share a full watcher signal.
    // Only a freshly proven different root has no old metadata to invalidate.
    vaultPath = "D:/different-vault";
    await act(async () => {
      desktopBridge.writeExternalFile("notes/rhythm-drill.md", "# New root");
      await vi.runAllTimersAsync();
    });
    expect(desktopBridge.vault.listFiles).toHaveBeenLastCalledWith(vaultPath, "names-only");

    await act(async () => {
      desktopBridge.writeExternalFile("notes/rhythm-drill.md", "# Same root edited");
      await vi.runAllTimersAsync();
    });
    expect(desktopBridge.vault.listFiles).toHaveBeenLastCalledWith(vaultPath);
  });

  it("invalidates media without scanning on directory metadata and still honors mixed file events", async () => {
    const desktopBridge = createDesktopBridgeWithDelayedRefresh();
    desktopBridge.vault.statFile = vi.fn(async (path, root) => ({
      absolutePath: `${root}/${path}`,
      fileName: path.split("/").at(-1) ?? path,
      relativePath: path,
      mtime: "2026-12-08T00:00:00.000Z",
      size: 100,
    }));
    getDesktopBridgeMock.mockReturnValue(desktopBridge);
    render(<NotesPageClient />);
    await act(async () => { await vi.runAllTimersAsync(); });
    const watcher = vi.mocked(desktopBridge.vault.onDidChange).mock.calls.at(-1)?.[0];
    if (!watcher) throw new Error("Expected the Vault to subscribe to its watcher.");
    vi.mocked(desktopBridge.vault.listFiles).mockClear();
    vi.mocked(desktopBridge.vault.statFile).mockClear();
    vi.mocked(desktopBridge.vault.readFile).mockClear();
    const initialKey = getNotesMediaReloadKey();

    await act(async () => {
      watcher({ paths: [], full: false, directoryMetadataChanged: true });
      await vi.runAllTimersAsync();
    });
    expect(getNotesMediaReloadKey()).toBe(initialKey + 1);
    expect(desktopBridge.vault.listFiles).not.toHaveBeenCalled();
    expect(desktopBridge.vault.statFile).not.toHaveBeenCalled();
    expect(desktopBridge.vault.readFile).not.toHaveBeenCalled();

    await act(async () => {
      watcher({ paths: [], full: false, directoryMetadataChanged: true });
      watcher({ paths: ["notes/rhythm-drill.md"], full: false });
      await vi.runAllTimersAsync();
    });
    expect(desktopBridge.vault.listFiles).not.toHaveBeenCalled();
    expect(desktopBridge.vault.statFile).toHaveBeenCalledExactlyOnceWith("notes/rhythm-drill.md", "C:/vault");
    expect(desktopBridge.vault.readFile).toHaveBeenCalledExactlyOnceWith("notes/rhythm-drill.md", "C:/vault");
    expect(getNotesMediaReloadKey()).toBe(initialKey + 2);

    await act(async () => {
      watcher({ paths: [], full: true, directoryMetadataChanged: true });
      await vi.runAllTimersAsync();
    });
    expect(desktopBridge.vault.listFiles).toHaveBeenCalledExactlyOnceWith("C:/vault");
  });

  it("opens the file explorer directly and keeps it beside the editor", async () => {
    getDesktopBridgeMock.mockReturnValue(createDesktopBridgeWithDelayedRefresh());
    render(<NotesPageClient />);
    await act(async () => { await vi.runAllTimersAsync(); });
    expect(screen.getByRole("complementary", { name: "笔记文件栏" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "起点" })).not.toBeInTheDocument();
    expect(screen.getByTestId("notes-page-frame")).toHaveAttribute("data-entry-view", "note");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "rhythm-drill.md" }));
      await vi.runAllTimersAsync();
    });
    expect(screen.getByText(/Repeat the rhythm phrase/)).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "笔记文件栏" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "收起文件栏" }));
    expect(screen.queryByRole("complementary", { name: "笔记文件栏" })).not.toBeInTheDocument();
    act(() => { window.dispatchEvent(createNotesFolderNavigateEvent({ id: "vault", name: "English Vault", path: "C:/vault" })); });
    expect(screen.getByRole("complementary", { name: "笔记文件栏" })).toBeInTheDocument();
  });

  it("opens the current article diagram without loading unrelated vault notes", async () => {
    const desktopBridge = createDesktopBridgeWithDelayedRefresh([
      ["notes/rhythm-drill.md", "# Rhythm\n\n[[Target]] [[Missing]]\n"],
      ["notes/z-target.md", "# Target\n\n[[Rhythm]]\n"],
      ["notes/zz-lonely.md", "# Lonely\n"],
    ]);
    getDesktopBridgeMock.mockReturnValue(desktopBridge);
    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);
    await act(async () => { await vi.runAllTimersAsync(); });
    const readFile = vi.mocked(desktopBridge.vault.readFile);
    fireEvent.click(screen.getByRole("button", { name: NOTES_UI_COPY.rightRail.graph.open }));
    expect(screen.getByText("这篇文章还没有 Mermaid 图。")).toBeInTheDocument();
    await act(async () => { await vi.runAllTimersAsync(); });
    expect(readFile).toHaveBeenCalledWith("notes/rhythm-drill.md", "C:/vault");
    expect(readFile).not.toHaveBeenCalledWith("notes/z-target.md", "C:/vault");
    expect(readFile).not.toHaveBeenCalledWith("notes/zz-lonely.md", "C:/vault");
    expect(screen.queryByText(/篇笔记/u)).not.toBeInTheDocument();
  });

  it("does not show a loading banner during autosave-driven vault refreshes", async () => {
    const desktopBridge = createDesktopBridgeWithDelayedRefresh();
    getDesktopBridgeMock.mockReturnValue(desktopBridge);

    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    const host = screen.getByTestId(
      "notes-prosemirror-host",
    ) as NotesRichEditorHostElement;
    const view = host.__notesRichEditorView;

    await act(async () => {
      if (!view) {
        throw new Error("Expected the notes editor to be ready.");
      }

      view.dispatch(view.state.tr.insertText("abc", view.state.doc.content.size));
    });

    expect(
      screen.queryByText(NOTES_UI_COPY.banners.loading),
    ).not.toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(29_999);
      await Promise.resolve();
    });

    expect(
      screen.queryByText(NOTES_UI_COPY.banners.loading),
    ).not.toBeInTheDocument();
    expect(desktopBridge.vault.saveFile).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });

    await runPendingTimers(2);
  });

  it("autosaves the active note shortly after typing settles", async () => {
    const desktopBridge = createDesktopBridgeWithDelayedRefresh();
    getDesktopBridgeMock.mockReturnValue(desktopBridge);

    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    const host = screen.getByTestId(
      "notes-prosemirror-host",
    ) as NotesRichEditorHostElement;
    const view = host.__notesRichEditorView;

    if (!view) {
      throw new Error("Expected the notes editor to be ready.");
    }

    await act(async () => {
      view.dispatch(view.state.tr.insertText("quick save", view.state.doc.content.size));
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(80);
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_999);
      await Promise.resolve();
    });

    expect(desktopBridge.vault.saveFile).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(80);
      await Promise.resolve();
    });

    expect(desktopBridge.vault.saveFile).toHaveBeenCalledWith(
      "notes/rhythm-drill.md",
      expect.stringContaining("quick save"),
      "C:/vault",
    );
  });

  it("keeps a note dirty when the user edits while autosave is still writing", async () => {
    const desktopBridge = createDesktopBridgeWithDelayedRefresh();
    const saveFileImmediately = desktopBridge.vault.saveFile;
    desktopBridge.vault.saveFile = vi.fn(
      async (relativePath: string, content: string | Uint8Array) => {
        await wait(80);
        await saveFileImmediately(relativePath, content);
      },
    );
    getDesktopBridgeMock.mockReturnValue(desktopBridge);

    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    const host = screen.getByTestId(
      "notes-prosemirror-host",
    ) as NotesRichEditorHostElement;
    const view = host.__notesRichEditorView;

    if (!view) {
      throw new Error("Expected the notes editor to be ready.");
    }

    await act(async () => {
      view.dispatch(view.state.tr.insertText("first draft", view.state.doc.content.size));
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(80);
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
      await vi.advanceTimersByTimeAsync(80);
      await Promise.resolve();
    });

    expect(desktopBridge.vault.saveFile).toHaveBeenCalledTimes(1);

    await act(async () => {
      view.dispatch(view.state.tr.insertText(" second draft", view.state.doc.content.size));
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(80);
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
      await vi.advanceTimersByTimeAsync(80);
      await Promise.resolve();
    });

    expect(desktopBridge.vault.saveFile).toHaveBeenLastCalledWith(
      "notes/rhythm-drill.md",
      expect.stringContaining("second draft"),
      "C:/vault",
    );
  });

  it("does not show an external-editor conflict when a queued autosave follows an earlier autosave", async () => {
    const desktopBridge = createDesktopBridgeWithDelayedRefresh();
    const saveFileImmediately = desktopBridge.vault.saveFile;
    desktopBridge.vault.saveFile = vi.fn(
      async (relativePath: string, content: string | Uint8Array) => {
        await wait(10_000);
        await saveFileImmediately(relativePath, content);
      },
    );
    getDesktopBridgeMock.mockReturnValue(desktopBridge);

    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    const host = screen.getByTestId(
      "notes-prosemirror-host",
    ) as NotesRichEditorHostElement;
    const view = host.__notesRichEditorView;

    if (!view) {
      throw new Error("Expected the notes editor to be ready.");
    }

    await act(async () => {
      view.dispatch(view.state.tr.insertText("slow first", view.state.doc.content.size));
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(80);
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
      await vi.advanceTimersByTimeAsync(80);
      await Promise.resolve();
    });

    expect(desktopBridge.vault.saveFile).toHaveBeenCalledTimes(1);

    await act(async () => {
      view.dispatch(view.state.tr.insertText(" queued second", view.state.doc.content.size));
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(80);
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
      await Promise.resolve();
    });

    expect(desktopBridge.vault.saveFile).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
      await vi.advanceTimersByTimeAsync(80);
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
    });

    expect(
      screen.queryByRole("dialog", {
        name: NOTES_UI_COPY.dialogs.externalEditorConflict.title,
      }),
    ).not.toBeInTheDocument();
    expect(desktopBridge.vault.saveFile).toHaveBeenLastCalledWith(
      "notes/rhythm-drill.md",
      expect.stringContaining("queued second"),
      "C:/vault",
    );
  });

  it("does not interrupt typing with a conflict dialog from the autosave write path", async () => {
    const desktopBridge = createDesktopBridgeWithDelayedRefresh();
    getDesktopBridgeMock.mockReturnValue(desktopBridge);

    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    const readFileNormally = desktopBridge.vault.readFile;
    let injectUnexpectedRead = true;
    desktopBridge.vault.readFile = vi.fn(async (relativePath: string) => {
      if (injectUnexpectedRead) {
        injectUnexpectedRead = false;
        await wait(80);
        return "# Rhythm Drill\n\nUnsignaled disk state.\n";
      }

      return readFileNormally(relativePath);
    });

    const host = screen.getByTestId(
      "notes-prosemirror-host",
    ) as NotesRichEditorHostElement;
    const view = host.__notesRichEditorView;

    if (!view) {
      throw new Error("Expected the notes editor to be ready.");
    }

    await act(async () => {
      view.dispatch(view.state.tr.insertText("keep typing", view.state.doc.content.size));
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
      await vi.advanceTimersByTimeAsync(80);
      await Promise.resolve();
    });

    expect(
      screen.queryByRole("dialog", {
        name: NOTES_UI_COPY.dialogs.externalEditorConflict.title,
      }),
    ).not.toBeInTheDocument();
  });

  it("saves the active note immediately with Mod+S", async () => {
    const desktopBridge = createDesktopBridgeWithDelayedRefresh();
    getDesktopBridgeMock.mockReturnValue(desktopBridge);

    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    const host = screen.getByTestId(
      "notes-prosemirror-host",
    ) as NotesRichEditorHostElement;
    const view = host.__notesRichEditorView;

    if (!view) {
      throw new Error("Expected the notes editor to be ready.");
    }

    await act(async () => {
      view.dispatch(view.state.tr.insertText("abc", view.state.doc.content.size));
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180);
      await Promise.resolve();
    });

    expect(desktopBridge.vault.saveFile).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.keyDown(window, { key: "s", metaKey: true });
      await vi.advanceTimersByTimeAsync(80);
      await Promise.resolve();
    });

    expect(desktopBridge.vault.saveFile).toHaveBeenCalledWith(
      "notes/rhythm-drill.md",
      expect.stringContaining("abc"),
      "C:/vault",
    );
  });

  it("saves the latest in-memory draft when Mod+S is pressed immediately after typing", async () => {
    const desktopBridge = createDesktopBridgeWithDelayedRefresh();
    getDesktopBridgeMock.mockReturnValue(desktopBridge);

    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    const host = screen.getByTestId(
      "notes-prosemirror-host",
    ) as NotesRichEditorHostElement;
    const view = host.__notesRichEditorView;

    if (!view) {
      throw new Error("Expected the notes editor to be ready.");
    }

    await act(async () => {
      view.dispatch(
        view.state.tr.insertText("instant save", view.state.doc.content.size),
      );
      fireEvent.keyDown(window, { key: "s", metaKey: true });
      await vi.advanceTimersByTimeAsync(80);
      await Promise.resolve();
    });

    expect(desktopBridge.vault.saveFile).toHaveBeenCalledWith(
      "notes/rhythm-drill.md",
      expect.stringContaining("instant save"),
      "C:/vault",
    );
  });

  it("does not open a conflict from a stale watcher snapshot if a scoped disk reread matches", async () => {
    const path = "notes/rhythm-drill.md";
    const original = "# Rhythm Drill\n\nOriginal body on disk.\n";
    const desktopBridge = createDesktopBridgeWithDelayedRefresh([[path, original]]);
    getDesktopBridgeMock.mockReturnValue(desktopBridge);
    render(<NotesPageClient resumeNoteId={path} />);
    await act(async () => { await vi.runAllTimersAsync(); });

    const host = screen.getByTestId("notes-prosemirror-host") as NotesRichEditorHostElement;
    const view = host.__notesRichEditorView!;
    await act(async () => {
      view.dispatch(view.state.tr.insertText(" Local draft.", view.state.doc.content.size - 1));
      await vi.advanceTimersByTimeAsync(180);
    });

    vi.mocked(desktopBridge.vault.readFile).mockResolvedValueOnce("# Older watcher snapshot\n");
    await act(async () => {
      desktopBridge.writeExternalFile("notes/added.md", "# Unrelated existing file\n");
      await vi.advanceTimersByTimeAsync(600);
    });

    expect(screen.queryByRole("dialog", { name: NOTES_UI_COPY.dialogs.externalEditorConflict.title })).not.toBeInTheDocument();
    expect(host).toHaveTextContent("Local draft.");
    expect(desktopBridge.vault.saveFile).not.toHaveBeenCalled();

    // The same watcher can report a real change. The targeted recheck must
    // not turn the race fix into permission to overwrite either version.
    await act(async () => {
      desktopBridge.writeExternalFile(path, "# External contents\n");
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(screen.getByRole("dialog", { name: NOTES_UI_COPY.dialogs.externalEditorConflict.title })).toBeVisible();
    expect(desktopBridge.vault.saveFile).not.toHaveBeenCalled();
  });

  it("does not replay an older recovery draft over an already edited note after a listing update", async () => {
    const root = "C:/vault";
    const path = "notes/rhythm-drill.md";
    const original = "# Rhythm Drill\n\nOriginal body on disk.\n";
    const desktopBridge = createDesktopBridgeWithDelayedRefresh([[path, original]]);
    getDesktopBridgeMock.mockReturnValue(desktopBridge);
    render(<NotesPageClient resumeNoteId={path} />);
    await act(async () => { await vi.runAllTimersAsync(); });
    const host = screen.getByTestId("notes-prosemirror-host") as NotesRichEditorHostElement;
    const view = host.__notesRichEditorView!;
    await act(async () => {
      view.dispatch(view.state.tr.insertText(" The newest edit.", view.state.doc.content.size - 1));
      await vi.advanceTimersByTimeAsync(180);
      await captureNotesRecoveryDraft({
        path, vaultRoot: root, baseRawSource: original, rawSource: "# Older captured recovery body\n",
      });
      desktopBridge.writeExternalFile("notes/added.md", "# Listing changed\n");
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(host).toHaveTextContent("The newest edit.");
    expect(host).not.toHaveTextContent("Older captured recovery body");
    expect(desktopBridge.vault.saveFile).not.toHaveBeenCalled();
  });

  it("shows a write conflict when a dirty note changes externally", async () => {
    const desktopBridge = createDesktopBridgeWithDelayedRefresh();
    getDesktopBridgeMock.mockReturnValue(desktopBridge);

    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    const host = screen.getByTestId(
      "notes-prosemirror-host",
    ) as NotesRichEditorHostElement;
    const view = host.__notesRichEditorView;

    if (!view) {
      throw new Error("Expected the notes editor to be ready.");
    }

    await act(async () => {
      view.dispatch(view.state.tr.insertText("\nLocal draft", view.state.doc.content.size));
      await vi.advanceTimersByTimeAsync(180);
      await Promise.resolve();
    });

    await act(async () => {
      desktopBridge.writeExternalFile(
        "notes/rhythm-drill.md",
        "# Rhythm Drill\n\nExternal editor changed this file.\n",
      );
      await vi.advanceTimersByTimeAsync(500);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // The watcher is a hint; the dialog must wait for the scoped disk read.
    expect(screen.queryByRole("dialog", { name: NOTES_UI_COPY.dialogs.externalEditorConflict.title })).not.toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });

    expect(
      screen.getByRole("dialog", {
        name: NOTES_UI_COPY.dialogs.externalEditorConflict.title,
      }),
    ).toBeInTheDocument();
    expect(desktopBridge.vault.saveFile).not.toHaveBeenCalled();
  });

  it("saves a legacy note body without renaming it or rewriting its incoming link", async () => {
    const path = "notes/archive-id.md";
    const desktopBridge = createDesktopBridgeWithDelayedRefresh([
      [path, "# Display Name\n\nOriginal body.\n"],
      ["notes/related.md", "# Related\n\n[[archive-id]]\n"],
    ]);
    getDesktopBridgeMock.mockReturnValue(desktopBridge);
    render(<NotesPageClient resumeNoteId={path} />);
    await act(async () => { await vi.runAllTimersAsync(); });

    const view = (screen.getByTestId("notes-prosemirror-host") as NotesRichEditorHostElement).__notesRichEditorView;
    if (!view) throw new Error("Expected the notes editor to be ready.");
    await act(async () => {
      view.dispatch(view.state.tr.insertText(" Edited.", view.state.doc.content.size - 1));
    });
    await runPendingTimers(6);

    expect(desktopBridge.vault.saveFile).toHaveBeenCalledWith(path, expect.stringContaining("Original body. Edited."), "C:/vault");
    expect(desktopBridge.vault.renameFile).not.toHaveBeenCalled();
    expect(desktopBridge.vault.saveFile).not.toHaveBeenCalledWith("notes/related.md", expect.anything(), "C:/vault");
    expect(screen.getByText(path)).toBeInTheDocument();
  });

  it("renames an existing note's file when its title is edited", async () => {
    const desktopBridge = createDesktopBridgeWithDelayedRefresh();
    getDesktopBridgeMock.mockReturnValue(desktopBridge);

    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    const host = screen.getByTestId(
      "notes-prosemirror-host",
    ) as NotesRichEditorHostElement;
    const view = host.__notesRichEditorView;

    if (!view) {
      throw new Error("Expected the notes editor to be ready.");
    }

    await act(async () => {
      const titleLength = view.state.doc.firstChild?.textContent.length ?? 0;
      view.dispatch(view.state.tr.insertText("Music Notes", 1, titleLength + 1));
      await Promise.resolve();
    });
    // The rename is a second-order effect that fires once the VMark-style
    // autosave window settles and the title-to-file-name sync debounce runs.
    await runPendingTimers(6);

    // The edited title is saved, then the file is renamed to match and the
    // editor follows it to the new path.
    expect(desktopBridge.vault.saveFile).toHaveBeenCalledWith(
      "notes/rhythm-drill.md",
      expect.stringContaining("# Music Notes"),
      "C:/vault",
    );
    expect(desktopBridge.vault.renameFile).toHaveBeenCalledWith(
      "notes/rhythm-drill.md",
      "notes/music-notes.md",
      "C:/vault",
    );
    expect(screen.getByText("notes/music-notes.md")).toBeInTheDocument();
  });

  it("keeps the edited title visible while the resumed vault is saving", async () => {
    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    const host = screen.getByTestId(
      "notes-prosemirror-host",
    ) as NotesRichEditorHostElement;
    const view = host.__notesRichEditorView;

    if (!view) {
      throw new Error("Expected the notes editor to be ready.");
    }

    await act(async () => {
      const titleLength = view.state.doc.firstChild?.textContent.length ?? 0;
      view.dispatch(view.state.tr.insertText("Music Notes", 1, titleLength + 1));
      await vi.advanceTimersByTimeAsync(700);
    });

    expect(screen.getByTestId("notes-prosemirror-host")).toHaveTextContent(
      "Music Notes",
    );
  });

  it("creates new notes with a blank title and body placeholder", async () => {
    const desktopBridge = createDesktopBridgeWithDelayedRefresh();
    getDesktopBridgeMock.mockReturnValue(desktopBridge);

    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    await act(async () => {
      screen.getByRole("button", { name: NOTES_UI_COPY.headerActions.newNote }).click();
      await vi.runAllTimersAsync();
    });

    expect(desktopBridge.vault.saveFile).toHaveBeenCalledWith(
      "notes/study-note-2.md",
      "",
      "C:/vault",
    );

    const host = screen.getByTestId("notes-prosemirror-host");
    const titleInput = screen.getByLabelText("Note title");

    expect(titleInput).toHaveValue("");
    expect(host).toHaveAttribute("data-empty-note-hint", NEW_NOTE_BODY_PLACEHOLDER);
    expect(host).not.toHaveTextContent(NEW_NOTE_BODY_PLACEHOLDER);
    expect(host).not.toHaveTextContent("Study Note 2");
  });

  it("lets a freshly created note take focus even when a resume target is set", async () => {
    // Regression: the ?resumeNoteId=… target must only seed the *initial* active
    // note. Previously it kept winning on every render, so creating (or opening)
    // another note got yanked straight back to the resumed note — the editor
    // looked frozen and nothing the user clicked would open.
    const desktopBridge = createDesktopBridgeWithDelayedRefresh();
    getDesktopBridgeMock.mockReturnValue(desktopBridge);

    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    // The resume target is honored first…
    expect(
      screen.getByRole("button", {
        name: /workspace switcher for Rhythm Drill/i,
      }),
    ).toBeInTheDocument();

    await act(async () => {
      screen
        .getByRole("button", { name: NOTES_UI_COPY.headerActions.newNote })
        .click();
      await vi.runAllTimersAsync();
    });

    // …but the brand-new blank note must now hold focus, not the resumed note.
    const titleInput = screen.getByLabelText("Note title");
    const host = screen.getByTestId("notes-prosemirror-host");
    expect(titleInput).toHaveValue("");
    expect(host).toHaveAttribute("data-empty-note-hint", NEW_NOTE_BODY_PLACEHOLDER);
    expect(host).not.toHaveTextContent(NEW_NOTE_BODY_PLACEHOLDER);
    expect(host).not.toHaveTextContent("Rhythm Drill");
  });

  it("renames the file to follow the title once a new note is given one", async () => {
    const desktopBridge = createDesktopBridgeWithDelayedRefresh();
    getDesktopBridgeMock.mockReturnValue(desktopBridge);

    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    // Create a fresh blank note — it lands as notes/study-note-N.md.
    await act(async () => {
      screen
        .getByRole("button", { name: NOTES_UI_COPY.headerActions.newNote })
        .click();
      await vi.runAllTimersAsync();
    });

    // A brand-new note exposes a dedicated title input; naming it (and blurring
    // to commit) should rename the underlying file to match.
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Note title"), {
        target: { value: "Reading Notes" },
      });
      await Promise.resolve();
    });
    await act(async () => {
      fireEvent.blur(screen.getByLabelText("Note title"));
      await Promise.resolve();
    });
    // The rename is a second-order effect that fires once the VMark-style
    // autosave window settles and the title-to-file-name sync debounce runs.
    await runPendingTimers(6);

    // The file name follows the title, and the editor stays on the renamed file.
    expect(desktopBridge.vault.renameFile).toHaveBeenCalledWith(
      expect.stringMatching(/^notes\/study-note-\d+\.md$/),
      "notes/reading-notes.md",
      "C:/vault",
    );
    expect(screen.getByText("notes/reading-notes.md")).toBeInTheDocument();
  });

  it("does not overwrite an existing note when the edited title matches it", async () => {
    const desktopBridge = createDesktopBridgeWithDelayedRefresh([
      [
        "notes/a-rhythm-drill.md",
        "# Rhythm Drill\n\nRepeat the rhythm phrase until the stress pattern feels natural.\n",
      ],
      ["notes/music-notes.md", "# Music Notes\n\nKeep this note."],
    ]);
    getDesktopBridgeMock.mockReturnValue(desktopBridge);

    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    const host = screen.getByTestId(
      "notes-prosemirror-host",
    ) as NotesRichEditorHostElement;
    const view = host.__notesRichEditorView;

    if (!view) {
      throw new Error("Expected the notes editor to be ready.");
    }

    await act(async () => {
      const titleLength = view.state.doc.firstChild?.textContent.length ?? 0;
      view.dispatch(view.state.tr.insertText("Music Notes", 1, titleLength + 1));
      await vi.runAllTimersAsync();
    });

    expect(desktopBridge.vault.renameFile).not.toHaveBeenCalled();
    expect(screen.getByText("notes/a-rhythm-drill.md")).toBeInTheDocument();
  });

  it("does not flash the legacy empty editor while the desktop vault is loading", () => {
    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);

    expect(screen.getByText(NOTES_UI_COPY.banners.loading)).toBeInTheDocument();
    expect(
      screen.queryByText("Open or create a note to start editing."),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("notes-codemirror-host")).not.toBeInTheDocument();
  });

  it("deletes the active note from the vault when the user confirms", async () => {
    render(<NotesPageClient resumeNoteId="notes/rhythm-drill.md" />);

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    await act(async () => {
      screen
        .getByRole("button", { name: "More note actions" })
        .click();
    });

    await act(async () => {
      screen
        .getByRole("button", { name: NOTES_UI_COPY.headerActions.delete })
        ?.click();
    });

    const dialog = screen.getByRole("alertdialog");

    await act(async () => {
      within(dialog)
        .getByRole("button", { name: NOTES_UI_COPY.headerActions.delete })
        .click();
    });

    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(
      screen.queryByRole("button", { name: "rhythm-drill.md" }),
    ).not.toBeInTheDocument();
  });
});
