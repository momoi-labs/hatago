import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { fixture, targets, intelMac, tools } from "./release-fixture.mjs";

test("GoReleaser packages a snapshot from all three prebuilt targets", (t) => {
  const f = fixture(t);
  for (const target of targets) f.artifact(target);
  for (const path of [
    ".goreleaser.yml", "Cargo.toml", "crates/console-assets/Cargo.toml", "LICENSE",
    "scripts/release-cargo.sh", "scripts/release-s6.sh", "assets/linux/postinstall.sh",
  ]) {
    cpSync(new URL(`../${path}`, import.meta.url), join(f.cwd, path));
  }
  const result = spawnSync("goreleaser", ["release", "--snapshot", "--clean", "--skip=validate,publish"], {
    cwd: f.cwd,
    encoding: "utf8",
    env: { ...process.env, HATAGO_PREBUILT_DIR: f.prebuilt, CARGO_TARGET_DIR: join(f.cwd, "target") },
  });
  if (result.error?.code === "ENOENT" && process.env.CI === undefined) {
    return t.skip("goreleaser is not installed");
  }
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const dist = join(f.cwd, "dist");
  const files = readdirSync(dist);
  checkArchives(f, targets);
  for (const [index, arch] of ["amd64", "arm64"].entries()) {
    const deb = join(dist, files.find(file => file.endsWith(`_${arch}.deb`)));
    const data = execFileSync("ar", ["p", deb, "data.tar.gz"]);
    const dir = join(f.cwd, arch);
    mkdirSync(dir);
    execFileSync("tar", ["xzf", "-", "-C", dir], { input: data });
    for (const file of ["usr/bin/hatago", "usr/bin/self-host", "usr/libexec/self-host/native-source-build"]) {
      checkExecutable(join(dir, file), join(f.prebuilt, targets[index], "hatago"));
    }
    for (const tool of tools(targets[index])) {
      checkExecutable(join(dir, "usr/libexec/self-host/s6", tool), join(f.prebuilt, targets[index], "s6/bin", tool));
    }
  }
  for (const suffix of [".deb", ".rpm", ".pkg.tar.zst"]) {
    const packages = files.filter((name) => name.endsWith(suffix));
    assert.equal(packages.length, 2, `expected two ${suffix} packages`);
  }
  for (const path of [
    "checksums.txt",
    "aur/self-host-bin.pkgbuild",
    "aur/self-host-bin.srcinfo",
  ]) {
    assert.ok(statSync(join(dist, path)).size > 0, `empty ${path}`);
  }
  const cask = readFileSync(join(dist, "homebrew/Casks/self-host.rb"), "utf8");
  assert.ok(cask.includes('homepage "https://github.com/momoi-labs/hatago"'), cask);
  assert.ok(cask.includes("https://github.com/momoi-labs/hatago/releases/download/"), cask);
  assert.ok(cask.includes('binary "hatago", target: "self-host"'));
  assert.ok(cask.includes('binary "hatago"\n'));
  assert.ok(cask.includes('{{staged_path}}/hatago'));
  assert.match(cask, /depends_on arch: :arm64/);
  const macArchive = `hatago_snapshot_${targets[2]}.tar.gz`;
  assert.ok(cask.includes(macArchive), cask);
  assert.ok(!cask.includes(intelMac), cask);
  const checksum = createHash("sha256").update(readFileSync(join(dist, macArchive))).digest("hex");
  assert.ok(cask.includes(checksum), cask);
});

function checkExecutable(file, expected) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile(), file);
  assert.equal(stat.mode & 0o777, 0o755, file);
  assert.deepEqual(readFileSync(file), readFileSync(expected), file);
}

function checkArchives(f, selected) {
  const dist = join(f.cwd, "dist");
  const checksums = readFileSync(join(dist, "checksums.txt"), "utf8").trim().split("\n");
  const expected = [];
  for (const target of selected) {
    const source = join(f.prebuilt, target);
    for (const name of ["hatago", "self-host"]) {
      const file = `${name}_snapshot_${target}.tar.gz`;
      expected.push(file);
      const archive = join(dist, file);
      const checksum = createHash("sha256").update(readFileSync(archive)).digest("hex");
      assert.ok(checksums.includes(`${checksum}  ${file}`), file);
      const dir = join(f.cwd, file);
      mkdirSync(dir);
      execFileSync("tar", ["xzf", archive, "-C", dir]);
      assert.deepEqual(readdirSync(dir).sort(), ["LICENSE", "s6", name].sort());
      checkExecutable(join(dir, name), join(source, "hatago"));
      for (const tool of tools(target)) {
        checkExecutable(join(dir, "s6/bin", tool), join(source, "s6/bin", tool));
      }
      for (const file of ["versions.txt", ...readdirSync(join(source, "s6/licenses")).map(l => "licenses/" + l)]) {
        assert.deepEqual(readFileSync(join(dir, "s6", file)), readFileSync(join(source, "s6", file)));
      }
    }
  }
  assert.deepEqual(readdirSync(dist).filter(n => n.endsWith(".tar.gz")).sort(), expected.sort());
}

