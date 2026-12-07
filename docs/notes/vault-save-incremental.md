# Vault: refresh only the saved path

## Contract

A content change to an existing file can refresh its path without listing
the Vault. The desktop bridge preserves affected paths; direct saves also
request a path refresh without waiting for the watcher. Save conflict
checks, atomic writes and recovery remain unchanged. Watcher bursts use
a fixed flush window rather than postponing delivery after every event.

A missing path, new file, directory event, unsupported client or unknown
notification uses listing reconciliation. Unknown desktop notifications
also invalidate cached bodies, because equal size and modification time
do not establish equal contents. A known file event rereads the affected
cached body for the same reason. Unvisited files stay lazy. Temporary paths
are ignored only when they are the exact paths created by the application's
atomic writer. The real destination is not suppressed, so a subsequent
external write to the same path is still eligible for refresh.

## Scoped correctness argument

Fix one Vault root and a stable set of files. Assume a refresh runs after
the relevant writes settle and every modified path is in the batch. For
any path outside the batch, its previously indexed content is still valid.
For any cached path inside the batch, the store rereads the authoritative
file even if its metadata matches. Therefore the cache matches a full
rebuild on its previously indexed coverage. Edits that change link-resolution
inputs use the existing ordered backlink rebuild with the updated documents.
When those inputs are identical, replacing the body and retaining the
backlink graph is equivalent to recomputing it. Structural changes instead
reconcile the listing. A root switch invalidates the cache, including entries
whose relative paths and fingerprints happen to match.

This argument does not establish that OS watchers deliver all events,
that a read during an external write is atomic, or that every project
invariant holds. Existing conservative fallback remains necessary.
Regression counterexamples on the old implementation include a same-size
rewrite with the same timestamp, an atomic save reported as `rename`,
and two roots with identical fingerprints but different note bodies.
The first and last now have executable regression coverage. Windows and
macOS Electron watcher delivery still require platform testing.

## Reproduce

```sh
npm run test -- tests/unit/notes/vault-incremental-refresh.property.test.ts
AURIS_VAULT_DISK_BENCHMARK=1 AURIS_VAULT_BENCHMARK_OUTPUT=/tmp/auris-bench.json \
  npm run test -- tests/unit/notes/large-vault-disk-benchmark.test.ts
```

The benchmark pairs six saves with a full refresh against six saves with
a path refresh in a real 10,000-file Vault. It asserts **10,000 versus
one** metadata query, **one versus zero** directory-list requests, and two
body reads on both paths (write-conflict check and refresh). It exercises
the store and filesystem, not Electron IPC, rendering, or user-perceived
save latency. The property tests compare generated edits to a full rebuild and verify
write side effects across arbitrary save baselines. The bounded model also
checks 203,589 traces (two paths, three states each, up to four mutations).
