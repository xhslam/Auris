# Cold Vault open: acceptance invariants

These checks constrain the Notes explorer and document loader. They do not
claim a proof of the complete application, an OS filesystem watcher, or
external editors that do not generate observable events.

| Invariant | Observable acceptance check |
|---|---|
| Listing is not hydration | The authoritative names-only listing is visible while the eager first body's read remains unresolved. A metadata count at first tree display must not scale with the number of Markdown files. |
| User selection is not behind optional work | Hold the first body's read, select a different visible note, and reach its editable body before releasing the first read. Repeat with the first note already registered as an open tab. |
| Root switch is not behind optional work | While A's eager read is held, list and open B. Switch back to A and open its fresh body before resolving the original A request. Its late completion cannot modify the current A snapshot. |
| Pending read cannot outlive invalidation | While an uncached path's first read is held, deliver a same-fingerprint modification event and open that path. Its fresh body stays visible after the old read completes. |
| Failed speculation is not a broken explorer | Reject the first body's read. Keep the already-listed tree and successfully open another note. |
| Warm save stays incremental | After a cold names-only listing, change one loaded path without changing its bytes count or timestamp. A known-path refresh must read the new contents, leave the other Vault alone, and call neither the full listing nor a recursive walk. |

## Counterexamples on the review baseline

At `32e96938e8e241d2d8c7d18f6ca0d51decb66f88`, the standalone
Vitest suite found three failures: the first blocked read holds the
serializer, so selecting a ready note issues no read for it, switching
issues no listing for B, and a known path event cannot stat the blocked
path until the first body has finished. The first read's failure preserving the
tree and the warm single-path refresh both passed. That baseline's Electron
smoke released the first body before clicking, so its cold assertion proved
tree visibility, not actual editor readiness.

Run the suite:

```sh
npm test -- tests/unit/notes/vault-cold-open-invariants.test.ts
```

Native smoke additionally checks the visible tree and editor against real
Electron and filesystem behavior. The focused Vitest suite uses synthetic
roots and deferred completions to control the order without relying on
wall-clock timing.

## Proof obligations for a detached read

An optional body read can return after a new selection, write, invalidation,
or Vault activation. Its completion is safe to publish only when it still
belongs to the current root **activation** and is current for that path.
A root string comparison is insufficient: A → B → A reuses the string, but
must not reuse the activation. A same-root path check alone is also
insufficient if a newer request or write already superseded the read.

For a bounded pure transition model, give each root activation an epoch and
each selected path a latest operation ticket. A root switch advances the
epoch and clears projected documents; a request or committed write advances
the ticket for that path. A completed read publishes only if both its epoch
and ticket are current. By induction, unrelated transitions do not alter
the provenance of already-projected documents, a switch removes previous
projections, and each newly published body bears the current activation.
A completed read for a different path is not gated by an unrelated blocked
read. This is conditional on the observer being able to identify root
activation and path invalidation, and the filesystem promises for the
selected note actually settling.

The executable model in `tests/unit/notes/vault-cold-open-model.test.ts`
visited 32,985 trace nodes through depth
seven over listing, root switches, two paths' read requests and commits,
and arbitrary pending-read completion order. It allowed 12,182 publications,
dropped 5,070 stale read completions, and observed 917 alternate-note
completions while the first path still had a held read. Two minimal failures
if the guards are omitted:

- No activation epoch: list A₁ → request first₁ → switch to B → switch
  to A₃ → list A₃ → request first₁ → complete old A₁ request. The
  per-activation ticket number matches, but the activation does not.
- No per-path ticket: list A → request first₁ → request first₂ → complete
  first₁. A known path invalidation needs to supersede even a pending read
  whose path has not yet entered the cache.

These results are for that bounded model. The runnable tests above and the
Electron smoke supply separate implementation evidence.