test("partial snapshots ship both names for only the requested targets", t => {
  const f = fixture(t);
  const selected = [targets[0], targets[2]];
  for (const target of selected) f.artifact(target);
  for (const path of ["scripts/release-snapshot.sh", "scripts/release-cargo.sh", "LICENSE"]) {
    cpSync(new URL(`../${path}`, import.meta.url), join(f.cwd, path));
  }
  execFileSync("bash", ["scripts/release-snapshot.sh"], {
    cwd: f.cwd, env: { ...process.env, HATAGO_PREBUILT_DIR: f.prebuilt, SELF_HOST_PREBUILT_DIR: "missing" },
  });
  checkArchives(f, selected);
});

function installer(t, command, env, script = "install.sh") {
  const f = fixture(t);
  const source = readFileSync(new URL(`../${script}`, import.meta.url), "utf8").replace(/main "\$@"\s*$/, "");
  return spawnSync("bash", ["-c", source + "\n" + command], {
    cwd: f.cwd, encoding: "utf8", env: { PATH: process.env.PATH, TMPDIR: f.cwd, HOME: f.cwd, ...env },
  });
}

test("installer selects a legacy-only tag and never retries a failed canonical download", t => {
  const target = targets[0];
  const request = `
    detect_os() { echo linux; }
    detect_arch() { echo amd64; }
    curl() {
      if [[ "$2" == */checksums.txt ]]; then
        printf '%s\\n' "$SUMS" > "$4"
      else
        echo "GET $2"
        return 22
      fi
    }
    install_binary v0.31.0
  `;
  const legacy = `${"a".repeat(64)}  self-host_v0.31.0_${target}.tar.gz`;
  const canonical = legacy.replace("self-host", "hatago");
  for (const [SUMS, name] of [[legacy, "self-host"], [legacy + "\n" + canonical, "hatago"]]) {
    const result = installer(t, request, { SUMS });
    assert.equal(result.status, 22, result.stderr);
    assert.deepEqual(result.stdout.split("\n").filter(line => line.startsWith("GET ")), [
      `GET https://github.com/momoi-labs/hatago/releases/download/v0.31.0/${name}_v0.31.0_${target}.tar.gz`,
    ]);
  }
  const failure = installer(t, 'curl() { echo "$2"; return 7; }; install_binary v0.31.0');
  assert.equal(failure.status, 7);
  assert.match(failure.stdout, /checksums\.txt/);
  assert.doesNotMatch(failure.stdout, /tar\.gz/);
  const invalid = installer(t, request, { SUMS: legacy + "\n" + canonical.slice(1) });
  assert.notEqual(invalid.status, 0);
  assert.doesNotMatch(invalid.stdout, /GET /);
});

test("installer prefers present HATAGO values including empty strings before creating directories", t => {
  const vars = ["DNS", "IP", "DATA_DIR", "RUNTIME", "COLIMA_CPU", "COLIMA_MEMORY", "PUBLIC_ZONE",
    "ACME_EMAIL", "DESEC_TOKEN_FILE", "BINARY_ONLY", "NATIVE", "COLIMA_READY_TIMEOUT", "COLIMA_POLL"];
  const command = 'printf "%s\\n" "$DNS_SUFFIX" "$HOST_IP" "$DATA_DIR" "$RUNTIME" "$COLIMA_CPU" "$COLIMA_MEMORY" "$PUBLIC_ZONE" "$ACME_EMAIL" "$DESEC_TOKEN_FILE" "$BINARY_ONLY" "$NATIVE" "$COLIMA_READY_TIMEOUT" "$COLIMA_POLL"; test ! -e old && test ! -e new';
  const env = Object.fromEntries(vars.map(key => ["SELF_HOST_" + key, "old"]));
  for (const value of [undefined, "new", ""]) {
    if (value !== undefined) for (const key of vars) env["HATAGO_" + key] = value;
    const result = installer(t, command, env);
    assert.equal(result.status, 0, result.stderr);
    const expected = vars.map(() => value ?? "old");
    if (value === "") [expected[0], expected[4], expected[5]] = ["home.lan", "4", "6"];
    assert.equal(result.stdout, expected.join("\n") + "\n");
  }
});

