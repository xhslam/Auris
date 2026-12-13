import type { DesktopVaultService } from "@/platform/desktop/vault-service";
import type { VaultChange, VaultClient, VaultEntry, VaultListingMetadata } from "@/features/notes/vault/vault-types";
import { isHiddenVaultPath } from "@/features/notes/vault/vault-path";

export type DesktopVaultClient = VaultClient & {
  getDirectoryInfo: () => Promise<Awaited<ReturnType<DesktopVaultService["getDirectoryInfo"]>>>;
  openPluginsDirectory: () => Promise<void>;
  pickDirectory: () => Promise<Awaited<ReturnType<DesktopVaultService["pickDirectory"]>>>;
  pickFile?: () => Promise<Awaited<ReturnType<NonNullable<DesktopVaultService["pickFile"]>>>>;
};

function toVaultEntry(
  record: Awaited<ReturnType<DesktopVaultService["listFiles"]>>[number],
): VaultEntry {
  return {
    kind: record.isDirectory ? "directory" : "file",
    mtime: record.mtime ?? null,
    name: record.fileName,
    path: record.relativePath,
    size: typeof record.size === "number" ? record.size : null,
  };
}

export function createDesktopVaultClient(service: DesktopVaultService): DesktopVaultClient {
  let rootRequest = 0;
  const client: DesktopVaultClient = {
    rootScopedIo: true,
    async copyEntry(fromPath, toPath, expectedRoot = client.rootPath ?? undefined) {
      await service.copyEntry(fromPath, toPath, expectedRoot);
    },
    async createDirectory(path, expectedRoot = client.rootPath ?? undefined, exclusive) {
      await service.createDirectory(path, expectedRoot, exclusive);
    },
    createFile: service.createFile ? (path, content, expectedRoot = client.rootPath ?? undefined) =>
      service.createFile!(path, content, expectedRoot) : undefined,
    async deleteEntry(path, expectedRoot = client.rootPath ?? undefined) {
      await service.removeMarkdownFile(path, expectedRoot);
    },
    async getDirectoryInfo() {
      const request = ++rootRequest;
      const info = await service.getDirectoryInfo();
      if (request === rootRequest) client.rootPath = info.vaultPath ?? null;
      return info;
    },
    statEntry: service.statFile ? async (path, expectedRoot = client.rootPath ?? undefined, inspectDirectory) => {
      if (!expectedRoot || isHiddenVaultPath(path)) return null;
      const record = inspectDirectory
        ? await service.statFile!(path, expectedRoot, true)
        : await service.statFile!(path, expectedRoot);
      return record ? {
        ...toVaultEntry(record),
        ...(record.directoryChildren !== undefined ? { directoryChildren: record.directoryChildren } : {}),
      } : null;
    } : undefined,
    async listEntries(expectedRoot?: string, metadata?: VaultListingMetadata) {
      const root = expectedRoot ?? client.rootPath ?? undefined;
      const records = metadata === undefined ? await service.listFiles(root) : await service.listFiles(root, metadata);
      return records.map(toVaultEntry)
        .filter((entry) => !isHiddenVaultPath(entry.path));
    },
    async moveEntry(fromPath: string, toPath: string, expectedRoot?: string) {
      await service.moveMarkdownFile(fromPath, toPath, expectedRoot ?? client.rootPath ?? undefined);
    },
    async openPluginsDirectory() {
      await service.openPluginsDirectory();
    },
    async pickDirectory() {
      const request = ++rootRequest;
      const info = await service.pickDirectory();
      if (request === rootRequest) client.rootPath = info.vaultPath ?? null;
      return info;
    },
    async pickFile() {
      if (!service.pickFile) {
        throw new Error("DESKTOP_VAULT_CAPABILITY_UNAVAILABLE:pickFile");
      }
      const request = ++rootRequest;
      const selection = await service.pickFile();
      if (request === rootRequest) client.rootPath = selection.directoryInfo.vaultPath ?? null;
      return selection;
    },
    async readFile(path: string, expectedRoot?: string) {
      return service.readMarkdownFile(path, expectedRoot ?? client.rootPath ?? undefined);
    },
    async renameEntry(fromPath: string, toPath: string, expectedRoot?: string) {
      await service.renameMarkdownFile(fromPath, toPath, expectedRoot ?? client.rootPath ?? undefined);
    },
    async restoreLastDeletedEntry(expectedRoot = client.rootPath ?? undefined) {
      return service.restoreLastDeletedEntry(expectedRoot);
    },
    async revealEntry(path: string) {
      await service.revealEntry(path);
    },
    rootPath: null,
    subscribeToChanges(listener: (change?: VaultChange) => void) {
      return service.subscribeToChanges(listener);
    },
    async writeFile(path: string, content: string, expectedRoot?: string) {
      await service.saveMarkdownFile(path, content, expectedRoot ?? client.rootPath ?? undefined);
    },
  };

  return client;
}
