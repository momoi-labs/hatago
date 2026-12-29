# Releases

Changesets keeps one version PR open. Merging it tags the version and runs
GoReleaser, which publishes GitHub assets and the Homebrew Cask. Linux packages
for pacman, apt, and dnf are attached to each release. AUR publication is
disabled. Nothing is published to npm.

## First release

The initial changeset includes the changes since `v0.3.0` and proposes
`v0.4.0`. The root `package.json` starts at the last published version,
`0.3.0`. Cargo already says `0.4.0`; the first version PR brings them together.
Later releases update both manifests in that PR.

Complete the package registry setup below before merging the first version PR.
Merging the implementation PR only opens the version PR.

## Registry setup

1. Use the public GitHub repository `momoi-labs/homebrew-packages` with an initial
   commit, such as a README. GoReleaser will maintain `Casks/self-host.rb` there.
2. Create a fine-grained GitHub token restricted to that repository, with
   **Contents: Read and write**. Store it as the organization Actions secret
   `HOMEBREW_TAP_TOKEN`, with access granted to `momoi-labs/self-host`.
3. In this repository's **Settings > Actions > General**, enable **Allow GitHub
   Actions to create and approve pull requests**. The version workflow uses the
   built-in `GITHUB_TOKEN` with explicit workflow permissions.

The version workflow explicitly dispatches CI on its PR branch and calls the
release workflow after tagging. GitHub does not trigger these workflows from
events created with `GITHUB_TOKEN`.

Stable releases require `HOMEBREW_TAP_TOKEN`. Snapshots and
prereleases do not update Homebrew. No AUR key or account is required.
GoReleaser still generates the AUR recipe under `dist/aur/`, with upload disabled.

## Add release notes

From the repository root:

```sh
npm ci
npm run changeset
```

Select `hatago`, choose the version bump, and describe the user-visible
change in English. Commit the generated `.changeset/*.md` with the change.
Use a patch for fixes and a minor for new behavior. Changesets combines pending
entries into the next version PR. Documentation-only changes need no changeset.

On `main`, the Version workflow opens or updates `chore: release hatago`.
Review its changelog and version, wait for CI, then merge it. The PR updates
`package.json`, `package-lock.json`, `Cargo.toml`, and `Cargo.lock` together.
Do not bump these versions by hand.

The release workflow extracts that version's summary from `CHANGELOG.md` and
passes it to GoReleaser with `--release-notes`. GoReleaser publishes it as the
GitHub release description, followed by a link to the full comparison between
tags. Keep `changelog.disable` set to `false`: disabling the changelog also
prevents GoReleaser from reading the supplied notes.

## Release outputs

The Release workflow builds three targets in parallel, each on its own runner.
Each job builds the console and one Rust binary natively. The macOS job runs on
Apple Silicon. Linux jobs use Ubuntu 24.04 runners of the matching architecture
because `aws-lc-sys` does not cross-compile reliably with Zig. Linux jobs use
Zig only to build the private s6 tools. A final job downloads the artifacts
and runs GoReleaser to package and publish them without compiling again.

CI sets `HATAGO_PREBUILT_DIR` (legacy `SELF_HOST_PREBUILT_DIR` also works) to the downloaded artifacts. The Rust tool hook
in `scripts/release-cargo.sh` imports each binary and its s6 bundle. It
rejects missing executables, missing license notices and mismatched target
metadata. Local GoReleaser runs use Cargo and `scripts/release-s6.sh` when that
variable is unset.

GoReleaser produces:

- Six tarballs per full release — canonical
  `hatago_v<version>_<rust-target>.tar.gz` (containing `hatago`) and legacy
  compatibility `self-host_v<version>_<rust-target>.tar.gz` (containing
  `self-host`), each with the MIT license, `s6/bin`, `s6/licenses` and
  `s6/versions.txt`. Existing `install.sh` URLs keep working.
- Two packages per Linux format, for amd64 and arm64: `.pkg.tar.zst`, `.deb`,
  and `.rpm` under the bridge package name `self-host-bin` (providing both
  `self-host` and `hatago`). Each installs `/usr/bin/hatago`,
  `/usr/bin/self-host`, the capability-free native build copy
  (`/usr/libexec/self-host/native-source-build`) and the s6 tools. Each format
  uses its distribution's architecture and dependency names.
