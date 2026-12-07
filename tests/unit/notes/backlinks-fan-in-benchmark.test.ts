import { expect, it } from "vitest";
import { buildBacklinksIndex, buildTargetLookup, updateBacklinksIndex } from "@/features/notes/documents/backlinks";
import type { NoteDocument } from "@/features/notes/documents/document-types";

function note(path: string, targets: string[]): NoteDocument {
  return {
    path, fileName: path, basename: path.slice(0, -3), frontmatter: {},
    formatId: "markdown", mtime: null, rawSource: "",
    parsed: {
      backlinks: [], embeds: [], headings: [], tags: [], tasks: [], title: null,
      wordCount: 0, links: targets.map(target => ({ target, alias: null, heading: null })),
    },
  };
}

it.skipIf(process.env.AURIS_BACKLINKS_BENCHMARK !== "1")("measures a 10k-note hub", () => {
  const hub = note("hub.md", []);
  const sources = Array.from({ length: 10_000 }, (_, i) => note(`source-${i}.md`, ["hub", "hub.md"]));
  const documents = [hub, ...sources];
  const expected = sources.map(source => source.path);
  const samples = [];
  for (let i = -4; i < 20; i++) {
    const started = performance.now();
    const index = buildBacklinksIndex(documents);
    const elapsed = performance.now() - started;
    expect(index[hub.path]).toEqual(expected);
    if (i >= 0) samples.push(elapsed);
  }
  console.log(JSON.stringify({ scenario: "10k-note hub", samples }));
}, 30_000);

it.skipIf(process.env.AURIS_BACKLINKS_EDIT_BENCHMARK !== "1")("measures body-only derivation with a 10k-note index", () => {
  const edited = note("edited.md", ["target"]);
  const target = note("target.md", []);
  const previous = Object.fromEntries([
    [target.path, [edited.path]],
    ...Array.from({ length: 10_000 }, (_, i) => [`another-${i}.md`, []]),
  ]);
  const input = {
    changedDocuments: [{ ...edited, rawSource: "Only the body changed" }],
    previousDocumentsByPath: new Map([[edited.path, edited]]),
    targetLookup: buildTargetLookup([edited, target]),
  };
  const samples = [];
  for (let i = -4; i < 24; i++) {
    const started = performance.now();
    let result = previous;
    for (let edit = 0; edit < 40; edit++) result = updateBacklinksIndex(previous, input);
    const elapsed = (performance.now() - started) / 40;
    expect(result).toBe(previous);
    if (i >= 0) samples.push(elapsed);
  }
  console.log(JSON.stringify({ scenario: "body-only derivation", samples }));
}, 30_000);
