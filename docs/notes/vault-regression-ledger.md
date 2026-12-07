# Vault regression ledger

This is a bounded inventory of the Vault save, indexing and recovery changes
identified in Git history and incident notes. It does not cover every historical
bug in Auris. “Generated” means executable property tests; retained examples
and proposed properties are identified separately.

| Historical fix | Existing evidence | Property / gap |
| --- | --- | --- |
| [Nested listing stack overflow](https://github.com/xhslam/Auris/commit/37cbb50f4ac85b21e732221f0ca2aca92dfa54b2) | 150,000-file walker regression | Generated small trees check enumeration, ignored folders, order, metadata errors, and names-only I/O. The large fixed case stays: small trees cannot certify the stack bound. |
| [Avoid rereading warm Vault](https://github.com/xhslam/Auris/commit/b31ac0ac4e533fe49c8b713cb87ba78d1cbafb0f) and [backlink reuse](https://github.com/xhslam/Auris/commit/18f36eb64017db4cd8f8dcbf5ec73ae359583273) | 10k fixture and paired real-disk runs; generated edits with aliases, links and duplicate notifications match a full rebuild | Metadata I/O drops from 10,000 calls to one, not all work to constant time. Array copies and in-memory graph rebuilds can still be linear. Add generated create/delete/rename batches and verify equivalence. |
| [Write conflicts](https://github.com/xhslam/Auris/commit/86d052d5906f0a71df6fd1180fc765b03c81bd48) and [stale conflict choice](https://github.com/xhslam/Auris/commit/0a20a6ae82a53ce7869ad345b82c2bfa810574c4) | Generated write-side-effects test; focused conflict-choice regressions | Safe-write property is conditional on no overlapping external modification between read and write. Add an interleaving test for historical-content reappearance. |
| [Rename and recovery ordering](https://github.com/xhslam/Auris/commit/9da574545fde91de099f9afe2bfbbf3e953c2d0c) and [slow workspace hydration](https://github.com/xhslam/Auris/commit/eafef43e4ba8f46984c7652f8a18b1da70897ed9) | Fixed regressions for pending saves, rename claims, dirty drafts and navigation | Generate short schedules of edits, writes, cleanup, rename and root switches. Draft identity and latest user navigation must survive stale completions. |
| [Queued refresh and editor flush](https://github.com/xhslam/Auris/commit/04b2181878a0a870e563c0af50091f41a3f403f8) | Store and editor sync regressions | Verify settlement and publication order on generated deferred jobs. |
| [MCP save ordering and BOM](https://github.com/xhslam/Auris/commit/7d1aee146237e4c9f0cbe3438f22e4d64c397a88), [Unicode handling](https://github.com/xhslam/Auris/commit/272b9c32b2229a3be2c43980e0cd16d2ee1d3ef9) and [fenced-block round trips](https://github.com/xhslam/Auris/commit/a60f1ca71cd22972c5a554feed5c0538685da96d) | Targeted save/MCP/serializer examples and deterministic round-trip corpus | Generate protected Markdown/Unicode fixtures and assert the canonical form stabilizes; verify MCP acknowledgement follows persistence. |
| [Clean editor overlay](https://github.com/xhslam/Auris/commit/2916435b0b07a88d8c783086a75c206bbb80c2f4) | Focused editor test and separate real Electron Vault-file-tree smoke | Extend to authoritative deletion, equal pre-save/post-event bytes, and a newer unsaved edit during acknowledgement. Standalone Markdown uses another code path. |

## Proof boundary and concrete counterexamples

The fixed-root batch invariant is proven under the assumptions that every
mutation is reported, that a flush rereads its announced paths, and disk writes
are quiescent at flush. If a mutation affects key P, its notification either
includes P or requests a full reconciliation, so the update replaces the cache
for P. If P is outside the batch, its content did not change. Induction on
batches gives equivalence to a full snapshot under those assumptions. The
finite executable model checks 203,589 traces: two paths, three content states,
at most four mutations. This does not prove watcher delivery, concurrent
write safety, or application-wide correctness.

A deterministic reproduction using the actual Notes hook with injected storage
and clock identified these gaps at the draft revision:

1. **Clean deletion during post-save reread:** save A→B, then remove the file
   before the reread settles. The on-disk path is absent, but a clean overlay
   can still show B. A matching authoritative absence should retire the
   clean overlay, not discard a dirty draft.
2. **Vault identity:** with a dirty A/same.md and a distinct B/same.md, a
   same-path overlay can display A's draft while B is selected. Pin overlay,
   queued writes, and delayed cleanup to root identity as well as path.
3. **External reappearance of historic bytes:** after A→B→C, an external
   write restores B while the user is drafting D. B can be treated as an
   old self-write by content alone; save retries over it. Provenance or a
   root/version-bound observation, not byte equality alone, must justify
   bypassing a conflict.

4. **Shape change plus edit:** an internal rename projects a clean copy at the
   new name. If the first authoritative snapshot of that path already has
   newer external contents, the projection may never be retired.
5. **Revert during failed acknowledgement:** save A→B; the save-scoped
   reread fails; the watcher later confirms an external write of A. Content
   equality with the pre-save snapshot is not evidence that the update is stale.

These reproductions are not claims of a Windows/macOS desktop failure for
these edge cases. They are candidates for separate verified fixes.
