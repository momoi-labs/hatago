---
"self-host": patch
---

This release ships the Linux native Application supervision fixes from v0.30.1.
Supervision finds the active `self-host` binary and refreshes existing s6 scripts
when its path changes.

Cargo 1.100 moved build artifacts, which blocked publication of v0.30.1.
CI and release builds now recognize the new layout and skip the workspace
cache when there are no artifacts to save.
