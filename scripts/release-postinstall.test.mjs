import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync, existsSync, lstatSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync,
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

  const goreleaser = readFileSync(goreleaserPath, "utf8");
  assert.match(goreleaser, /postinstall:\s*assets\/linux\/postinstall\.sh/);
  assert.match(goreleaser, /archlinux:\s*\n\s+scripts:\s*\n\s+postupgrade:\s*assets\/linux\/postinstall\.sh/);
});

const legacy = "[Service]\nExecStart=/usr/local/bin/self-host native-scan --root /var/lib/self-host/native\n";
const migrated = legacy.replace("/usr/local/bin/", "/usr/bin/");

function fixture(t, { mode = 0o644, online = true, name = "self-host", content = legacy, symlink = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "self-host-postinstall-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const unit = join(dir, `${name}-native.service`);
  if (symlink) symlinkSync("target", unit);
  writeFileSync(unit, content);
  chmodSync(unit, mode);
  const before = lstatSync(unit);
  const copy = script
    .replace("dir=/etc/systemd/system", "dir=.")
    .replace('! -e "/usr/local/bin/$name"', '! -e "local-binary"')
    .replaceAll("/run/systemd/system", online ? "." : "offline");
  writeFileSync(join(dir, "postinstall.sh"), copy);
  writeFileSync(join(dir, "calls"), "");
  writeFileSync(join(dir, "systemctl"), `#!/bin/sh
echo "$*" >> calls
`, { mode: 0o755 });

  function run() {
    const result = spawnSync("sh", ["postinstall.sh"], {
      cwd: dir, encoding: "utf8", env: { PATH: `${dir}:/usr/bin:/bin` },
    });
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(join(dir, "calls"), "utf8").trim().split("\n").filter(Boolean);
  }

  function assertUntouched() {
    assert.deepEqual(run(), symlink || !online ? [] : ["daemon-reload"]);
    assert.equal(lstatSync(unit).ino, before.ino);
    assert.equal(readFileSync(unit, "utf8"), content);
  }

  return { dir, unit, before, run, assertUntouched };
}

for (const name of ["self-host", "hatago"]) {
  test(`postinstall repairs only the missing local ${name} command without restarting`, t => {
    const content = legacy.replaceAll("self-host", name);
    const { dir, unit, before, run } = fixture(t, { mode: 0o600, content, name });
    writeFileSync(join(dir, "self-host.service"), "Operator managed");
    assert.deepEqual(run(), ["daemon-reload"]);
    assert.equal(readlinkSync(join(dir, "hatago.service")), "self-host.service");
    if (name === "self-host") assert.equal(readlinkSync(join(dir, "hatago-native.service")), "self-host-native.service");
    assert.equal(readFileSync(unit, "utf8"), migrated.replaceAll("self-host", name));
    const after = statSync(unit);
    assert.equal(after.mode & 0o777, 0o600);
    assert.equal(after.uid, before.uid);
    assert.equal(after.gid, before.gid);
    assert.deepEqual(run(), ["daemon-reload"]);
  });
}

test("postinstall preserves occupied names and skips offline systemd", t => {
  const offline = fixture(t, { online: false });
  assert.deepEqual(offline.run(), []);
  assert.equal(existsSync(join(offline.dir, "hatago-native.service")), false);
  const online = fixture(t, { content: migrated });
  const occupied = join(online.dir, "hatago-native.service");
  symlinkSync("unavailable", occupied);
  assert.deepEqual(online.run(), []);
  assert.equal(readlinkSync(occupied), "unavailable");
});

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
  const { dir, assertUntouched } = fixture(t, { online: false });
  writeFileSync(join(dir, "sed"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  assertUntouched();
});
