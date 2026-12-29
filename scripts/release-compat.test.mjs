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
      `GET https://github.com/momoi-labs/self-host/releases/download/v0.31.0/${name}_v0.31.0_${target}.tar.gz`,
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

test("Mac upgrades skip fresh launchd, helper and resolver setup", t => {
  const result = installer(t, `
    DAEMON_DIR="$PWD"
    touch dev.momoi.self-host.plist
    detect_os() { echo darwin; }
    install_binary() { test "$MAC_UPGRADE" = 1; }
    ask_public_zone() { exit 31; }
    bootstrap_macos() { exit 32; }
    main snapshot
    test ! -e unused
  `, { HATAGO_DATA_DIR: "unused" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Existing Mac Host/);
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
