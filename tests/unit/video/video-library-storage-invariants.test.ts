import fc from "fast-check";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { createVideoLibraryRepository } = require("../../../electron/video-library-db.cjs");

describe("video library storage invariants", () => {
  it("leaves unused artifact paths alone across repository reopenings", async () => {
    const artifactState = fc.constantFrom("absent", "file", "directory");
    await fc.assert(fc.asyncProperty(artifactState, artifactState, fc.string({ maxLength: 30 }), async (analysis, transcodes, content) => {
      const root = await fs.mkdtemp(path.join(process.cwd(), ".video-library-test-"));
      try {
        const libraryPath = path.join(root, "media");
        const libraryDataPath = path.join(root, "app-data");
        const source = path.join(libraryPath, "lesson.mp4");
        await fs.mkdir(libraryPath);
        await fs.mkdir(libraryDataPath);
        await fs.writeFile(source, content);
        const artifacts = [["analysis", analysis], ["transcodes", transcodes]] as const;
        for (const [name, state] of artifacts) {
          const location = path.join(libraryDataPath, name);
          if (state === "file") await fs.writeFile(location, content);
          if (state === "directory") {
            await fs.mkdir(location);
            await fs.writeFile(path.join(location, "marker"), content);
          }
        }
        const settings = { libraryPath, libraryDataPath, databasePath: path.join(libraryDataPath, "library.db") };
        for (let opening = 0; opening < 2; opening++) {
          const repository = createVideoLibraryRepository(settings);
          try {
            expect(repository.getSnapshot().directory).toMatchObject({
              analysisDirectory: null, transcodesDirectory: null,
              thumbnailsDirectory: path.join(libraryDataPath, "thumbnails"),
            });
          } finally {
            repository.close();
          }
          expect(await fs.readdir(libraryPath)).toEqual(["lesson.mp4"]);
          expect(await fs.readFile(source, "utf8")).toBe(content);
          for (const [name, state] of artifacts) {
            const location = path.join(libraryDataPath, name);
            if (state === "absent") await expect(fs.lstat(location)).rejects.toMatchObject({ code: "ENOENT" });
            if (state === "file") expect(await fs.readFile(location, "utf8")).toBe(content);
            if (state === "directory") {
              expect(await fs.readdir(location)).toEqual(["marker"]);
              expect(await fs.readFile(path.join(location, "marker"), "utf8")).toBe(content);
            }
          }
        }
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    }), { seed: 8191537, numRuns: 27 });
  });
});
