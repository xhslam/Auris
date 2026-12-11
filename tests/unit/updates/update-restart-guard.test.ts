import {
  markUpdateRestartRecoverySaved,
  prepareDocumentsForUpdateRestart,
  registerUpdateRestartGuard,
  trackUpdateRestartRecovery,
} from "@/features/updates/update-restart-guard";

describe("update restart guard", () => {
  it("waits for all registered editor saves and does not ignore a failed save", async () => {
    let finish!: (value: boolean) => void;
    const save = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    const removeSave = registerUpdateRestartGuard(save);
    const removeConflict = registerUpdateRestartGuard(async () => false);
    try {
      const done = vi.fn();
      const first = prepareDocumentsForUpdateRestart().then(done);
      await Promise.resolve();
      expect(done).not.toHaveBeenCalled();
      finish(true);
      await first;
      expect(done).toHaveBeenCalledWith(false);
    } finally {
      removeSave();
      removeConflict();
    }
    await expect(prepareDocumentsForUpdateRestart()).resolves.toBe(true);
  });

  it("waits for a route-unmount recovery; an older completion cannot certify newer bytes", async () => {
    const draft = { vaultRoot: "/vault", path: "draft.md", rawSource: "one" };
    let finish!: (value: boolean) => void;
    void trackUpdateRestartRecovery(draft, new Promise<boolean>((resolve) => { finish = resolve; }));
    const result = prepareDocumentsForUpdateRestart();
    await Promise.resolve();
    void trackUpdateRestartRecovery({ ...draft, rawSource: "two" }, Promise.resolve(false));
    finish(true);
    await expect(result).resolves.toBe(false);
    markUpdateRestartRecoverySaved(draft.vaultRoot, draft.path, "one");
    await expect(prepareDocumentsForUpdateRestart()).resolves.toBe(false);
    markUpdateRestartRecoverySaved(draft.vaultRoot, draft.path, "two");
    await expect(prepareDocumentsForUpdateRestart()).resolves.toBe(true);
  });

  it("blocks restart after an editor throws while saving", async () => {
    const remove = registerUpdateRestartGuard(async () => { throw new Error("disk write failed"); });
    try {
      await expect(prepareDocumentsForUpdateRestart()).resolves.toBe(false);
    } finally {
      remove();
    }
  });
});
