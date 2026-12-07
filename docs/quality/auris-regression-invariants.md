# Auris performance and correctness — first batch

Baseline `7e8ef20`, Windows, Node v22.21.1, Vitest 4.1.0. This is an isolated worktree change, not a release or an end-to-end application benchmark.

## Performance

| Workload | Baseline | Candidate | Evidence |
| --- | ---: | ---: | --- |
| 10,000 sources link to one note, p50 | 486.8 ms | 62.0 ms | 7.85×; 20 samples per version after four warmups, outputs checked |
| Same, p95 | 523.5 ms | 79.0 ms | 6.63×; empirical nearest-rank p95 |
| Real disk, 10,000 notes, first search | 2393.4 ms | 1946.0 ms | One observation per version; not a reliable improvement estimate |
| Real disk, save + refresh, p50 | 202.9 ms | 176.3 ms | Six observations per version; 10,000 stats, two reads and one parse per save in both |
| Real disk, rename + refresh | 492.0 ms | 441.1 ms | One observation per version, two directory listings per rename in both |

The hub benchmark times only backlink construction in a warm Node test worker, excluding fixture creation, assertions, disk, IPC and renderer. Versions ran as sequential groups on the same workstation, not interleaved; no peak-memory or Electron latency claim. Sparse real-disk results do not establish a speedup: operation counts were unchanged and baseline/candidate first-search CPU times were 3281/3282 ms. Full refresh still enumerates every file. No desktop feature or module was removed. Scoped production source changes are +16/−6 physical lines against the 181,973-line baseline; the 50% goal is not met.

```bash
AURIS_BACKLINKS_BENCHMARK=1 npx vitest run tests/unit/notes/backlinks-fan-in-benchmark.test.ts --maxWorkers=1
AURIS_VAULT_DISK_BENCHMARK=1 npx vitest run tests/unit/notes/large-vault-disk-benchmark.test.ts --maxWorkers=1
```

## Historical regression ledger (seeded subset)

| Commit | Behavior | Executable property and evidence |
| --- | --- | --- |
| `18f36eb` | Body-only edits keep the public backlink index, while topology edits must reflect a rebuild | `tests/unit/notes/backlinks-invariants.test.ts`, seed 93618, 80 edit sequences via `createVaultStore`; root index compared without reordering arrays, body edit compares reference. Forcing an unconditional rebuild failed the identity assertion. |
| `eafef43` | Slow session hydration must not overwrite the restored note with the eager first note; explicit resume takes priority | `tests/unit/notes/use-notes-documents-save-integrity.test.tsx`, seed 140, 20 generated path/resume pairs plus two fixed cases. Switching to the eager path in the updater failed. |
| `1cbf5bf` | A 21-day cycle wraps back to Day 1; fill height tracks the day | `tests/component/review/output-review-page.test.tsx`, seed 12121, 30 generated cases plus 21/22. Removing wrap rendered Day 22 where Day 1 was required. This does not prove CSS geometry. |
| Found this batch | Distinct alias maps can share one wiki-link fingerprint | `tests/unit/notes/backlinks-invariants.test.ts`; red on the unmodified implementation, green with exact lookup comparison before reuse. |

There are 252 commits reachable from the baseline and 66 title matches for the first-pass fix/regression search. The table is not a count of every historical bug: other commits, issues, and domains remain unaudited. Mutation checks used temporary source changes in this worktree and were restored.

## Proofs, finite checks and counterexamples

**Backlink deduplication and exact order (inductive argument, not machine-checked).** Fix the ordered input and the lookup, which are built identically before edge traversal. For any prefix of that traversal, the invariant for a target is: its output array contains each source that has yielded a valid incoming edge exactly once, in first-encounter order; its membership set contains exactly those same sources (an absent set means empty). Both start empty. Unresolved or self-edges change neither; repeated sources are already in the set and change neither; a new source is added to the set and pushed to the array, exactly matching the previous implementation's `includes` check followed by append. The resolver only returns paths fed into the lookup from the same input, so each truthy resolved target has a preinitialized output array. The optimization removes repeated scans and copies at high fan-in, with auxiliary membership storage proportional to the number of distinct edges. It does not change the resolver's ordering rules. The bounded check covers all 64 directed loop-free graphs on three fixed paths in all six orders (384 graph/order pairs), representing each present edge twice; another property uses 300 generated simple-path lists including duplicate source paths, missing targets and self links (seed 181973).

