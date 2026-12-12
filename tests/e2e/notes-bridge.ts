import type { VaultChange } from "@/features/notes/vault/vault-types";
import type { Page } from "@playwright/test";
import type {
  AppRuntimeState,
  AppWorkspaceId,
  DesktopRuntimeState,
} from "@/features/app-runtime/app-runtime.types";

export async function installLocalNotesBridge(page: Page, extraNotes = 0) {
  await page.addInitScript((extraNotes) => {
    const runtimeStateStorageKey = "__desktopRuntimeState";
    const vaultFiles = new Map<string, string>([
      [
        "notes/rhythm-drill.md",
        "# Rhythm Drill\n\nRepeat the rhythm phrase until the stress pattern feels natural.\n",
      ],
      [
        "notes/pronunciation-sprint.md",
        "# Pronunciation Sprint\n\nFocus on connected speech and consonant release in longer phrases.\n",
      ],
    ]);
    const directories = new Set(extraNotes ? ["notes", "Archive"] : []);
    for (let i = 0; i < extraNotes; i++) {
      vaultFiles.set(`Archive/note-${i}.md`, "# Archived");
    }
    let listCalls = 0;
    let statCalls = 0;
    let vaultListeners: Array<(change?: VaultChange) => void> = [];

    function fileRecord(relativePath: string) {
      return {
        absolutePath: `C:/vault/${relativePath}`,
        fileName: relativePath.split("/").at(-1) ?? relativePath,
        relativePath,
        isDirectory: directories.has(relativePath),
      };
    }

    function listVaultFiles() {
      listCalls += 1;
      return [...directories, ...vaultFiles.keys()].map(fileRecord);
    }

    function notifyVaultChanged(path?: string, structural = false) {
      const change = path ? { paths: [path], full: false, structuralPaths: structural ? [path] : [] } : undefined;
      vaultListeners.forEach((listener) => listener(change));
    }

    const defaultRuntimeState: DesktopRuntimeState = {
      aiDock: {
        activeProvider: "gemini",
        activeView: "provider",
        isOpen: false,
        panelWidth: 420,
      },
      legacyRuntimeMigratedAt: null,
      lastRoute: "/notes",
      lastVisitedAt: null,
      lastWorkspace: "notes",
      primaryResumeId: null,
      primaryResumeType: null,
      updatedAt: null,
      windowBounds: null,
    };

    function readRuntimeState(): DesktopRuntimeState {
      const rawValue = window.localStorage.getItem(runtimeStateStorageKey);

      if (!rawValue) {
        return defaultRuntimeState;
      }

      try {
        return JSON.parse(rawValue) as DesktopRuntimeState;
      } catch {
        return defaultRuntimeState;
      }
    }

    function writeRuntimeState(nextState: DesktopRuntimeState) {
      window.localStorage.setItem(runtimeStateStorageKey, JSON.stringify(nextState));
      return nextState;
    }

    (
      window as Window & {
        __notesHarness?: {
          getFile: (relativePath: string) => string | null;
          listFiles: () => string[];
          counts: () => { listCalls: number; statCalls: number };
          replaceFile: (relativePath: string, content: string) => void;
        };
      }
    ).__notesHarness = {
      getFile(relativePath: string) {
        return vaultFiles.get(relativePath) ?? null;
      },
      listFiles() {
        return [...vaultFiles.keys()];
      },
      counts() { return { listCalls, statCalls }; },
      replaceFile(relativePath: string, content: string) {
        vaultFiles.set(relativePath, content);
        notifyVaultChanged();
      },
    };

    window.shadowingDesktop = {
      commands: {
        list: async () => [{ id: "notes.refresh", title: "Refresh vault" }],
        run: async () => ({ executed: true }),
      },
      downloads: {
        exportJson: async (filename: string) => ({
          path: `C:/Users/test/Downloads/${filename}`,
        }),
        getDirectoryInfo: async () => ({
          directoryPath: "C:/Users/test/Downloads",
        }),
        revealDirectory: async () => undefined,
      },
      plugins: {
        list: async () => [],
        openDirectory: async () => undefined,
        setEnabled: async () => [],
      },
      runtimeState: {
        get: async () => readRuntimeState(),
        importLegacy: async (legacyState: AppRuntimeState) =>
          writeRuntimeState({
            ...readRuntimeState(),
            ...legacyState,
            legacyRuntimeMigratedAt: "2026-03-26T00:00:00.000Z",
            updatedAt: "2026-03-26T00:00:00.000Z",
          }),
        setLastWorkspace: async (workspace: AppWorkspaceId) =>
          writeRuntimeState({
            ...readRuntimeState(),
            lastRoute:
              workspace === "home"
                ? "/"
                : workspace === "workspace"
                  ? "/notes"
                  : `/${workspace}`,
            lastVisitedAt: "2026-03-26T00:00:00.000Z",
            lastWorkspace: workspace,
            updatedAt: "2026-03-26T00:00:00.000Z",
          }),
      },
      system: {
        openUpgrade: async () => ({
          didOpen: true,
          targetUrl: "https://updates.example.com",
        }),
      },
      voiceEngine: {
        generate: async () => ({
          audioBase64: "",
          contentType: "audio/wav",
          durationMs: 0,
          transcriptWords: [],
        }),
        getCapabilities: async () => ({
          locales: ["en-US"],
          modes: ["preset"],
          supportsReferenceAudio: false,
          supportsStylePrompt: false,
        }),
        getStatus: async () => ({
          activeProvider: "windows",
          platform: "darwin",
          reason: null,
          state: "ready",
        }),
        start: async () => ({
          activeProvider: "windows",
          platform: "darwin",
          reason: null,
          state: "ready",
        }),
        stop: async () => ({
          activeProvider: "windows",
          platform: "darwin",
          reason: null,
          state: "ready",
        }),
      },
      vault: {
        createDirectory: async (relativePath: string) => {
          if (extraNotes) {
            if (directories.has(relativePath) || vaultFiles.has(relativePath)) throw new Error("EEXIST");
            directories.add(relativePath);
            notifyVaultChanged(relativePath, true);
          }
        },
        ...(extraNotes ? {
          createFile: async (relativePath: string, content: string) => {
            if (vaultFiles.has(relativePath) || directories.has(relativePath)) throw new Error("EEXIST");
            vaultFiles.set(relativePath, content);
            notifyVaultChanged(relativePath, true);
            return [];
          },
          statFile: async (relativePath: string) => {
            statCalls += 1;
            return directories.has(relativePath) || vaultFiles.has(relativePath) ? fileRecord(relativePath) : null;
          },
        } : {}),
        getDirectoryInfo: async () => ({
          directoryName: "English Vault",
          hasVault: true,
          pluginDirectory: "C:/vault/.shadowing/plugins",
          vaultPath: "C:/vault",
        }),
        listFiles: async () => listVaultFiles(),
        moveFile: async (fromPath: string, toPath: string) => {
          const content = vaultFiles.get(fromPath);
          if (content) {
            vaultFiles.delete(fromPath);
            vaultFiles.set(toPath, content);
            notifyVaultChanged();
          }
        },
        onDidChange: (listener: (change?: VaultChange) => void) => {
          vaultListeners.push(listener);

          return () => {
            vaultListeners = vaultListeners.filter((entry) => entry !== listener);
          };
        },
        pickDirectory: async () => ({
          directoryName: "English Vault",
          hasVault: true,
          pluginDirectory: "C:/vault/.shadowing/plugins",
          vaultPath: "C:/vault",
        }),
        readFile: async (relativePath: string) => vaultFiles.get(relativePath) ?? null,
        removeFile: async (relativePath: string) => {
          vaultFiles.delete(relativePath);
          notifyVaultChanged(extraNotes ? relativePath : undefined, true);
        },
        renameFile: async (fromPath: string, toPath: string) => {
          const content = vaultFiles.get(fromPath);
          if (content) {
            vaultFiles.delete(fromPath);
            vaultFiles.set(toPath, content);
            notifyVaultChanged();
          }
        },
        revealPluginsDirectory: async () => undefined,
        saveFile: async (relativePath: string, content: string | Uint8Array) => {
          if (typeof content !== "string") throw new Error("This text-only Vault fixture does not support binary files.");
          vaultFiles.set(relativePath, content);
          notifyVaultChanged();
        },
      },
      window: {
        showInFolder: async () => undefined,
      },
    };
  }, extraNotes);
}
