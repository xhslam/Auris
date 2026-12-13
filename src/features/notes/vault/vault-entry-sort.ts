import type { VaultEntry } from "@/features/notes/vault/vault-types";

function compareEntries(left: VaultEntry, right: VaultEntry) {
  if (left.kind !== right.kind) {
    return left.kind === "directory" ? -1 : 1;
  }
  return left.path.localeCompare(right.path);
}

export function sortVaultEntries(entries: VaultEntry[]) {
  return [...entries].sort(compareEntries);
}

/** Only the fresh array is mutated; insert after ties, as in a stable sort. */
export function insertVaultEntries(sorted: VaultEntry[], additions: VaultEntry[]) {
  if (additions.length > 16) return sorted.concat(additions).sort(compareEntries);
  for (const entry of additions) {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const middle = lo + Math.floor((hi - lo) / 2);
      if (compareEntries(sorted[middle], entry) <= 0) lo = middle + 1;
      else hi = middle;
    }
    sorted.splice(lo, 0, entry);
  }
  return sorted;
}
