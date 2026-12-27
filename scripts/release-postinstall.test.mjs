import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

const unitPath = fileURLToPath(new URL("../assets/linux/self-host-native.service", import.meta.url));
const postinstallPath = fileURLToPath(new URL("../assets/linux/postinstall.sh", import.meta.url));
const goreleaserPath = fileURLToPath(new URL("../.goreleaser.yml", import.meta.url));

test("linux native unit file targets /usr/bin/self-host", () => {
  const unit = readFileSync(unitPath, "utf8");
  assert.match(unit, /^ExecStart=\/usr\/bin\/self-host native-scan --root \/var\/lib\/self-host\/native$/m);
});

test("linux package postinstall script has valid POSIX sh syntax and is wired into goreleaser", () => {
  const syntax = spawnSync("sh", ["-n", postinstallPath], { encoding: "utf8" });
  assert.equal(syntax.status, 0, syntax.stderr);

  const script = readFileSync(postinstallPath, "utf8");
  assert.match(script, /\/etc\/systemd\/system\/self-host-native\.service/);
  assert.match(script, /\/usr\/local\/bin\/self-host/);
  assert.match(script, /\/usr\/bin\/self-host/);

  const goreleaser = readFileSync(goreleaserPath, "utf8");
  assert.match(goreleaser, /postinstall:\s*assets\/linux\/postinstall\.sh/);
  assert.match(goreleaser, /archlinux:\s*\n\s+scripts:\s*\n\s+postupgrade:\s*assets\/linux\/postinstall\.sh/);
});
