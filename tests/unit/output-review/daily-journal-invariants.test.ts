import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { countDailyJournalDays, readDailyJournalEvaluation } from "@/components/review/daily-journal-source";
import type { DesktopBridge, DesktopVaultFileRecord } from "@/platform/desktop/desktop-bridge";

function journalVault(directoryName: string, files: DesktopVaultFileRecord[] = [], source: string | null = null) {
  const directory = { directoryName, hasVault: true, pluginDirectory: null, vaultPath: `/vault/${directoryName}` };
  return {
    getDirectoryInfo: async () => directory,
    listFiles: async () => files,
    readFile: vi.fn<(path: string) => Promise<string | null>>(async () => source),
    onDidChange: () => () => undefined,
    pickDirectory: async () => directory,
    removeFile: async () => undefined,
    revealFile: async () => undefined,
    revealPluginsDirectory: async () => undefined,
    saveFile: async () => undefined,
  } satisfies DesktopBridge["vault"];
}

const today = "2024-02-29";

function februaryDate(offset: number) {
  return new Date(Date.UTC(2024, 1, 29 + offset)).toISOString().slice(0, 10);
}

describe("daily review journal invariants", () => {
  it("counts distinct past or present, nonempty daily journals regardless of file order or vault layout", async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(fc.integer({ min: -35, max: 0 }), { maxLength: 20 }),
      fc.integer({ min: 1, max: 35 }),
      async (pastOffsets, futureOffset) => {
        const accepted = [0, ...pastOffsets];
        for (const [directory, prefix] of [["DAily", ""], ["Learning", "daily/"]] as const) {
          const file = (name: string, size = 10, isDirectory = false): DesktopVaultFileRecord => ({
            absolutePath: `/vault/${directory}/${name}`, fileName: name.split("/").at(-1)!,
            relativePath: name, isDirectory, size,
          });
          const valid = accepted.map(offset => file(`${prefix}${februaryDate(offset)}.md`));
          const files = [
            file(`${prefix}${februaryDate(futureOffset)}.md`),
            file(`${prefix}2023-02-29.md`), // Date.parse rolls this over to March 1.
            file(`${prefix}2024-01-01.md`, 0),
            file(`${prefix}2024-01-02.md`, 10, true),
            file(`${prefix}nested/${today}.md`),
            file(`${prefix}2024-01-03.txt`),
            file(`${prefix ? "" : "daily/"}2024-01-04.md`),
            ...valid, ...valid,
          ];
          // The model counts generated day identities, not parsed file paths.
          const expected = new Set(accepted).size;
          expect(await countDailyJournalDays(journalVault(directory, files), today)).toBe(expected);
          expect(await countDailyJournalDays(journalVault(directory, [...files].reverse()), today)).toBe(expected);
        }
      },
    ), { seed: 221117, numRuns: 80 });
  });

  it("extracts exactly the original evaluation Markdown despite offset-changing math and heading lookalikes", async () => {
    await fc.assert(fc.asyncProperty(fc.record({
      depth: fc.integer({ min: 2, max: 5 }),
      title: fc.constantFrom("具体评价", "每日评价"),
      eol: fc.constantFrom("\n", "\r\n"),
      bom: fc.boolean(),
      mathTerms: fc.array(fc.nat(1000), { minLength: 1, maxLength: 4 }),
      ending: fc.constantFrom("same", "shallower", "eof"),
    }), async ({ depth, title, eol, bom, mathTerms, ending }) => {
      const h = "#".repeat(depth);
      const body = [`**完成 ${mathTerms[0]} 项**`, `${h}# 小结`, String.raw`保留 \(x+1\) 原样。`].join(eol + eol);
      const prefix = [
        ...mathTerms.map(term => String.raw`之前的公式 \[x+${term}\] 仍在原始正文。`),
        `\`\`\`md${eol}${h} ${title}${eol}伪造评价${eol}\`\`\``,
        `${h} ${title}`,
      ];
      const suffix = ending === "eof" ? [] : [`${ending === "same" ? h : h.slice(1)} 后续`, "不属于评价"];
      const source = `${bom ? "\uFEFF" : ""}${[...prefix, body, ...suffix].join(eol + eol)}${eol}`;
      const vault = journalVault("Learning", [], source);
      // Expected text is the preassembled source section, not a second AST parse.
      expect(await readDailyJournalEvaluation(vault, today)).toEqual({ status: "found", markdown: body });
      expect(vault.readFile).toHaveBeenCalledExactlyOnceWith(`daily/${today}.md`);
    }), { seed: 31203, numRuns: 80 });
  });
});

it("does not ask the desktop Vault to stat unrelated files just to count daily entries", async () => {
  const root = "/vault/Learning";
  const record = (relativePath: string, size: number | null = null): DesktopVaultFileRecord => ({
    absolutePath: `${root}/${relativePath}`, fileName: relativePath.split("/").at(-1)!, relativePath, size,
  });
  const listFiles = vi.fn(async () => [record("daily/2024-02-29.md"), record("daily/2024-02-01.md"),
    record("daily/2024-03-01.md"), record("daily/2024-02-30.md"), record("docs/2024-02-15.md"),
    record("daily/archive/2024-02-01.md")]);
  const statFile = vi.fn(async (path: string, _expectedRoot: string) => record(path, path.includes("02-01") ? 0 : 24));
  const vault = { ...journalVault("Learning"), listFiles, statFile };
  expect(await countDailyJournalDays(vault, today)).toBe(1);
  expect(listFiles).toHaveBeenCalledExactlyOnceWith(root, "daily-names");
  expect(statFile.mock.calls).toEqual([["daily/2024-02-29.md", root], ["daily/2024-02-01.md", root]]);
  expect(vault.readFile).not.toHaveBeenCalled();
});