const macInstall = `
  DAEMON_DIR="$PWD"
  MAC_HELPER="$PWD/helper"
  MAC_SUDOERS="$PWD/sudoers"
  SOCKET_VMNET_PREFIX="$PWD/vmnet"
  detect_os() { echo darwin; }
  id() { echo operator; }
  lan_interface() { echo en0; }
  install_binary() { :; }
  ask_public_zone() { exit 31; }
  prepare_colima() { exit 32; }
  install_native_macos() { exit 33; }
  install_platform_daemon() { exit 34; }
  install_vmnet() { exit 35; }
  sleep() { :; }
  launchctl() {
    echo "$*" >> calls
    case "$1" in
      print) test ! -f "\${2#system/}.unloaded" && printf '\\tpid = 123\\n' ;;
      bootout) touch "\${2#system/}.unloaded" ;;
      bootstrap) test -f "$3" && test ! -f fail && rm "\${3%.plist}.unloaded" ;;
      enable) : ;;
      *) exit 36 ;;
    esac
  }
  sudo() { test "$1" = launchctl || exit 36; "$@"; }
  native() {
    touch "$PLATFORM_LABEL.native.plist" "$MAC_HELPER" "$MAC_SUDOERS"
    mkdir -p "$MAC_HELPER.s6"
    touch "$MAC_HELPER.s6/s6-svscan"
    chmod +x "$MAC_HELPER" "$MAC_HELPER.s6/s6-svscan"
  }
  platform() {
    mkdir -p "$HOME/.config/self-host"
    touch "$PLATFORM_LABEL.plist" "$HOME/.config/self-host/config.json"
  }
  vmnet() {
    mkdir -p "$SOCKET_VMNET_PREFIX/bin"
    touch "$VMNET_LABEL.plist" "$SOCKET_VMNET_PREFIX/bin/socket_vmnet"
    chmod +x "$SOCKET_VMNET_PREFIX/bin/socket_vmnet"
  }
`;

