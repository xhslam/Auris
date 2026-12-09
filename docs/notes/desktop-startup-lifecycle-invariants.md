# Desktop startup lifecycle invariants

The readiness probe and window startup are separate. A health response proves
that a specific owned transport attempt is responding. It does not establish
that the current Review page is visible or usable.

| Invariant | Ownership rule |
|---|---|
| Denied lock cannot start a renderer | Only the primary singleton owner may enter boot or recovery. |
| Cancel is terminal for that launch | Invalidate the generation before awaiting it. A pending probe, retry timer, or child event can no longer commit or create resources. |
| At most one logical probe per attempt | Acquire the probe slot before requesting. Retire it once on response, timeout, or abort. A late callback still belongs to its old request. |
| Readiness belongs to the current child and window | A proof is accepted only by its owning attempt and active probe. A display/readiness completion may affect only its captured, still-current window. A handoff cannot focus a loading window as if it were usable. |
| Recovery is single-flight, including failure effects | Repeated handoffs join one recovery. Only its owner reports failure and requests lock release; a failed hidden window does not count as a usable window. |
| Cleanup is once per owned resource | Detach ownership before running cleanup. Reentrant quit, exit, and error callbacks observe retired resources and do not dispose them again. |

## Concrete counterexamples on `704eb933`

The following call orderings were exercised using the exact source functions
with deterministic child, BrowserWindow, and process fakes. They are source
regressions, not native Electron reproductions.

1. Submit start, then stop while the first attempt is pending. The stop issued
   no kill. Reject the first attempt: the retry still started with the second
   budget. Let the retry succeed: the original start promise resolved with a
   ready URL before stop got to kill the retry.
2. Enter `ensureMainWindow` twice while the first window exists but its
   load is held. The second call reached show and focus before load completed.
3. Invoke two recoveries joined to one failing creation. Both reported the
   same failure and both requested quit. Separately, make an allocated
   BrowserWindow reject its initial navigation: the hidden failed window
   prevented quit, and a subsequent ensure showed it without retrying load.

## Executable bounded specification

```sh
node --test tests/electron/desktop-startup-lifecycle.model.test.cjs
```

The state explorer starts once with an acquired singleton and once with a
denied singleton. It explores joins, cancellation, duplicate cleanup, window
open/close/failure, two renderer attempts, two probe numbers per attempt, and
callbacks in arbitrary delivery order through depth ten. Retired callbacks are
kept as actions, not assumed to disappear when cancellation is requested.

The safe model examines 183 distinct states and 1,970 transitions. Deleting
each of nine guards exposes a counterexample. Examples: timeout a probe and
deliver its late success; fail attempt 1, start attempt 2, and deliver proof
for attempt 1; close the first window, build a replacement, then deliver the
first window's readiness; or let two handoffs start recovery together.

A direct inductive argument checks the same rules: only the elected owner
creates resources; cancel retires active resources and forbids later
acquisition; only matched active callbacks publish readiness; each cleanup
takes ownership away before it can re-enter; and a recovery token is acquired
before other handoffs can run. The model checks logical ownership, not atomic
port reservation, physical child exit, GUI rendering, OS singleton delivery,
or delivery of a network/timer callback. Electron integration and native
Windows evidence are separate gates for those behaviors.