**Reusing a Vault backlink index (conditional argument).** Assume plain immutable documents, unchanged length/order/Markdown identity, and equal path, title, extracted alias sequence and ordered outgoing raw target sequence. Each document then makes identical lookup insertions. Induction on ordered insertions yields the same first-wins lookup. With the same source paths and target sequence, the candidate resolver yields the same edges in the same order. The previous argument therefore gives identical outputs; reuse is sound under these assumptions. This does not justify skipping a rebuild if documents may mutate in place or if a future resolver reads more fields. The Vault property exercises generated writes, aliases, duplicates, relative targets, body edits, deletion and rename through public refresh rather than reimplementing the publish guard.

**Order matters (counterexample).** `one/x.md`, `two/x.md` and `src.md` with `[[x]]`: swapping the first two documents changes the winning lookup and moves the incoming edge. Ignoring input order is unsound.

**Fingerprint alone does not identify a lookup (counterexample and fix).** On `note.md`, replacing alias `an` with `c0` leaves the old polynomial fingerprint unchanged (`97×31+110 = 99×31+48`), yet changes the resolver outputs for both keys. Matching size plus equal mapped path for every key proves equality of the finite maps; the candidate uses that check before returning the previous index. The existing fingerprint stays available as a cheap rejection filter rather than the authority for reuse. The editor also observes resolver identity, so a new resolver invalidates its cached decorations even on equal fingerprint.

**Still open:** application-wide invariants, crash consistency and external-writer races, full generation/revision scheduling, search equivalence, desktop flows and cross-platform packaging. No broad safety or compatibility claim is based on these properties alone.

## Scope and verification limits

The production change is internal to `src/features/notes/documents/backlinks.ts`; editor, vault, storage formats and IPC interfaces are unchanged. Compared against VMark's ISC-licensed [source Wiki-link actions](https://github.com/xiaolai/vmark/blob/7c409688dc510d87183bdc46308e1ee645c2579f/src/plugins/sourceWikiLinkPopup/sourceWikiLinkActions.ts) and adjacent popup view at the pinned commit. Those actions deal with editing/navigating targets and do not provide Auris's Vault backlink accumulation or cache-equality check. No upstream code was copied.

The full baseline test run timed out with preexisting failures already visible. Next.js generated a production build and the standalone production bundle patch checker passed after the enclosing command timed out; this is not an Electron launch or packaged smoke test. Feature ledger and desktop IPC contract checks passed on the baseline. Candidate touched-file lint and `git diff --check` passed. Full lint/typecheck results and Electron end-to-end results are not claimed.

## Second batch — Windows desktop verification, search, and backlink selection

The first-batch measurements above remain historical. **Cumulative source footprint through this batch:** −478 physical lines (`181,973 → 181,495`, approximately 0.26%), including 459 lines in eight removed modules. No tests, routes, IPC contracts, or installed-user data were removed. `git diff --numstat 7e8ef20 -- src electron scripts native` reproduces the reported delta. The removed paths are the inactive desktop loading shell, old training-history adapter, unused sessions HTTP client and its desktop-request helper, old Markdown preview helper, Notes tag editor and workbench header, and obsolete Notes reading-theme hook. The sessions API routes remain. Static imports, exported names, configuration and dynamic/module path references were checked before removal; the only runtime import among those paths was inside the removed pair.

| Warm CPU workload (10,000-note fixture) | Baseline p50 | Candidate p50 | Interpretation |
| --- | ---: | ---: | --- |
| Select notes for 10,000 backlinks to the active note | 204.04 ms | 0.92 ms | ~221× on this function; p95 295.49 → 2.07 ms |
| Same selector, 100 backlinks | 3.46 ms | 0.75 ms | ~4.6× |
| Same selector, 10 backlinks | 0.378 ms | 0.395 ms | Both use direct lookup; no material gain |
| Search for text present in every body | 4.42 ms | 3.20 ms | ~1.38× |
| Exact tag present on every document | 2.01 ms | 1.32 ms | ~1.52× |
| No-result search | 4.66 ms | 4.79 ms | ~3% slower; other selective queries were mixed |

Baseline and candidate alternate in one process after warmup (28 measured pairs per backlink case and 48 per search case). Selection asserts the identity and order of every returned note. These are not SQLite, filesystem, Electron rendering, or whole-application timings. Do not multiply these ratios by the first-batch backlink-construction ratio.

```bash
node tests/benchmarks/benchmark-note-backlink-selection.mjs 7e8ef20
node tests/benchmarks/benchmark-note-search.mjs 7e8ef20
```

**Selection equivalence (manual argument):** after scanning any prefix, the lookup maps each seen path to the earliest document with that path. The next document adds an entry only when its path is absent, preserving that invariant. Therefore each lookup returns the same object as `find` on the whole list. Walking backlink paths in their existing order, skipping missing entries and retaining duplicate references, produces the same output. The large branch changes time from O(number of notes × number of backlinks) to expected O(notes + backlinks) at O(notes) auxiliary memory; the small branch avoids building a map. Seed `765942`, 500 cases, `tests/unit/notes/workspace-backlinks-equivalence.test.ts`.

