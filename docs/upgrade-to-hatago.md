# Upgrading from `self-host` to `hatago`

`self-host` has been renamed to `hatago`. Existing Hosts upgrade in place
without moving Platform State, recreating containers, re-issuing certificates,
or restarting native Applications.

> The GitHub repository remains `momoi-labs/self-host` for this release. Keep
> using `momoi-labs/self-host` for release downloads, installer URLs, and issue
> links.

## What changes vs what stays frozen

**What changes:**

- The canonical CLI command is `hatago`. Both `hatago` and `self-host` are
  installed as regular executables with identical bytes, so existing scripts,
  units, and CLI invocations continue to work.
- Environment variables accept `HATAGO_*` with automatic fallback to
  `SELF_HOST_*`.
- Fresh Hosts use `~/.config/hatago` for Platform State, `/var/lib/hatago` for
  Linux native supervision, and `hatago.service` / `hatago-native.service` /
  `hatago-dns.service` on systemd.
- Generated Application variables (`HATAGO_PROXY_IP`, `HATAGO_GIT_*`,
  `HATAGO_SLOT`, `HATAGO_REPLICA_INDEX`, `HATAGO_REPLICAS`, `HATAGO_SLOT_DIR`)
  are dual-emitted alongside their legacy `SELF_HOST_*` names on the next
  normal build or start.
- Releases publish both `hatago_<tag>_<target>.tar.gz` and legacy
  `self-host_<tag>_<target>.tar.gz` tarballs in `checksums.txt`.

**What stays frozen on an existing Host:**

- **Platform State:** `~/.config/self-host/` (`state/platform.db` at
  `schema_version = 3`, `certs/`, `dns.json`, `config.json`, `apps/`) is
  detected and used in place. Nothing is moved or migrated.
- **Linux native supervision and helpers:** `/var/lib/self-host/{native,native-data}`,
  `/usr/libexec/self-host/s6`, `/usr/libexec/self-host/native-source-build`,
  and `self-host-native.service` stay in place.
- **macOS LaunchDaemons and native helper:** `dev.momoi.self-host`,
  `dev.momoi.self-host.native`, `dev.momoi.self-host.colima`,
  `dev.momoi.self-host.vmnet`, `/Library/PrivilegedHelperTools/dev.momoi.self-host`,
  `/Library/PrivilegedHelperTools/dev.momoi.self-host.s6`,
  `/Library/Application Support/self-host/{native,native-data}`, and
  `/private/etc/sudoers.d/self-host-native` stay in place.
- **Workloads and identifiers:** Docker `sf-*` containers, projects, networks,
  volumes, and labels; managed PostgreSQL `sf_admin` / `SF_POSTGRES_PASSWORD`
  and S3 backup repositories; native `sf-app-<id>` accounts and `.self-host/`
  homes; Lima `sf-dev-<id>` VMs and `/var/run/self-host-vmnet.sock`.
- **Auth, TLS, and wire contracts:** `Self-Host LAN CA`, WebAuthn RP ID and
  registered passkeys, `__Host-self-host-session` cookie,
  `x-self-host-recovery` header, API keys and routes, Git OAuth popup
  discriminator `self-host-git-callback`, and MCP `serverInfo.name`
  (`"self-host"`) with all 29 tools.

## Supported upgrade paths

