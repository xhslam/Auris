// Usage: node tests/benchmarks/benchmark-note-search.mjs [baseline Git ref]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";

const file = "src/features/notes/documents/document-search.ts";
async function load(source) {
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  return (await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`)).searchDocuments;
}
const before = await load(execFileSync("git", ["show", `${process.argv[2] ?? "7e8ef20"}:${file}`], { encoding: "utf8" }));
const after = await load(readFileSync(file, "utf8"));
const notes = Array.from({ length: 10_000 }, (_, i) => ({
  path: `area-${i % 17}/note-${i}.md`,
  rawSource: `${i % 10 < 3 ? "recall " : ""}${i % 7 === 0 ? "focus " : ""}${"text 中 pattern ".repeat(25)}`,
  parsed: { title: i % 6 === 0 ? `Review recall ${i}` : `A note ${i}`,
    tags: ["all", `tag${i % 13}`], headings: [{ text: i % 5 === 0 ? "Recall" : "Overview" }] },
}));
const reports = [];
for (const query of ["text", "recall focus", "#all", "#tag3 recall", "notfound", "note-5303"]) {
  const expected = before(notes, query);
  assert.deepEqual(after(notes, query), expected);
  const samples = [[], []];
  for (let i = -8; i < 48; i++) {
    const first = i & 1;
    for (const variant of [first, 1 - first]) {
      const start = performance.now();
      assert.equal((variant ? after : before)(notes, query).length, expected.length);
      if (i >= 0) samples[variant].push(performance.now() - start);
    }
  }
  const stat = entries => {
    const sorted = entries.sort((a, b) => a - b);
    return { p50: (sorted[23] + sorted[24]) / 2, p95: sorted[45] };
  };
  reports.push({ query, matches: expected.length, baseline: stat(samples[0]), candidate: stat(samples[1]) });
}
console.log(JSON.stringify(reports, null, 2));
