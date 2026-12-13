import type { NoteDocument } from "@/features/notes/documents/document-types";

export type VaultEntryKind = "directory" | "file";

export type VaultEntry = {
  kind: VaultEntryKind;
  mtime: string | null;
  name: string;
  path: string;
  size: number | null;
};

export type VaultSnapshot = {
  backlinks: Record<string, string[]>;
  documents: NoteDocument[];
  entries: VaultEntry[];
  generatedAt: string;
  rootPath: string | null;
  rootId?: string;
  generation?: number;
  revision?: number;
};

export type VaultSnapshotEnvelope = {
  generation: number;
  revision: number;
  rootId: string;
  snapshot: VaultSnapshot;
};

export type VaultViewState = {
  rootId: string;
  connection: "unknown" | "configured" | "unconfigured" | "error";
  entries: VaultEntry[] | null;
  entriesAreStale: boolean;
  activeDocumentAvailable: boolean;
  isInitialLoading: boolean;
  isRefreshing: boolean;
  isIndexing: boolean;
  indexedCount: number;
  indexableCount: number;
  errorMessage: string | null;
};

export type VaultListingMetadata = "names-only" | "complete" | "daily-names";

export type VaultListing = {
  entries: VaultEntry[];
  metadata: VaultListingMetadata;
  rootId: string;
  generation: number;
};

export type VaultChange = {
  paths: readonly string[];
  full: boolean;
  /** Exact structural paths reported by a completed local Vault operation. */
  structuralPaths?: readonly string[];
  // A real Win32 directory's own attributes changed; still notify media and
  // other subscribers, but this alone isn't evidence of changed note entries.
  directoryMetadataChanged?: true;
};

export type VaultClient = {
  rootScopedIo?: true;
  statEntry?: (path: string, expectedRoot?: string, inspectDirectory?: boolean) =>
    Promise<(VaultEntry & { directoryChildren?: readonly string[] | null }) | null>;
  copyEntry?: (fromPath: string, toPath: string, expectedRoot?: string) => Promise<void>;
  createDirectory: (path: string, expectedRoot?: string, exclusive?: boolean) => Promise<void>;
  // Create without replacing an existing file. Returns only newly created parent paths.
  createFile?: (path: string, content: string, expectedRoot?: string) => Promise<readonly string[]>;
  deleteEntry: (path: string, expectedRoot?: string) => Promise<void>;
  listEntries: (expectedRoot?: string, metadata?: VaultListingMetadata) => Promise<VaultEntry[]>;
  moveEntry: (fromPath: string, toPath: string, expectedRoot?: string) => Promise<void>;
  readFile: (path: string, expectedRoot?: string) => Promise<string | null>;
  renameEntry: (fromPath: string, toPath: string, expectedRoot?: string) => Promise<void>;
  restoreLastDeletedEntry?: (expectedRoot?: string) => Promise<string | null>;
  revealEntry?: (path: string) => Promise<void>;
  rootPath: string | null;
  subscribeToChanges: (listener: (change?: VaultChange) => void) => () => void;
  writeFile: (path: string, content: string, expectedRoot?: string) => Promise<void>;
};
