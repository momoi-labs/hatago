---
"self-host": patch
---

Linux native Application supervision now resolves the active protected
`self-host` binary instead of assuming `/usr/local/bin/self-host`, so hosts
installed from the `self-host-bin` package (`/usr/bin/self-host`) connect to
s6 without manual workarounds.

Starting `native-scan` or reconciling Applications in `self-host serve` now
rewrites existing s6 `run`, `finish`, and `log/run` scripts (and worker
launcher paths) whenever the binary path changes, recovering services that were
pinned to a removed binary path without restarting already-healthy ones. Linux
packages also update an existing `self-host-native.service` unit that still
points to a removed `/usr/local/bin/self-host`.
