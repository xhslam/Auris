type VaultWatchDecision =
  | { kind: "directory-metadata" | "full" | "ignore" }
  | { kind: "path"; path: string };

export function createVaultWatchClassifier(options: {
  vaultRoot: string;
  temporaryPaths?: ReadonlySet<string>;
  platform?: NodeJS.Platform;
  lstat?: (path: string) => Promise<{
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
  } | null>;
  realpath?: (path: string) => Promise<string>;
  probeTimeoutMs?: number;
}): (eventType: string, filename: string | Buffer | null) => Promise<VaultWatchDecision>;