- `checksums.txt` with SHA-256 hashes of the downloadable packages and archives.
- A Homebrew Cask (`self-host` in `momoi-labs/homebrew-packages`) with the
  Apple Silicon archive URL, exposing both `hatago` and `self-host`, and its
  SHA-256 hash.
- A local AUR `self-host-bin` recipe with both Linux architectures and their
  hashes. It is not pushed to the AUR.

The Cask is macOS-only. It installs an unsigned, non-notarized binary and removes
the quarantine attribute from that binary in its install hook, as described in
the [GoReleaser Cask documentation](https://goreleaser.com/customization/publish/homebrew_casks/).
The package does not configure Docker, DNS, privileges, or daemon supervision.
Uninstalling removes the binary; it preserves Platform State.

### Bundled Linux supervision

Linux releases include s6 2.15.1.0 and skalibs 2.15.1.0. The build script
checks the pinned SHA-256 hashes of both upstream source archives and uses
Zig 0.13.0 to link static musl executables for each target. Build prerequisites
are Zig, Python 3, GNU make, curl, tar and shasum.

The bundle contains the eight tools used directly by hatago, plus
`s6-supervise` and `s6-ftrigrd`. It disables execline and compiles absolute
helper paths, following the upstream [s6 build options](https://github.com/skarnet/s6/blob/v2.15.1.0/INSTALL).
No distribution s6 package or shared skarnet library is required.

The installer, Debian, RPM and Arch packages install these executables into
`/usr/libexec/self-host/s6` (kept frozen as the internal bridge path). The AUR
recipe uses the same paths. License notices
for s6, skalibs, musl and Zig, plus version metadata, go into
`/usr/share/licenses/self-host-bin/s6`.
The runtime prefers the complete protected bundle and retains distribution
tools as a fallback for source builds and older installations.

Bundling does not enable a daemon. `HATAGO_NATIVE=1` (or legacy
`SELF_HOST_NATIVE=1`) still opts into the
Linux boot service. See [Native applications](native-applications.md#linux-boot-supervision).

## Retry or build a snapshot

In **Actions > Release > Run workflow**, use an existing tag
to retry a failed release. The workflow checks out that tag, checks the version,
and uses its changelog. Re-running the Version workflow alone will not retry a
tag it has already created.

For tags before the parallel artifact workflow, including `v0.4.0`, re-run the
original release run instead. Those tags have the older GoReleaser configuration.

Leave the input as `snapshot` to replace the moving snapshot prerelease from
the selected branch. It includes tarballs, Arch, Debian, RPM packages, and checksums, but
does not update package registries or become GitHub's latest stable release.

Set **targets** to a comma-separated list, such as `x86_64-unknown-linux-gnu`,
to build only those targets. A partial snapshot has only the tarballs and
checksums, which is what `install.sh snapshot` downloads. Stable releases
always build every target.

## Verification

Run these checks before merging release changes:

```sh
npm ci
npm run test:release
goreleaser check
actionlint
```

The version tests exercise Changesets in a temporary Git repository, check Cargo
synchronization, and verify that tagging a version twice does not publish twice.
The artifact tests verify that publishing preserves each target's binary and
rejects incomplete Linux bundles. CI cross-compiles both s6 targets and checks
their architecture and static linking. A clean container tests installation,
readiness, crash recovery, logs and shutdown without a system s6 package.
On an Apple Silicon Mac with Rust, the s6 build prerequisites, cargo-zigbuild
and GoReleaser 2.20.7 installed, build all packages without publishing:

```sh
(cd console && npm ci && npm run build)
HOMEBREW_TAP_TOKEN='' goreleaser release --snapshot --clean
```

After the first stable release, verify all three targets where available:

1. On Apple Silicon, run `brew install --cask momoi-labs/packages/self-host`, then
   `hatago --help` and `self-host --help`. Run `brew uninstall --cask self-host`
   and confirm that Homebrew removed both links.
2. Download a release's Linux package and `checksums.txt`. Verify its hash
   with `sha256sum --check --ignore-missing checksums.txt`, then install it with
   the command for your distribution in the README.
3. Run `hatago --help` and query the installed package with
   `pacman -Q self-host-bin`, `dpkg-query -W self-host-bin`, or
   `rpm -q self-host-bin`. Remove it with your package manager and confirm
   `/usr/bin/hatago` and `/usr/bin/self-host` are gone.
4. For a configured Host, stop its existing daemon, start `hatago serve`,
   open its console, and click **Applications**. The list should load. Click
   an Application to verify its details still load after the package upgrade.
