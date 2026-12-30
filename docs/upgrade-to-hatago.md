# Upgrading from `self-host` to `hatago`

`self-host` has been renamed to `hatago`. Existing Hosts upgrade in place
without moving Platform State, recreating containers, re-issuing certificates,
or restarting native Applications.

> For `v0.32.0`, the GitHub repository moves to `momoi-labs/hatago`.
> GitHub redirects existing `momoi-labs/self-host` links. Hosts running
> `v0.31.0` can still upgrade because the release includes both `hatago_*`
> and `self-host_*` archives.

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
curl -fsSL https://raw.githubusercontent.com/momoi-labs/hatago/main/install.sh | bash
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
[GitHub Releases](https://github.com/momoi-labs/hatago/releases), verify the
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
existing binaries to `/root/hatago.previous`, then replaces `hatago`,
`self-host` and `/usr/libexec/self-host/native-source-build`. It also updates
existing copies of both commands in `/usr/bin` and `/usr/local/bin`.

The script restarts the active unit and rolls back if the public `/console/`
page fails to respond. For a custom API address, set `HATAGO_DEPLOY_API` to
the base URL reachable from the Host. The script prints the probe URL and
ignores `HATAGO_API` and `SELF_HOST_API`. No API key is required.
To restore the previous files manually, run
`mise run deploy-snapshot <server> --rollback`. If the daemon is stopped or
failed, rollback uses the single installed primary unit.

### macOS: `install.sh` and Homebrew cask

On an existing macOS Host:

```bash
curl -fsSL https://raw.githubusercontent.com/momoi-labs/hatago/main/install.sh | bash
```

On a configured Host, the installer updates `/usr/local/bin/hatago` and
`/usr/local/bin/self-host`. It keeps the LaunchDaemons, Colima, resolvers,
native helper and s6 bundle in place. It loads any missing Platform, native
or vmnet jobs from their existing plists. If setup stopped partway through,
rerun the installer with the same settings to finish the missing steps,
including vmnet. Restart the Platform daemon when ready.

```bash
sudo launchctl kickstart -k system/dev.momoi.self-host
```

To update the privileged helper and s6 too, opt in during a maintenance
window. The legacy setting is `SELF_HOST_UPDATE_MACOS_HELPER=1`.

```bash
curl -fsSL https://raw.githubusercontent.com/momoi-labs/hatago/main/install.sh |
  HATAGO_UPDATE_MACOS_HELPER=1 bash
```

The installer restarts the native supervisor after replacing the helper.
The replacement drops its Full Disk Access grant. If native Applications
use external drives, [renew the grant and restart the supervisor](macos-native-applications.md#external-drives).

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
`/var/lib/self-host`. The Platform checks these paths when it needs native
supervision. If both contain native state, resolve the conflict before using
native Applications.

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

These steps assume the Host ran `self-host` before the upgrade. Keep the
original Platform State, service arguments and environment. On a fresh
`hatago` Host, `v0.31.0` cannot discover the new defaults or read
`HATAGO_*` settings. Before starting it, set `SELF_HOST_DATA_DIR` to the
existing data directory and translate the other settings to `SELF_HOST_*`.
Check the paths for native Applications and Virtual machines before proceeding.
An explicit data directory changes where `v0.31.0` looks for their data.

For a snapshot deployment, `mise run deploy-snapshot <server> --rollback`
restores the previous binaries and restarts the daemon. This returns to
`v0.31.0` only if that was the previous build.

For a script or package install, follow these steps.

1. On Linux, run `systemctl show -p Id -p ExecStart hatago.service` to find the
   primary unit and its executable. Use `self-host.service` if there is no
   `hatago.service`. Stop the primary unit with `sudo systemctl stop <unit>`.
   On macOS, run `sudo launchctl bootout system/dev.momoi.self-host`.
2. Reinstall the saved `self-host-bin` 0.31.0 package, or run the installer
   with the original executable directory. For example, for a script install
   under `/usr/local/bin`, run

   ```bash
   curl -fsSL https://raw.githubusercontent.com/momoi-labs/hatago/main/install.sh |
     HATAGO_BINARY_ONLY=1 INSTALL_DIR=/usr/local/bin bash -s -- v0.31.0
   ```

3. The old release installs only `self-host`. If the Linux unit runs
   `/usr/local/bin/hatago serve`, use `sudo systemctl edit --full <unit>` to
   change it to `/usr/local/bin/self-host serve`. Keep all other arguments.
   Use `/usr/bin/self-host` for a package install. Check any drop-ins with
   `systemctl cat <unit>`, reapply file capabilities if required, then run
   `sudo systemctl daemon-reload` and `sudo systemctl start <unit>`.
   On macOS, make the same executable change if needed in `ProgramArguments`
   and run `sudo launchctl bootstrap system /Library/LaunchDaemons/dev.momoi.self-host.plist`.
4. Verify the running daemon. From the LAN, request
   `curl -fsS http://<host-ip>/setup/info` on the Host's HTTP proxy port and
   check that `version` is `0.31.0`. If setup is unavailable, check `version`
   on the authenticated `/health` endpoint. Run `self-host apps list` and
   confirm the expected Applications are present.
