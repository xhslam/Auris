import type { VaultChange, VaultListingMetadata } from "@/features/notes/vault/vault-types";
import type {
  DesktopBridge,
  DesktopPluginRecord,
  DesktopVaultDirectoryInfo,
  DesktopVaultFileRecord,
} from "@/platform/desktop/desktop-bridge";
import type { NotesDirectoryInfo } from "@/features/notes/note-types";

export type DesktopVaultService = {
  copyEntry: (fromPath: string, toPath: string, expectedRoot?: string) => Promise<void>;
  createDirectory: NonNullable<DesktopBridge["vault"]["createDirectory"]>;
  createFile?: DesktopBridge["vault"]["createFile"];
  getDirectoryInfo: () => Promise<NotesDirectoryInfo>;
  listFiles: DesktopBridge["vault"]["listFiles"];
  statFile?: NonNullable<DesktopBridge["vault"]["statFile"]>;
  listMarkdownFiles: () => Promise<DesktopVaultFileRecord[]>;
  moveMarkdownFile: (fromPath: string, toPath: string, expectedRoot?: string) => Promise<void>;
  openPluginsDirectory: () => Promise<void>;
  pickDirectory: () => Promise<NotesDirectoryInfo>;
  pickFile?: () => Promise<{ directoryInfo: NotesDirectoryInfo; selectedFilePath: string | null }>;
  readMarkdownFile: (relativePath: string, expectedRoot?: string) => Promise<string | null>;
  renameMarkdownFile: (fromPath: string, toPath: string, expectedRoot?: string) => Promise<void>;
  removeMarkdownFile: DesktopBridge["vault"]["removeFile"];
  restoreLastDeletedEntry: (expectedRoot?: string) => Promise<string | null>;
  revealEntry: (relativePath: string) => Promise<void>;
  saveMarkdownFile: (relativePath: string, content: string, expectedRoot?: string) => Promise<void>;
  subscribeToChanges: (listener: (change?: VaultChange) => void) => () => void;
};

function toNotesDirectoryInfo(directoryInfo: DesktopVaultDirectoryInfo): NotesDirectoryInfo {
  return {
    connectionStatus: directoryInfo.hasVault ? "configured" : "unconfigured",
    directoryName: directoryInfo.directoryName,
    isConfigured: directoryInfo.hasVault,
    isDesktopVault: directoryInfo.hasVault,
    isSupported: true,
    pluginDirectory: directoryInfo.pluginDirectory,
    vaultPath: directoryInfo.vaultPath,
  };
}

function sortFiles(files: DesktopVaultFileRecord[]) {
  return [...files].sort((left, right) => left.relativePath.localeCompare(right.relativePath));
}

function isMarkdownFile(record: DesktopVaultFileRecord) {
  return record.fileName.toLowerCase().endsWith(".md");
}

function requireVaultCapability<T>(
  capability: T | undefined,
  capabilityName: string,
): T {
  if (!capability) {
    throw new Error(`DESKTOP_VAULT_CAPABILITY_UNAVAILABLE:${capabilityName}`);
  }

  return capability;
}

export function createDesktopVaultService(bridge: DesktopBridge): DesktopVaultService {
  async function listFiles(expectedRoot?: string, metadata?: VaultListingMetadata) {
    if (metadata !== undefined) return sortFiles(await bridge.vault.listFiles(expectedRoot, metadata));
    return sortFiles(await (expectedRoot === undefined ? bridge.vault.listFiles() : bridge.vault.listFiles(expectedRoot)));
  }

  const filePicker = bridge.vault.pickFile
    ? {
        async pickFile() {
          const selection = await bridge.vault.pickFile!();
          return {
            directoryInfo: toNotesDirectoryInfo(selection),
            selectedFilePath: selection.selectedFilePath,
          };
        },
      }
    : {};

  return {
    async copyEntry(fromPath, toPath, ...options) {
      await requireVaultCapability(bridge.vault.copyFile, "copyFile")(fromPath, toPath, ...options);
    },
    async createDirectory(relativePath, ...options) {
      await requireVaultCapability(bridge.vault.createDirectory, "createDirectory")(relativePath, ...options);
    },
    createFile: bridge.vault.createFile,
    async getDirectoryInfo() {
      return toNotesDirectoryInfo(await bridge.vault.getDirectoryInfo());
    },
    listFiles,
    statFile: bridge.vault.statFile,
    async listMarkdownFiles() {
      const files = await listFiles();
      return sortFiles(files.filter(isMarkdownFile));
    },
    async moveMarkdownFile(fromPath: string, toPath: string, expectedRoot?: string) {
      await requireVaultCapability(bridge.vault.moveFile, "moveFile")(fromPath, toPath, ...(expectedRoot === undefined ? [] : [expectedRoot] as const));
    },
    async openPluginsDirectory() {
      await bridge.vault.revealPluginsDirectory();
    },
    async pickDirectory() {
      return toNotesDirectoryInfo(await bridge.vault.pickDirectory());
    },
    ...filePicker,
    async readMarkdownFile(relativePath: string, expectedRoot?: string) {
      return expectedRoot === undefined ? bridge.vault.readFile(relativePath) : bridge.vault.readFile(relativePath, expectedRoot);
    },
    async renameMarkdownFile(fromPath: string, toPath: string, expectedRoot?: string) {
      await requireVaultCapability(bridge.vault.renameFile, "renameFile")(fromPath, toPath, ...(expectedRoot === undefined ? [] : [expectedRoot] as const));
    },
    async removeMarkdownFile(relativePath, ...options) {
      await bridge.vault.removeFile(relativePath, ...options);
    },
    async restoreLastDeletedEntry(...options) {
      return requireVaultCapability(bridge.vault.restoreLastDeleted, "restoreLastDeleted")(...options);
    },
    async revealEntry(relativePath: string) {
      await requireVaultCapability(bridge.vault.revealFile, "revealFile")(
        relativePath,
      );
    },
    async saveMarkdownFile(relativePath: string, content: string, expectedRoot?: string) {
      if (expectedRoot === undefined) await bridge.vault.saveFile(relativePath, content);
      else await bridge.vault.saveFile(relativePath, content, expectedRoot);
    },
    subscribeToChanges(listener: (change?: VaultChange) => void) {
      return bridge.vault.onDidChange(listener);
    },
  };
}

export type DesktopPluginService = {
  listPlugins: () => Promise<DesktopPluginRecord[]>;
  openPluginsDirectory: () => Promise<void>;
  setPluginEnabled: (pluginId: string, enabled: boolean) => Promise<DesktopPluginRecord[]>;
};

export function createDesktopPluginService(bridge: DesktopBridge): DesktopPluginService {
  return {
    async listPlugins() {
      return bridge.plugins.list();
    },
    async openPluginsDirectory() {
      await bridge.plugins.openDirectory();
    },
    async setPluginEnabled(pluginId: string, enabled: boolean) {
      return bridge.plugins.setEnabled(pluginId, enabled);
    },
  };
}
