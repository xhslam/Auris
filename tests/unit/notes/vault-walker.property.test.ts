import fc from "fast-check";
import { expect, it } from "vitest";
import { createVaultFileWalker } from "../../../electron/vault/vault-file-walker.cjs";

it("walks exactly the eligible entries irrespective of enumeration order and metadata errors", async () => {
  const selection = fc.record({
    folders: fc.uniqueArray(fc.constantFrom("normal", "中文", "with space", ".obsidian", "视频区")),
    files: fc.uniqueArray(fc.record({
      folder: fc.constantFrom("normal", "中文", "with space", ".obsidian", "视频区", ""),
      depth: fc.integer({ min: 0, max: 5 }),
      ordinal: fc.integer({ min: 0, max: 12 }),
      unreadable: fc.boolean(),
    }), { minLength: 1, maxLength: 40, selector: ({ folder, depth, ordinal }) => `${folder}/${depth}/${ordinal}` }),
    reverse: fc.boolean(),
  });
  await fc.assert(fc.asyncProperty(selection, async ({ folders, files, reverse }) => {
    const dirs = new Set<string>(folders);
    const data = new Map<string, (typeof files)[number]>();
    for (const file of files) {
      const segments = [file.folder, ...Array.from({ length: file.depth }, (_, i) => "sub-" + i)].filter(Boolean);
      for (let depth = 1; depth <= segments.length; depth++) dirs.add(segments.slice(0, depth).join("/"));
      // At nonzero depths include the depth in the stable filename too, so
      // every generated distinct input represents exactly one disk file.
      data.set([...segments, `note-${file.depth}-${file.ordinal}.md`].join("/"), file);
    }
    const metadata = new Date("2026-12-07T12:00:00.000Z");
    const omit = (relative: string) => /^(?:\.obsidian|视频区)(?:\/|$)/u.test(relative);
    const visibleDirs = [...dirs].filter(relative => !omit(relative));
    const visibleFiles = [...data].filter(([relative]) => !omit(relative));
    const expected = new Map<string, [boolean, string | null, number | null]>([
      ...visibleDirs.map((relative): [string, [boolean, null, null]] => [relative, [true, null, null]]),
      ...visibleFiles.map(([relative, file]): [string, [boolean, string | null, number | null]] =>
        [relative, [false, file.unreadable ? null : metadata.toISOString(), file.unreadable ? null : file.ordinal]]),
    ]);
    const keys = [...dirs, ...data.keys()];
    const walkedDirs: string[] = [];
    const statPaths: string[] = [];
    const walk = createVaultFileWalker({
      readdir: async absolute => {
        const relative = absolute.slice("/fixture".length).replace(/^\//u, "");
        walkedDirs.push(relative);
        const entries = keys.filter(key => (key.includes("/") ? key.slice(0, key.lastIndexOf("/")) : "") === relative)
          .map(key => ({ name: key.split("/").at(-1)!, isDirectory: () => dirs.has(key) }));
        return reverse ? entries.reverse() : entries;
      },
      stat: async absolute => {
        const relative = absolute.slice("/fixture/".length);
        statPaths.push(relative);
        const file = data.get(relative);
        if (!file || file.unreadable) throw new Error("metadata unavailable");
        return { mtime: metadata, size: file.ordinal };
      },
    });
    const result = await walk("/fixture");
    expect(result.map(row => row.relativePath)).toEqual([...expected.keys()].sort(new Intl.Collator().compare));
    expect(new Map(result.map(row => [row.relativePath, [row.isDirectory === true, row.mtime ?? null, row.size ?? null]]))).toEqual(expected);
    expect(new Set(walkedDirs)).toEqual(new Set(["", ...visibleDirs]));
    expect(statPaths.sort()).toEqual(visibleFiles.map(([relative]) => relative).sort());
    statPaths.length = 0;
    const namesOnly = await walk("/fixture", { mode: "names-only" });
    expect(namesOnly.map(row => row.relativePath)).toEqual(result.map(row => row.relativePath));
    expect(statPaths).toEqual([]);
  }), { numRuns: 100 });
});

it.each(["/fixture", "/fixture/DAILY"])("limits daily journal discovery to one directory in %s", async root => {
  const directory = (name: string) => ({ name, isDirectory: () => true });
  const file = (name: string) => ({ name, isDirectory: () => false });
  const nestedRoot = root === "/fixture";
  const dailyDir = nestedRoot ? "/fixture/daily" : root;
  const visited: string[] = [];
  const walk = createVaultFileWalker({
    readdir: async path => {
      visited.push(path);
      if (nestedRoot && path === root) return [directory("docs"), directory("daily"), file("2024-02-01.md")];
      if (path === dailyDir) return [directory("nested"), file("2024-02-02.md"), file("draft.md"), directory("2024-02-04.md")];
      throw new Error("Unexpected traversal: " + path);
    },
    stat: async () => { throw new Error("Names-only discovery must not stat files"); },
  });
  expect((await walk(root, { mode: "daily-names" })).map(x => x.relativePath))
    .toEqual([`${nestedRoot ? "daily/" : ""}2024-02-02.md`]);
  expect(visited).toEqual(nestedRoot ? [root, dailyDir] : [root]);
});