test("a Mac install interrupted after Colima restores Homebrew on PATH before waiting for Docker", t => {
  const result = installer(t, macInstall + `
    touch "$COLIMA_LABEL.plist"
    ask_public_zone() { :; }
    require_brew() { export PATH="$HOME/brew/bin:$PATH"; }
    wait_for_docker() { test "\${PATH%%:*}" = "$HOME/brew/bin"; }
    init_platform() { echo init; }
    save_public_zone() { :; }
    configure_resolver() { :; }
    trust_ca() { :; }
    install_native_macos() { echo native; }
    install_platform_daemon() { echo platform; }
    install_vmnet() { echo vmnet; }
    main snapshot
    grep -qx "print system/$COLIMA_LABEL" calls
  `, { HATAGO_RUNTIME: "colima" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /init\nnative\nplatform\nvmnet\n/);
});

test("rerunning the Mac installer retries failed bootstraps and leaves loaded daemons alone", t => {
  for (const label of ["dev.momoi.self-host", "dev.momoi.hatago", "dev.momoi.self-host.native", "dev.momoi.self-host.vmnet"]) {
    const result = installer(t, macInstall + `
      platform
      native
      vmnet
      if [ "$LABEL" = dev.momoi.hatago ]; then mv "$PLATFORM_LABEL.plist" "$LABEL.plist"; fi
      touch "$LABEL.unloaded" fail
      set +e
      (set -e; main snapshot)
      status=$?
      set -e
      test "$status" = 1
      test "$(grep -c '^bootstrap ' calls)" = 5
      rm fail
      : > calls
      main snapshot
      test ! -f "$LABEL.unloaded"
      test "$(grep '^bootstrap ' calls)" = "bootstrap system $DAEMON_DIR/$LABEL.plist"
      ! grep -q '^bootout ' calls
    `, { LABEL: label });
    assert.equal(result.status, 0, label + "\n" + result.stderr);
    assert.match(result.stderr, /run this installer again/);
    assert.match(result.stdout, /Existing Mac Host/);
  }
});

test("a partial Mac install resumes vmnet and loads the existing Platform plist", t => {
  const result = installer(t, macInstall + `
    platform
    native
    touch "$PLATFORM_LABEL.unloaded"
    install_vmnet() { echo "installed vmnet"; }
    main snapshot
    test ! -f "$PLATFORM_LABEL.unloaded"
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /installed vmnet/);
  assert.doesNotMatch(result.stdout, /Existing Mac Host/);
});

test("a Mac daemon plist alone cannot stand in for completed initialization", t => {
  const result = installer(t, macInstall + `
    native
    vmnet
    touch "$PLATFORM_LABEL.plist"
    ask_public_zone() { :; }
    prepare_macos_platform() { echo "initializing"; }
    main snapshot
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /initializing/);
});

test("complete Mac upgrades preserve the helper and s6 unless explicitly requested", t => {
  const f = fixture(t);
  f.artifact(targets[2]);
  for (const [settings, refresh] of [
    [{}, false],
    [{ HATAGO_UPDATE_MACOS_HELPER: "1" }, true],
    [{ SELF_HOST_UPDATE_MACOS_HELPER: "1" }, true],
    [{ HATAGO_UPDATE_MACOS_HELPER: "", SELF_HOST_UPDATE_MACOS_HELPER: "1" }, false],
  ]) {
    const result = installer(t, macInstall + `
      platform
      native
      vmnet
      tmpdir="$PWD/release"
      cp -R "$RELEASE" "$tmpdir"
      printf 'target aarch64-apple-darwin\\nprefix %s.s6\\n' "$MAC_HELPER" > "$tmpdir/s6/versions.txt"
      check_native_macos_directory() { :; }
      install_binary() { install_bundled_s6 aarch64-apple-darwin; }
      sudo() {
        case "$1" in
          install) echo "install \${!#}" ;;
          mv) echo "replace $4" ;;
          launchctl) "$@" ;;
          *) exit 37 ;;
        esac
      }
      main snapshot
      cat calls
    `, { ...settings, RELEASE: join(f.prebuilt, targets[2]) });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Existing Mac Host/);
    if (refresh) {
      for (const tool of tools(targets[2])) assert.ok(result.stdout.includes(`/helper.s6/${tool}\n`));
      assert.match(result.stdout, /install .*\/helper\.new\nreplace .*\/helper\n/);
      assert.match(result.stdout, /bootstrap system .*\/dev\.momoi\.self-host\.native\.plist/);
      assert.match(result.stdout, /Full Disk Access/);
      assert.match(result.stdout, /sudo launchctl kickstart -k system\/dev\.momoi\.self-host\.native/);
    } else {
      assert.doesNotMatch(result.stdout, /^(install|replace|bootout|bootstrap) /m);
      assert.match(result.stdout, /HATAGO_UPDATE_MACOS_HELPER=1/);
    }
  }
});

test("Linux upgrades name skipped settings without printing their values", t => {
  for (const prefix of ["HATAGO_", "SELF_HOST_"]) {
    const settings = ["PUBLIC_ZONE", "ACME_EMAIL", "DESEC_TOKEN_FILE", "DNS", "IP"].map(key => prefix + key);
    const result = installer(t, `
      detect_os() { echo linux; }
      install_binary() { :; }
      adopt_services() { :; }
      unit_exists() { return 0; }
      main snapshot
    `, Object.fromEntries(settings.map(key => [key, "private-value"])));
    assert.equal(result.status, 0, result.stderr);
    for (const key of settings) assert.ok(result.stderr.includes(`Skipped ${key} `));
    assert.doesNotMatch(result.stderr, /private-value/);
  }
});

test("Mac cleanup honors empty safety flags and refuses ambiguous plists and default roots", t => {
  const result = installer(t, `
    DAEMON_DIR="$PWD"
    test -z "$FORCE$DELETE_VM$REQUESTED_DIR"
    touch dev.momoi.self-host.plist
    test "$(installed_label '')" = dev.momoi.self-host
    touch dev.momoi.hatago.plist
    if (installed_label ''); then exit 1; fi
    mkdir -p "$HOME/.config/self-host/certs"
    test "$(default_data_dir)" = "$HOME/.config/self-host"
    mkdir -p "$HOME/.config/hatago/certs"
    if (default_data_dir); then exit 1; fi
  `, {
    HATAGO_FORCE: "", SELF_HOST_FORCE: "1", HATAGO_DELETE_VM: "", SELF_HOST_DELETE_VM: "1",
    HATAGO_DATA_DIR: "", SELF_HOST_DATA_DIR: "legacy",
  }, "uninstall.sh");
  assert.equal(result.status, 0, result.stderr);
});
