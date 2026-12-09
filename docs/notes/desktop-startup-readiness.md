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
