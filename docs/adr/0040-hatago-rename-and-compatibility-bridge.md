# Hatago rename and backwards-compatibility bridge

The Platform is renamed from `self-host` to `hatago` across the CLI, Rust
workspace (`hatago`, `hatago-console-assets`), npm packages (`hatago`,
`hatago-console`), web console, and active documentation. Existing live Hosts
running `self-host` must upgrade in place without losing Platform State,
Applications, managed PostgreSQL databases, certificates, passkeys, or breaking
existing scripts and systemd/launchd setups.

## Single binary with `argv[0]` dispatch

The Rust workspace builds one binary, `hatago` (`default-run = "hatago"`),
rather than linking a second binary target. At startup, the CLI inspects
`argv[0]` against a strict two-value basename allowlist: `"self-host"` displays
`"self-host"` in help and version output; anything else displays `"hatago"`.

Installers and Linux packages place the same compiled executable as two
separate regular files (`hatago` and `self-host`, writing `hatago` first and
atomically replacing `self-host` last). Neither is a symlink or shell wrapper,
because native supervision and source-build guards reject symlinks and
unprotected paths. Both basenames are accepted by protected-executable checks.

## Side-effect-free layout discovery

Before opening SQLite or creating any directory, `src/host_layout.rs` probes
the default roots read-only and fails closed on I/O or permission errors:

- Explicit `-D/--data-dir`, `HATAGO_DATA_DIR`, or `SELF_HOST_DATA_DIR` selects
  that exact path with `data_dir_given() == true`. Legacy discovery never
  simulates fallback by setting `explicit = true`, because `data_dir_given()`
  governs Lima home placement, Linux native-data placement, reset, and
  uninstall.
- Otherwise, `~/.config/hatago` and `~/.config/self-host` are inspected for
  state markers (`state/platform.db`, `state/platform.json`, `config.json`,
  `dns.json`, `certs`). Legacy-only state selects `~/.config/self-host` in
  place; fresh Hosts select `~/.config/hatago`; two distinct populated roots
  (different device/inode) fail closed with an error naming both paths and
  `-D`.
- On Linux, `/var/lib/hatago` and `/var/lib/self-host` follow the same rule,
  also checking `hatago-native.service` vs `self-host-native.service`. Fresh
  Hosts default to `/var/lib/hatago`; upgraded Hosts keep `/var/lib/self-host`
  in place so cgroup roots and protected paths do not change.

## Environment variables and logging

All configuration variables move to `HATAGO_*` with strict precedence handled
by `src/compat.rs` (without mutating the process environment via
`std::env::set_var`):

```text
explicit CLI flag > HATAGO_<SUFFIX> (present, even if empty) > SELF_HOST_<SUFFIX> (only if HATAGO_<SUFFIX> is unset) > default
```

Shell scripts use Bash-3-compatible presence expansion
`${HATAGO_X-${SELF_HOST_X-}}` so an explicit empty `HATAGO_*=""` still beats
`SELF_HOST_*`. Invalid Unicode in `HATAGO_*` errors rather than falling back.

Generated Application variables (`PROXY_IP`, `GIT_COMMIT`, `GIT_BRANCH`,
`GIT_TAG`, `SLOT`, `REPLICA_INDEX`, `REPLICAS`, `SLOT_DIR`) are dual-emitted
under both `HATAGO_*` and `SELF_HOST_*` and dual-reserved against user
overwrites without rewriting stored YAML or recreating existing workloads on
first reconcile. `src/logging.rs` translates legacy `RUST_LOG` target
directives referencing `self_host` to `hatago` in memory unless a `hatago`
directive overrides them.

## Frozen internal helper prefixes

- **Linux:** `/usr/libexec/self-host/s6` and
  `/usr/libexec/self-host/native-source-build` stay frozen as the internal
  bridge paths. Because s6 compiles absolute helper paths into its binaries,
  keeping one prefix ships a single verified s6 bundle per target with zero
  version skew and zero symlinks in protected paths.
- **macOS:** `/Library/PrivilegedHelperTools/dev.momoi.self-host`,
  `/Library/PrivilegedHelperTools/dev.momoi.self-host.s6`,
  `/Library/Application Support/self-host/{native,native-data}`,
  `/private/etc/sudoers.d/self-host-native`, and `dev.momoi.self-host*`
  LaunchDaemon labels stay frozen. On existing Mac Hosts, `install.sh` leaves
  the installed helper untouched so ad-hoc signature changes do not revoke
  Full Disk Access grants for external drives.

