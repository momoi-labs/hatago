import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync, lstatSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const unitPath = fileURLToPath(new URL("../assets/linux/self-host-native.service", import.meta.url));
const postinstallPath = fileURLToPath(new URL("../assets/linux/postinstall.sh", import.meta.url));
const goreleaserPath = fileURLToPath(new URL("../.goreleaser.yml", import.meta.url));

const script = readFileSync(postinstallPath, "utf8");

test("linux native unit file targets /usr/bin/self-host", () => {
  const unit = readFileSync(unitPath, "utf8");
  assert.match(unit, /^ExecStart=\/usr\/bin\/self-host native-scan --root \/var\/lib\/self-host\/native$/m);
});

test("linux package postinstall script has valid POSIX sh syntax and is wired into goreleaser", () => {
  const syntax = spawnSync("sh", ["-n", postinstallPath], { encoding: "utf8" });
  assert.equal(syntax.status, 0, syntax.stderr);

  assert.doesNotMatch(script, /\$\{\w+[:+?=-]/);
  assert.deepEqual(
    new Set(Array.from(script.matchAll(/\$\{?([a-zA-Z_]\w*)/g), match => match[1])),
    new Set(["unit", "old_exec", "new_exec", "tmp", "state"]),
  );
  assert.match(script, /\/etc\/systemd\/system\/self-host-native\.service/);
  assert.match(script, /\/usr\/local\/bin\/self-host/);
  assert.match(script, /\/usr\/bin\/self-host/);

  const goreleaser = readFileSync(goreleaserPath, "utf8");
  assert.match(goreleaser, /postinstall:\s*assets\/linux\/postinstall\.sh/);
  assert.match(goreleaser, /archlinux:\s*\n\s+scripts:\s*\n\s+postupgrade:\s*assets\/linux\/postinstall\.sh/);
});

const legacy = "[Service]\nExecStart=/usr/local/bin/self-host native-scan --root /var/lib/self-host/native\n";
const migrated = legacy.replace("/usr/local/bin/", "/usr/bin/");

function fixture(t, { mode = 0o644, state = "active", content = legacy, symlink = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "self-host-postinstall-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const unit = join(dir, "self-host-native.service");
  if (symlink) symlinkSync("target", unit);
  writeFileSync(unit, content);
  chmodSync(unit, mode);
  const before = lstatSync(unit);
  const copy = script
    .replace("/etc/systemd/system/self-host-native.service", "self-host-native.service")
    .replace("[ ! -e /usr/local/bin/self-host ]", "[ ! -e local-binary ]")
    .replace("/run/systemd/system", ".");
  assert.doesNotMatch(copy, /\/etc\/systemd|\/run\/systemd|! -e \//);
  writeFileSync(join(dir, "postinstall.sh"), copy);
  writeFileSync(join(dir, "calls"), "");
  writeFileSync(join(dir, "systemctl"), `#!/bin/sh
echo "$*" >> calls
if [ "$1" = show ]; then echo "${state}"; fi
`, { mode: 0o755 });

  function run() {
    const result = spawnSync("sh", ["postinstall.sh"], {
      cwd: dir, encoding: "utf8", env: { PATH: `${dir}:/usr/bin:/bin` },
    });
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(join(dir, "calls"), "utf8").trim().split("\n").filter(Boolean);
  }

  function assertUntouched() {
    assert.deepEqual(run(), []);
    assert.equal(lstatSync(unit).ino, before.ino);
    assert.equal(readFileSync(unit, "utf8"), content);
  }

  return { dir, unit, before, run, assertUntouched };
}

for (const [state, mode, restart] of [
  ["active", 0o600, false],
  ["inactive", 0o644, false],
  ["failed", 0o600, true],
  ["activating", 0o644, true],
]) {
  test(`postinstall migrates a ${mode.toString(8)} unit when ${state}`, t => {
    const { unit, before, run } = fixture(t, { state, mode });
    const calls = ["daemon-reload", "show -p ActiveState --value self-host-native.service"];
    if (restart) calls.push("restart self-host-native.service");
    assert.deepEqual(run(), calls);
    assert.equal(readFileSync(unit, "utf8"), migrated);
    const after = statSync(unit);
    assert.equal(after.mode & 0o777, mode);
    assert.equal(after.uid, before.uid);
    assert.equal(after.gid, before.gid);
  });
}

test("postinstall leaves custom ExecStart untouched", t => {
  fixture(t, { content: legacy.replace("/usr/local/bin/", "/opt/bin/") }).assertUntouched();
});

test("postinstall leaves symlinked units untouched", t => {
  fixture(t, { symlink: true }).assertUntouched();
});

test("postinstall leaves the unit untouched while the local binary exists", t => {
  const { dir, assertUntouched } = fixture(t);
  writeFileSync(join(dir, "local-binary"), "");
  assertUntouched();
});

test("postinstall succeeds and preserves the unit if rewriting fails", t => {
  const { dir, assertUntouched } = fixture(t);
  writeFileSync(join(dir, "sed"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  assertUntouched();
});
