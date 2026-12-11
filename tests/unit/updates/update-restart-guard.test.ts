import {
  prepareDocumentsForUpdateRestart,
  registerUpdateRestartGuard,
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

  it("blocks restart after an editor throws while saving", async () => {
    const remove = registerUpdateRestartGuard(async () => { throw new Error("disk write failed"); });
    try {
      await expect(prepareDocumentsForUpdateRestart()).resolves.toBe(false);
    } finally {
      remove();
    }
  });
});