**Scoring equivalence (manual argument):** `scoreMatch` rejects precisely when a required tag is absent or a required text term matches none of the five field categories. For accepted documents, the five weights add to the old score minus `3 × number of requested tag filters`, a constant within the query. This preserves score ordering. Iterating each bucket in insertion order preserves original order for ties. The empty-query path returns the original array. Seed `340600`, 400 cases, `tests/unit/notes/document-search-equivalence.test.ts`. The pinned VMark file [`src-tauri/src/content_search.rs`](https://github.com/xiaolai/vmark/blob/7c409688dc510d87183bdc46308e1ee645c2579f/src-tauri/src/content_search.rs) instead performs bounded disk scanning with line-level matches. Its partial-result contract is not applicable to Auris's ranked in-memory results; no code was copied.

| Additional historical fix | Property and counterexample evidence |
| --- | --- |
| `22fb5ec` | Distinct, valid, past-or-present journal dates count equally across vault layouts and file orders (80 cases, seed 221117). Removing calendar round-trip validation counts `2023-02-29.md` incorrectly. |
| `c3d4ad4` | The evaluation section returns original Markdown despite BOM, CRLF, fenced pseudo-headings, and math changing parser offsets (80 cases, seed 31203). Slicing original text with normalized offsets loses content with `\[x+0\]`. |
| `53401b5` | Reopening the video library does not create or modify unused analysis/transcode directories or files (27 runs, seed 8191537). The historical parent implementation creates both paths when missing. |

**Validation:** final `npm run build` including postbuild, 122 targeted tests across 17 files, changed-file ESLint, feature ledger, desktop IPC contract and `git diff --check` passed. The final Windows Electron Notes Explorer smoke (`tests/electron/notes-explorer-polish-smoke.cjs`) used a fresh isolated profile and synthetic vault: open, filter, collapse, refresh and theme checks passed with no page errors. It is neither a packaged installer test nor evidence of app-wide speed or all-route compatibility.

**Next unresolved work:** manual saves and untyped watcher notifications can both request directory reconciliation, which does 10,000 metadata reads for 10,000 files. Suppressing either with a time window alone can hide an unrelated add, rename or delete. A faster replacement must carry change identity and retain full reconciliation for missing/uncertain events. Separately, the static audit found inactive query/cache code as a larger candidate; it needs its own review of module boundaries and compatibility. No whole-history, application-wide invariant, 50% reduction, or application-wide 100× claim is made.

## Third batch — live Notes derivations

Body-only edits no longer copy the backlink index. In the 10,000-entry fixture the baseline was 4.96 ms per call (p95 5.71 ms); the candidate was below 1 µs per call (24 groups of 40 repeated calls per version after four warmups, sequential isolated runs). At that resolution, the small candidate value is not a dependable whole-editor ratio. Reproduce with `AURIS_BACKLINKS_EDIT_BENCHMARK=1 npx vitest run tests/unit/notes/backlinks-fan-in-benchmark.test.ts --maxWorkers=1`, on both revisions with the same fixture. Save, watcher and directory reconciliation behavior was not changed.

**Fast-path argument:** with the same lookup and source path, identical raw target sequences resolve to identical outgoing target sets. Body, display alias and heading text do not enter this resolver call. No entry can change in that case. On other edits, reads observe the original index until the first actual change, then the copy; unchanged arrays remain shared and any mutated arrays are replaced rather than modified in place. The 250-case property in `tests/unit/notes/backlinks-invariants.test.ts` (seed `115027`) checks index identity and rebuilt contents for body and link-label edits. This does not prove that live edge additions follow the rebuilt order: take sources in order `[a.md, b.md]` with only `b.md` initially linking to a third note. Adding the same link to `a.md` appends it in the incremental result (`[b.md, a.md]`), while a fresh rebuild follows input order (`[a.md, b.md]`). The optimization deliberately preserves existing ordering rather than silently changing the UI contract.

Notes creation and rename now call the same previously identical Unicode filename slug implementation. The third batch passed production build and postbuild, Windows Electron Notes Explorer smoke with no page errors, changed-file lint, the 57-test workbench/backlink regression run, and a 19-test rerun including the new property. **Cumulative** source footprint relative to `7e8ef20`: 181,973 → 181,481 lines (−492, approximately 0.27%). All changes remain unmerged in the isolated worktree.

## Optimization branch scope

Also removes 1,622 lines from a mutually referencing, unused query/cache layer. The active providers, local stores, and API routes are retained. Total scoped source reduction on this branch: 2,114 physical lines relative to `7e8ef20`. No version bump or release configuration changes.
