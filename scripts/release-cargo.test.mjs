import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { fixture, targets, intelMac, tools } from "./release-fixture.mjs";

test("imports all three targets without changing their bytes or executable mode", (t) => {
  const f = fixture(t);
  for (const target of targets) {
    const source = f.artifact(target);
    const result = f.run(target);
    assert.equal(result.status, 0, result.stderr);
    const output = join(f.cwd, "target", target, "release", "hatago");
    assert.deepEqual(readFileSync(output), readFileSync(source));
    assert.ok(statSync(output).mode & 0o111);
    const s6 = join(f.cwd, "target", target, "release", "s6");
    {
      for (const tool of tools(target)) {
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
  for (const tool of tools(target)) {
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
  writeFileSync(join(bundle, "versions.txt"), `target ${target}\nprefix /wrong\n`);
  assert.notEqual(f.run(target).status, 0);
  writeFileSync(join(bundle, "versions.txt"), `target ${target}\nprefix /usr/libexec/self-host/s6\n`);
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
  writeFileSync(join(oldBuild, "hatago"), "stale binary");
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

test("rejects unknown targets and selects the new artifact directory even when empty", (t) => {
  const f = fixture(t);
  assert.notEqual(f.run("unknown-target").status, 0);
  f.artifact(targets[0]);
  assert.notEqual(f.run(targets[0], { HATAGO_PREBUILT_DIR: "" }).status, 0);
  assert.equal(f.run(targets[0], { HATAGO_PREBUILT_DIR: f.prebuilt, SELF_HOST_PREBUILT_DIR: "missing" }).status, 0);
});

test("both GoReleaser builds select the hatago workspace package", () => {
  const config = readFileSync(new URL("../.goreleaser.yml", import.meta.url), "utf8");
  const builds = config.split(/^builds:\n/m)[1].split(/^\S/m)[0].split(/^  - id: /m);
  for (const id of ["linux", "macos"]) {
    const build = builds.find((block) => block.startsWith(`${id}\n`));
    assert.ok(build, `missing ${id} build`);
    const flags = build.match(/^    flags: \[(.+)\]/m)?.[1].split(/,\s*/);
    assert.ok(flags?.includes("--package=hatago"), `missing package flag for ${id}`);
  }
});
