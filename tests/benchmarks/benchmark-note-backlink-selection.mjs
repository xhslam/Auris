// Usage: node tests/benchmarks/benchmark-note-backlink-selection.mjs [baseline Git ref]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";

const file = "src/features/notes/workspace/workspace-selectors.ts";
async function load(source) {
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  return (await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`)).selectDocumentBacklinks;
}
const versions = [await load(execFileSync("git", ["show", `${process.argv[2] ?? "7e8ef20"}:${file}`], { encoding: "utf8" })), await load(readFileSync(file, "utf8"))];
const notes = Array.from({ length: 10_001 }, (_, i) => ({ path: `folder/note-${i}.md`, parsed: { backlinks: [] } }));
const [hub, ...sources] = notes;
const state = { activePath: hub.path };
for (const count of [1, 10, 100, 10_000]) {
  const stride = Math.floor(sources.length / count);
  const expected = Array.from({ length: count }, (_, i) => sources[(i + 1) * stride - 1]);
  hub.parsed.backlinks = expected.map(note => note.path);
  const samples = [[], []];
  for (let i = -5; i < 28; i++) {
    for (const version of [i & 1, 1 - (i & 1)]) {
      const start = performance.now();
      const actual = versions[version](notes, state);
      if (i >= 0) samples[version].push(performance.now() - start);
      assert.equal(actual.length, expected.length);
      actual.forEach((note, index) => assert.equal(note, expected[index]));
    }
  }
  const stat = entries => {
    const sorted = entries.sort((a, b) => a - b);
    return { p50: (sorted[13] + sorted[14]) / 2, p95: sorted[26] };
  };
  console.log(JSON.stringify({ count, before: stat(samples[0]), after: stat(samples[1]) }));
}
