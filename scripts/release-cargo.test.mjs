import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(new URL("./release-cargo.sh", import.meta.url));
const targets = [
  "x86_64-unknown-linux-gnu",
  "aarch64-unknown-linux-gnu",
  "aarch64-apple-darwin",
];
const intelMac = targets[2].replace("aarch64", "x86_64");
const s6Tools = ["s6-svscan", "s6-supervise", "s6-svscanctl", "s6-svc", "s6-svwait", "s6-svok", "s6-svstat", "s6-log", "s6-setlock", "s6-ftrigrd"];

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "release-artifacts-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const prebuilt = join(cwd, "downloaded binaries");
  return {
    cwd,
    prebuilt,
    artifact(target, mode = 0o755) {
      const directory = join(prebuilt, target);
      mkdirSync(directory, { recursive: true });
      const file = join(directory, "self-host");
      writeFileSync(file, Buffer.from(`binary for ${target}\0\xff`, "latin1"));
      chmodSync(file, mode);
      {
        const bundle = join(directory, "s6");
        mkdirSync(join(bundle, "bin"), { recursive: true });
        mkdirSync(join(bundle, "licenses"));
        for (const tool of s6Tools) {
          writeFileSync(join(bundle, "bin", tool), `binary ${tool} for ${target}`, { mode: 0o755 });
        }
        for (const license of (target.endsWith("-linux-gnu") ? ["s6", "skalibs", "musl", "zig"] : ["s6", "skalibs"])) {
          writeFileSync(join(bundle, "licenses", `${license}.txt`), `${license} license`);
        }
        writeFileSync(join(bundle, "versions.txt"), `target ${target}\nprefix /Library/PrivilegedHelperTools/dev.momoi.self-host.s6\n`);
      }
      return file;
    },
    run(target, directory = prebuilt) {
      return spawnSync("bash", [script, "build", `--target=${target}`, "--release", "--locked"], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, SELF_HOST_PREBUILT_DIR: directory },
      });
    },
  };
}

test("imports all three targets without changing their bytes or executable mode", (t) => {
  const f = fixture(t);
  for (const target of targets) {
    const source = f.artifact(target);
    const result = f.run(target);
    assert.equal(result.status, 0, result.stderr);
    const output = join(f.cwd, "target", target, "release", "self-host");
    assert.deepEqual(readFileSync(output), readFileSync(source));
    assert.ok(statSync(output).mode & 0o111);
    const s6 = join(f.cwd, "target", target, "release", "s6");
    {
      for (const tool of s6Tools) {
        assert.equal(readFileSync(join(s6, "bin", tool), "utf8"), `binary ${tool} for ${target}`);
        assert.ok(statSync(join(s6, "bin", tool)).mode & 0o111);
      }
      assert.equal(readFileSync(join(s6, "licenses", "s6.txt"), "utf8"), "s6 license");
    }
  }
});

test("rejects an incomplete bundle even when a previous complete build exists", (t) => {
  const f = fixture(t);
  const target = targets[0];
  f.artifact(target);
  assert.equal(f.run(target).status, 0);
  const bundle = join(f.cwd, "downloaded binaries", target, "s6");
  for (const tool of s6Tools) {
    const path = join(bundle, "bin", tool);
    chmodSync(path, 0o644);
    assert.notEqual(f.run(target).status, 0, `accepted non-executable ${tool}`);
    chmodSync(path, 0o755);
  }
  rmSync(join(bundle, "bin", "s6-ftrigrd"));
  assert.notEqual(f.run(target).status, 0);
});

test("rejects missing license notices or a bundle for the wrong architecture", (t) => {
  const f = fixture(t);
  const target = targets[0];
  f.artifact(target);
  const bundle = join(f.cwd, "downloaded binaries", target, "s6");
  writeFileSync(join(bundle, "versions.txt"), `target ${targets[1]}\n`);
  assert.notEqual(f.run(target).status, 0);
  writeFileSync(join(bundle, "versions.txt"), `target ${target}\n`);
  for (const license of (target.endsWith("-linux-gnu") ? ["s6", "skalibs", "musl", "zig"] : ["s6", "skalibs"])) {
    const path = join(bundle, "licenses", `${license}.txt`);
    rmSync(path);
    assert.notEqual(f.run(target).status, 0);
    writeFileSync(path, `${license} license`);
  }
});

test("refuses a macOS test prefix or incomplete macOS bundle", (t) => {
  const f = fixture(t);
  const target = targets[2];
  f.artifact(target);
  const bundle = join(f.cwd, "downloaded binaries", target, "s6");
  writeFileSync(join(bundle, "versions.txt"), `target ${target}\nprefix /tmp/s6/bin\n`);
  assert.notEqual(f.run(target).status, 0);
  writeFileSync(join(bundle, "versions.txt"), `target ${target}\nprefix /Library/PrivilegedHelperTools/dev.momoi.self-host.s6\n`);
  rmSync(join(bundle, "bin", "s6-ftrigrd"));
  assert.notEqual(f.run(target).status, 0);
});

test("rejects missing and non-executable artifacts even with an old build present", (t) => {
  const f = fixture(t);
  const target = targets[0];
  const oldBuild = join(f.cwd, "target", target, "release");
  mkdirSync(oldBuild, { recursive: true });
  writeFileSync(join(oldBuild, "self-host"), "stale binary");
  assert.notEqual(f.run(target).status, 0);
  f.artifact(target, 0o644);
  assert.notEqual(f.run(target).status, 0);
});

test("rejects Intel macOS even with a complete artifact", (t) => {
  const f = fixture(t);
  f.artifact(intelMac);
  const result = f.run(intelMac);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unsupported or missing release target/);
});

test("rejects unknown targets and an unset artifact directory", (t) => {
  const f = fixture(t);
  assert.notEqual(f.run("unknown-target").status, 0);
  assert.notEqual(f.run(targets[0], "").status, 0);
});

test("both GoReleaser builds select the self-host workspace package", () => {
  const config = readFileSync(new URL("../.goreleaser.yml", import.meta.url), "utf8");
  const builds = config.split(/^builds:\n/m)[1].split(/^\S/m)[0].split(/^  - id: /m);
  for (const id of ["linux", "macos"]) {
    const build = builds.find((block) => block.startsWith(`${id}\n`));
    assert.ok(build, `missing ${id} build`);
    const flags = build.match(/^    flags: \[(.+)\]/m)?.[1].split(/,\s*/);
    assert.ok(flags?.includes("--package=self-host"), `missing package flag for ${id}`);
  }
});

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
    env: { ...process.env, SELF_HOST_PREBUILT_DIR: f.prebuilt },
  });
  if (result.error?.code === "ENOENT" && process.env.CI === undefined) {
    return t.skip("goreleaser is not installed");
  }
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const dist = join(f.cwd, "dist");
  const files = readdirSync(dist);
  const archives = targets.map((target) => `self-host_snapshot_${target}.tar.gz`);
  assert.deepEqual(files.filter((name) => name.endsWith(".tar.gz")).sort(), archives.sort());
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
  assert.match(cask, /depends_on arch: :arm64/);
  const macArchive = `self-host_snapshot_${targets[2]}.tar.gz`;
  assert.ok(cask.includes(macArchive), cask);
  assert.ok(!cask.includes(intelMac), cask);
  const checksum = createHash("sha256").update(readFileSync(join(dist, macArchive))).digest("hex");
  assert.ok(cask.includes(checksum), cask);
});
