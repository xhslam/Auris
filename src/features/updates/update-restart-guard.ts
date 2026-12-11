// Register mounted document editors without coupling the update UI to Notes.
const pendingEditors = new Set<() => Promise<boolean>>();

export function registerUpdateRestartGuard(prepare: () => Promise<boolean>): () => void {
  pendingEditors.add(prepare);
  return () => { pendingEditors.delete(prepare); };
}

export async function prepareDocumentsForUpdateRestart(): Promise<boolean> {
  try {
    return (await Promise.all([...pendingEditors].map((prepare) => prepare()))).every(Boolean);
  } catch {
    return false;
  }
}