## Additive systemd adoption

Upgrades never edit, delete, or restart `self-host.service` or
`self-host-native.service`. Replacing the binary at `/usr/bin/self-host` or
`/usr/local/bin/self-host` upgrades an existing unit on its next restart.
Because `self-host-native.service` uses `KillMode=control-group`, restarting it
would kill every running native Application slot.

`install.sh` and `assets/linux/postinstall.sh` add `hatago.service` and
`hatago-native.service` alias symlinks pointing to the existing legacy units
when unoccupied, then reload systemd. Fresh `HATAGO_NATIVE=1` installs write
`hatago-native.service` (using `/var/lib/hatago/native` and
`StateDirectory=hatago`) with a `self-host-native.service` alias. `setup-dns`
follows the same rule for `hatago-dns.service` and `self-host-dns.service`.

## Dual release archives and bridge packages

- Every release and snapshot publishes both `hatago_<tag>_<target>.tar.gz`
  (containing `hatago`) and `self-host_<tag>_<target>.tar.gz` (containing
  `self-host`) in `checksums.txt`, so unmodified `v0.31.0` installers and
  pinned device-setup commands keep working.
- Linux packages keep the `self-host-bin` name with
  `provides: [self-host, hatago]` and `conflicts: [self-host]`, shipping both
  `/usr/bin/hatago` and `/usr/bin/self-host` so existing package-manager
  upgrades succeed without manual package replacement.
- The Homebrew cask stays `self-host` in `momoi-labs/homebrew-packages` and
  exposes both `hatago` and `self-host`.

## Frozen live-host identifiers

The following runtime, storage, and protocol identifiers stay frozen for this
release so live state, trust stores, browsers, and external clients continue
working without migration:

- SQLite `state/platform.db` (`schema_version = 3`), `state/platform.lock`,
  `state/platform.json` import barrier, and Compose sidecars.
- Docker/Compose `sf-app-<id>`, `sf-app-<id>-<svc>`, `sf-app-<id>_<vol>`,
  `sf-system-*`, `sf-apps`, `sf-private-<id>`, `sf.app.*` / `sf.source` labels,
  `sf-source-` / `sf-img-` / `self-host-dev-` image prefixes, and
  `/data/.self-host-dev-ownership-v1`.
- Native `sf-app-<id>` accounts, GECOS/RealName markers
  (`self-host Application <id>`, `self-host retired Application <id>`),
  `.self-host/{mise,releases}`, `.self-host-worker`, and `SF_TERMINAL_SESSION`.
- Lima `sf-dev-<id>`, `/var/run/self-host-vmnet.sock`, guest
  `/etc/self-host-environment`, `self-host-environment.service`, and `SF_STEP`.
- Managed PostgreSQL `sf_admin`, `SF_POSTGRES_PASSWORD`, `stanza=main`,
  `pgbackrest.conf`, and collection kinds.
- Private CA CN `Self-Host LAN CA`, WebAuthn RP ID (only `rp_name` becomes
  `"hatago"`), cookie `__Host-self-host-session`, header
  `x-self-host-recovery`, `setup-` / `sk-` / `deploy_` token prefixes, HTTP
  routes, Git OAuth popup discriminator `self-host-git-callback`, MCP
  `serverInfo.name = "self-host"` and all 29 tool names, and JSON log
  `service.name = "self-host"`.
- Console `localStorage` reads `hatago:apps-view` and `hatago:layout:<key>`
  first, falling back to `self-host:*` when absent.

## GitHub repository rename

For `v0.32.0`, we rename the GitHub repository to `momoi-labs/hatago`.
GitHub redirects existing `momoi-labs/self-host` links to the new repository.
We publish both `hatago_*` and `self-host_*` archives so the `v0.31.0`
installer can still download the filename it expects after the redirect.

## Consequences

- Existing `self-host` Hosts upgrade in place and can roll back cleanly to
  `v0.31.0` because `schema_version = 3` and physical layouts are unchanged.
- Fresh Hosts see `hatago` everywhere in the CLI, console, data roots, and
  systemd units.
- The codebase carries a small, explicit compatibility surface (`src/compat.rs`,
  `src/host_layout.rs`, dual release archives, and bridge package names) until
  a future major release retires it.
- Historical ADRs (`0001`–`0039`), `CHANGELOG.md`, and archived research and
  planning documents remain untouched as primary historical records.

**Status:** accepted