Take a backup of `~/.config/self-host/` with the daemon stopped first (see
[Backup](operating.md#backup)).

### Linux: `install.sh`

```bash
curl -fsSL https://raw.githubusercontent.com/momoi-labs/self-host/main/install.sh | bash
```

The installer verifies `checksums.txt`, downloads
`hatago_<tag>_<target>.tar.gz`, updates `/usr/libexec/self-host/s6` and
`/usr/libexec/self-host/native-source-build`, installs both
`$INSTALL_DIR/hatago` and `$INSTALL_DIR/self-host` as regular files with
`cap_net_bind_service=+ep`, and adds non-destructive systemd aliases if
`self-host.service` or `self-host-native.service` exist. It does **not** edit
or restart your daemon unit; restart it when ready:

```bash
sudo systemctl restart self-host.service
```

### Linux: distribution packages (`self-host-bin`)

Linux packages keep the `self-host-bin` bridge package name (with
`provides: [self-host, hatago]`) so package managers upgrade cleanly in place.
Download the package and `checksums.txt` from
[GitHub Releases](https://github.com/momoi-labs/self-host/releases), verify the
checksum, and install:

```bash
sha256sum --check --ignore-missing checksums.txt
sudo pacman -U ./self-host-bin-<version>-1-<arch>.pkg.tar.zst # Arch / Omarchy
sudo apt install ./self-host-bin_<version>_<arch>.deb       # Debian / Ubuntu
sudo dnf install ./self-host-bin-<version>-1.<arch>.rpm      # Fedora
```

The package installs `/usr/bin/hatago`, `/usr/bin/self-host`,
`/usr/libexec/self-host/native-source-build`, and `/usr/libexec/self-host/s6`.
Its post-install hook adds `hatago.service` and `hatago-native.service` aliases
when the legacy units exist and does not restart either service. If your unit
relies on file capabilities rather than systemd `AmbientCapabilities`, re-apply
them and restart the main daemon:

```bash
sudo setcap cap_net_bind_service=+ep /usr/bin/hatago /usr/bin/self-host
sudo systemctl restart self-host.service
```

### Linux: `scripts/deploy-snapshot.sh`

For Hosts updated directly from a local checkout via Rex:

```bash
mise run deploy-snapshot <server>
```

`scripts/deploy-snapshot.sh` detects the single active Platform unit
(`hatago.service` or `self-host.service`) and its install prefix, backs up the
existing binaries to `/root/hatago.previous`, atomically replaces `hatago`,
`self-host`, and `/usr/libexec/self-host/native-source-build`, restarts the
active unit, and rolls back automatically if `/health` does not report
`"status": "ok"`. Use `mise run deploy-snapshot <server> --rollback` to restore
the previous binary manually.

### macOS: `install.sh` and Homebrew cask

On an existing macOS Host:

```bash
curl -fsSL https://raw.githubusercontent.com/momoi-labs/self-host/main/install.sh | bash
```

When `install.sh` detects existing `dev.momoi.self-host*` LaunchDaemons or
`/Library/PrivilegedHelperTools/dev.momoi.self-host`, it updates
`/usr/local/bin/hatago` and `/usr/local/bin/self-host` and leaves LaunchDaemons,
Colima, resolvers, and the native helper untouched. Restart the Platform daemon
when ready:

```bash
sudo launchctl kickstart -k system/dev.momoi.self-host
```

> **Full Disk Access note (macOS native Applications):** macOS ties Full Disk
> Access to the ad-hoc signature of
> `/Library/PrivilegedHelperTools/dev.momoi.self-host`. Because `install.sh`
> keeps the installed helper in place on existing Mac Hosts, upgrading to
> `hatago` does **not** drop an existing Full Disk Access grant. If you ever
> replace or reinstall the helper, re-add it under **System Settings > Privacy
> & Security > Full Disk Access** and run
> `sudo launchctl kickstart -k system/dev.momoi.self-host.native`.

For CLI-only installs on macOS, the Homebrew cask stays `self-host` in
`momoi-labs/homebrew-packages` and exposes both `hatago` and `self-host`
(`brew upgrade --cask self-host`). Do not use the cask to manage a full Host.

## Automatic discovery and environment precedence

Before opening SQLite or creating any directory, `hatago` probes `~/.config/hatago`
and `~/.config/self-host` (read-only):

- Only `~/.config/self-host` has state → uses `~/.config/self-host` in place.
- Only `~/.config/hatago` has state → uses `~/.config/hatago`.
- Neither has state → uses `~/.config/hatago`.
- **Both have distinct state** → stops before writing anything with:
  `Found state in both ~/.config/hatago and ~/.config/self-host. Use -D to select the intended data directory.`

The same rule applies to Linux native supervision under `/var/lib/hatago` and
`/var/lib/self-host`: if both contain native state, startup fails closed until
the conflict is resolved.

Environment variables follow strict precedence:

```text
explicit CLI flag > HATAGO_<NAME> (present, even if empty) > SELF_HOST_<NAME> (only if HATAGO_<NAME> is unset) > default
```

Legacy `RUST_LOG` directives targeting `self_host` (such as `self_host=debug`)
are automatically translated to `hatago` in memory when no `hatago` directive
overrides them.

## Additive systemd adoption and optional cutover

Upgrading never edits, deletes, or restarts `self-host.service` or
`self-host-native.service`. Because `self-host-native.service` uses
`KillMode=control-group`, restarting it would terminate all running native
Applications.

Instead, `install.sh` and the `self-host-bin` post-install hook create
non-destructive aliases when unoccupied:

- `/etc/systemd/system/hatago.service` → `self-host.service`
- `/etc/systemd/system/hatago-native.service` → `self-host-native.service`

If you want to cut over your main daemon unit from `self-host.service` to a
primary `hatago.service` later, you can do so manually during a maintenance
window:

```bash
sudo systemctl stop self-host.service
sudo rm -f /etc/systemd/system/hatago.service
sudo mv /etc/systemd/system/self-host.service /etc/systemd/system/hatago.service
sudo sed -i 's|/self-host serve|/hatago serve|g' /etc/systemd/system/hatago.service
sudo ln -s hatago.service /etc/systemd/system/self-host.service
sudo systemctl daemon-reload
sudo systemctl enable --now hatago.service
```

Leave `self-host-native.service` as the primary native unit on upgraded Hosts
so `/var/lib/self-host/native` and the delegated cgroup path remain unchanged.

## Verification

After restarting the Platform daemon:

```bash
hatago --version
self-host --version
hatago apps list
systemctl status hatago.service       # Linux (or sudo launchctl print system/dev.momoi.self-host on macOS)
```

Confirm in the console (`https://console.<your-dns-suffix>`) that:

1. Your existing passkey signs in without re-registration.
2. All Applications, managed databases, DNS Records, and routes appear and
   answer normally.
3. On Linux with native Applications, running native slots kept their PIDs
   across the Platform daemon restart.

## Rollback to `v0.31.0`

Because Platform State (`schema_version = 3`), certificates, Docker resources,
and native supervision roots are unchanged, rolling back to `v0.31.0` is safe:

1. Stop the Platform daemon (`sudo systemctl stop self-host.service` on Linux,
   or `sudo launchctl bootout system/dev.momoi.self-host` on macOS).
2. Reinstall `v0.31.0`:
   - Script install: `curl -fsSL https://raw.githubusercontent.com/momoi-labs/self-host/main/install.sh | bash -s -- v0.31.0`
   - Linux package: reinstall the saved `self-host-bin` `0.31.0` package file
     (and re-apply `setcap` if needed).
   - Snapshot deploy: `mise run deploy-snapshot <server> --rollback`.
3. Start the Platform daemon again and verify `self-host --version` and
   `self-host apps list`.
