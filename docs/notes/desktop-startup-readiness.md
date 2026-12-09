# Windows desktop startup readiness

The field report contained two different observations: v1.0.52 felt slower to
launch than v1.0.51, and a second launch displayed “无法恢复应用窗口” with a
timeout waiting for localhost:3000. The Vault checks for v1.0.52 started a
server separately, so they cannot validate the installed application's launch.

The readiness loop in both releases requested the full home route and treated
any HTTP status as ready. With a stalled response, its timeout destroyed the
socket, causing both the timeout and resulting error to schedule a retry. A
synthetic loopback run exhibited 1, 2, 4, then 8 requests in successive waves.
Exit of the child could leave the former loop waiting for its 90-second budget.
This reproduces failure modes, not a proven root cause on the reporter's PC.

The candidate checks a lightweight route for proof from the launch it started.
One probe is in flight at a time; child exit cancels it, failed packaged startup
can retry once, and a second click during initial startup cannot start separate
window recovery. The first Windows A/B run showed substantial jitter in the
small fixture and failed the interactive gate (6.000 s candidate vs 3.838 s
v1.0.51 median); the 10,000-file fixture measured 3.695 s vs 7.099 s. Rather than
claim success, the next candidate avoids competing with native setup during
utility-process launch, loads secondary Review views only on navigation, and
lets system fonts paint before requesting optional remote fonts.
The acceptance thresholds are unchanged. Normal startup does not change the preferred loopback port, so
origin-scoped settings stay on the normal origin. Notes indexing and persistence
are unchanged.

Compare the downloadable Windows binaries on the same Windows runner and record
process-to-visible and process-to-interactive timings separately. The check uses
isolated synthetic profiles, not real notes or per-user Windows security
settings. This is application process cold start, not a machine reboot or an
installer download/installation benchmark. See CI evidence for actual numbers.

## Startup and cleanup follow-up

The first visible window and the first successful Review action are separate
metrics. The green 704eb933 run saw a faster visible window than either release
but not a faster completed Review action. A new frame/DOM-level measurement
records when the button is available and confirms the actual click changes
state. Keep the old measurements and avoid comparing across different runners.

The initial Review route no longer eagerly imports the notes storage and its
Markdown/YAML codec just to pass a storage object into unopened secondary
views. Speculative route warming starts later; direct navigation and prefetch
on sidebar hover/focus still work. Renderer startup cancellation aborts probes
before waiting for teardown, creation callers join the current window instead
of focusing it while loading, and concurrent recovery shares one outcome.

For safe pruning, the tracked source on 704eb933 contains 173,532 physical
runtime lines. Conservative traversal from known entry points, including dynamic
imports, reached 158,018; that is not a proof that the remainder is dead. The
follow-up removes three unreferenced TSX components only (236 physical lines):
ReviewPrioritySection and the isolated DesktopCollectionShell /
DesktopShowcaseCard component pair. Shared types, styles and any file with
ambiguous consumers remain in place. This reduces source maintenance, not
work on the measured active startup path.

In the first run with frame-level timing (48200514281), genuine overlapping
starts and both notes smoke tests passed; the 10k fixture nevertheless took
3.894 s to the first successful action versus 2.856 s for 1.0.52 on the same
runner. The candidate's pre-window synchronous repository initialization took
234/489/510 ms across its 10k trials, while opening the Vault watcher took 2 ms.
Avoid opening the AI, history and video repositories on Review startup; their
existing getters still initialize them on first access. Runtime window-state
storage remains on the startup path. Fixtures are now fully generated before
the timed series to avoid per-run bulk create/delete activity near startup.
This is a hypothesis-driven change; compare only within each new Windows run.


## Obsidian comparison: measure the workflow, not just first paint

Obsidian's [Startup time help](https://obsidian.md/help/Help%20and%20support)
separates application launch, Vault loading and workspace/tab restoration.
Its [changelog](https://obsidian.md/changelog/) reports that large Vaults index
while a note is open. These are observable design signals, not claims about
Obsidian's closed implementation, cache format or performance on a synthetic
Auris corpus.

The released desktop name-only listing separates authoritative tree discovery
from speculative reads of the first document. The existing source Electron
Vault regression starts a separate production renderer and navigates straight
to Notes. It guards library I/O and saving, but does not measure the complete
installed-app path the user experiences.

Add the installed Windows path as a separate measurement: launch a fresh
process with an isolated profile, click Notes through the real sidebar, wait
for the 10k corpus tree and its selected note, then prove the editor accepts
an actual change and that it persists. Report launch → Notes, Notes → tree,
and note click → editable, as well as total elapsed. Don't count a visible
window, tree, or loading placeholder as a usable editor. Keep Review, port
conflict, overlapping launch, save/external-edit and cross-Vault guards, and
keep Home as the default destination for fresh profiles and other workspaces.

Notes now waits until its editor bridge represents the foreground document before
idle-loading optional xterm chunks. Explicit terminal open still starts the
existing loader in parallel with session recovery, and editor changes cancel
an obsolete idle callback. This avoids optional work in the first-note interval;
it is not a measured speedup until the installed Windows comparison runs.


A closed window that was on the exact Notes route now resumes there when a
Vault is configured, rather than opening Review and waiting for another
navigation. Measure this as a distinct cold-process reopen, with the profile
previously selecting a known non-default note. Still measure Home → Notes for
fresh profiles. Do not compare click-only timing for an automatic reopen with
a click-based baseline: use launch → actual first edit for that comparison.

On Next/React startup, use the already verified Vault root to hydrate that
root's exact saved active path. This path may be statted and read in parallel
with the names-only walk. It cannot serve as an authoritative file list, bypass
draft recovery, restore a hidden path, or commit after its root or listing
wins the race. The standard write-conflict-safe persistence is unchanged.

The packaged same-run reopen comparison for `fbadbd9` verified the right
non-default file, trusted input and disk writes in all eight samples. Its
candidate median was 4.282 s vs 4.332 s for v1.0.52, and none of the four
candidate runs met the 3.000 s process-to-edit target. First route frame
and first rendered note are distinct. Do not attribute that whole gap to
disk scanning. Follow-up diagnostics use additional launches so the timed
gate is not distorted by logging or interception. Notes loads the optional
export and split-preview renderers only after those actions are requested;
the edit path still uses the same document persistence.

The directory crawl can still compete with that foreground read on a busy
or cloud-backed disk. On an initial desktop Vault connection, give the
verified last note up to 240 ms to begin and finish its scoped read before
starting the names walk. Missing workspace or draft recovery releases the
walk promptly; a stalled body never blocks it beyond the bounded turn.
Explicit URL targets still start listing immediately to resolve the target,
and ordinary refreshes and root changes do not restart this boot delay.
