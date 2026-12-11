// Await active editor saves and the asynchronous Notes → Settings handoff.
const pendingEditors = new Set<() => Promise<boolean>>();
const recoveries = new Map<string, { source: string; durable: Promise<boolean> }>();

function recoveryKey(vaultRoot: string | null, path: string): string {
  return JSON.stringify([vaultRoot, path]);
}

export function registerUpdateRestartGuard(prepare: () => Promise<boolean>): () => void {
  pendingEditors.add(prepare);
  return () => { pendingEditors.delete(prepare); };
}

export function trackUpdateRestartRecovery(
  draft: { vaultRoot: string | null; path: string; rawSource: string },
  write: Promise<boolean>,
): Promise<boolean> {
  const key = recoveryKey(draft.vaultRoot, draft.path);
  const entry = { source: draft.rawSource, durable: write.then((ok) => ok === true, () => false) };
  recoveries.set(key, entry);
  void entry.durable.then((ok) => {
    if (ok && recoveries.get(key) === entry) recoveries.delete(key);
  });
  return write;
}

export function markUpdateRestartRecoverySaved(vaultRoot: string | null, path: string, source: string): void {
  const key = recoveryKey(vaultRoot, path);
  if (recoveries.get(key)?.source === source) recoveries.delete(key);
}

export async function prepareDocumentsForUpdateRestart(): Promise<boolean> {
  try {
    if (!(await Promise.all([...pendingEditors].map((prepare) => prepare()))).every(Boolean)) return false;
    // If a newer recovery started during an await, it replaces its previous
    // entry. Never let the old completion stand in for the newer bytes.
    while (recoveries.size > 0) {
      const snapshot = [...recoveries.entries()];
      const results = await Promise.all(snapshot.map(([, entry]) => entry.durable));
      if (snapshot.some(([key, entry], index) => recoveries.get(key) === entry && !results[index])) return false;
    }
    return true;
  } catch {
    return false;
  }
}
