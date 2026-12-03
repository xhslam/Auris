import { createNotesMarkdownProcessor } from "@/features/notes/markdown/notes-markdown-dialect";
import { assertNotesMarkdownNestingSafe } from "@/features/notes/markdown/notes-markdown-nesting";
import type { DesktopBridge } from "@/platform/desktop/desktop-bridge";

type JournalVault = DesktopBridge["vault"];
export type DailyEvaluationVault = Pick<JournalVault, "getDirectoryInfo" | "readFile">;

export async function getDailyJournalPrefix(vault: DailyEvaluationVault) {
  const directory = await vault.getDirectoryInfo();
  if (!directory.hasVault) return null;
  return directory.directoryName?.toLowerCase() === "daily" ? "" : "daily/";
}

function extractDailyEvaluation(markdown: string) {
  // Use original offsets, before the Notes math normalizer can insert lines.
  const source = markdown.replace(/^\uFEFF/u, "");
  assertNotesMarkdownNestingSafe(source);
  const { children } = createNotesMarkdownProcessor().parse(source);
  const start = children.findIndex(node => node.type === "heading"
    && node.children.length === 1
    && node.children[0].type === "text"
    && ["具体评价", "每日评价"].includes(node.children[0].value.trim()));
  const heading = children[start];
  if (heading?.type !== "heading" || heading.position?.end.offset === undefined) return "";
  const end = children.find((node, index) =>
    index > start && node.type === "heading" && node.depth <= heading.depth);
  return source.slice(heading.position.end.offset, end?.position?.start.offset).trim();
}

export async function readDailyJournalEvaluation(vault: DailyEvaluationVault | undefined, date: string) {
  const prefix = vault ? await getDailyJournalPrefix(vault) : null;
  if (!vault || prefix === null) return { status: "vault_not_selected" } as const;
  const journal = await vault.readFile(`${prefix}${date}.md`);
  if (journal === null) return { status: "journal_not_found" } as const;
  const markdown = extractDailyEvaluation(journal);
  return markdown ? { status: "found", markdown } as const : { status: "evaluation_not_found" } as const;
}

export async function countDailyJournalDays(vault: JournalVault, today: string) {
  const prefix = await getDailyJournalPrefix(vault);
  if (prefix === null) return 0;

  const days = new Set<string>();
  for (const file of await vault.listFiles()) {
    if (file.isDirectory || file.size === 0 || !file.relativePath.startsWith(prefix)) continue;
    const date = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(file.relativePath.slice(prefix.length))?.[1];
    if (!date || date > today) continue;
    const timestamp = Date.parse(`${date}T00:00:00Z`);
    if (Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date) {
      days.add(date);
    }
  }
  return days.size;
}
