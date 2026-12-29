import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  dnsCommand, installLocalCommand, installReleaseCommand, trustCliCommand, trustNativeCommand,
} from "../src/lib/setupCommands.ts";

const fingerprint = Array(32).fill("AB").join(":");
const caUrl = "http://192.0.2.10/setup/ca.pem";
const binary = "hatago test binary\n";
const sha256 = createHash("sha256").update(binary).digest("hex");
const source = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), "setup-compat-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stubs = join(root, "stubs");
  mkdirSync(stubs);
  const stub = (name, body) => {
    writeFileSync(join(stubs, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(stubs, name), 0o755);
  };
  stub("sudo", 'exec "$@"');
  stub("uname", "echo x86_64");
  stub("systemctl", '[ "$1" = --version ] && echo "systemd 258"; exit 0');
  stub("curl", `while [ "$1" != -o ]; do shift; done; printf '%s' '${binary}' > "$2"`);
  const run = (command) => execFileSync("bash", ["-c", command.replace(/\/(usr\/local\/bin|etc\/systemd)/g, `${root}/$1`)], {
    env: { PATH: `${stubs}:${process.env.PATH}`, TMPDIR: root }, stdio: "pipe",
  });
  return { root, run };
}

test("the release command keeps the repository URL and skips Host setup under either name", () => {
  assert.equal(
    installReleaseCommand("v1.2.3"),
    "curl -fsSL https://raw.githubusercontent.com/momoi-labs/self-host/main/install.sh | HATAGO_BINARY_ONLY=1 SELF_HOST_BINARY_ONLY=1 bash -s -- 'v1.2.3'",
  );
});

test("the certificate command uses the hatago CLI", () => {
  assert.equal(
    trustCliCommand("console.home.lan:8443", fingerprint),
    `hatago trust-ca --from 'console.home.lan:8443' --fingerprint '${fingerprint}'`,
  );
});

test("the local command verifies the binary and installs both names", { skip: process.platform !== "linux" }, (t) => {
  const { root, run } = sandbox(t);
  const bin = join(root, "usr/local/bin");
  assert.throws(() => run(installLocalCommand("linux", "http://192.0.2.10/setup/binary", "0".repeat(64), "x86_64")));
  assert.equal(existsSync(bin), false);
  assert.throws(() => run(installLocalCommand("linux", "http://192.0.2.10/setup/binary", sha256, "arm64")));
  assert.equal(existsSync(bin), false);
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "self-host"), "old");
  run(installLocalCommand("linux", "http://192.0.2.10/setup/binary", sha256, "x86_64"));
  assert.equal(readFileSync(join(bin, "hatago"), "utf8"), binary);
  assert.equal(readFileSync(join(bin, "self-host"), "utf8"), binary);
});

test("Linux DNS setup creates one delegate and reuses a self-host one", { skip: process.platform !== "linux" }, (t) => {
  const { root, run } = sandbox(t);
  const delegate = (name) => join(root, `etc/systemd/dns-delegate.d/${name}-home.lan.dns-delegate`);
  const content = "[Delegate]\nDNS=192.0.2.10\nDomains=~home.lan\nDefaultRoute=no\n";
  run(dnsCommand("linux", "192.0.2.10", "home.lan"));
  assert.equal(readFileSync(delegate("hatago"), "utf8"), content);
  assert.equal(existsSync(delegate("self-host")), false);
  rmSync(delegate("hatago"));
  writeFileSync(delegate("self-host"), "old");
  run(dnsCommand("linux", "192.0.2.10", "home.lan"));
  assert.equal(readFileSync(delegate("self-host"), "utf8"), content);
  assert.equal(existsSync(delegate("hatago")), false);
});

test("native trust commands are valid shell and reuse a self-host anchor", () => {
  for (const platform of ["macos", "linux"]) {
    const command = trustNativeCommand(platform, caUrl, fingerprint);
    execFileSync("bash", ["-n", "-c", command]);
    assert.ok(command.includes(`= '${fingerprint}' ]`));
  }
  const linux = trustNativeCommand("linux", caUrl, fingerprint);
  for (const dir of ["/etc/pki/ca-trust/source/anchors", "/usr/local/share/ca-certificates"]) {
    assert.ok(linux.includes(`f='${dir}/hatago-ca.crt'; [ ! -e '${dir}/self-host.crt' ] || f='${dir}/self-host.crt'; sudo cp "$d/ca.pem" "$f"`));
  }
});

test("values are quoted against the shell", () => {
  const output = execFileSync("bash", ["-c", trustCliCommand("a'$(echo x)", "f").replace("hatago trust-ca --from", "printf %s")]);
  assert.ok(output.toString().startsWith("a'$(echo x)"));
});

test("frozen identifiers keep their self-host names", () => {
  assert.match(source("lib/gitAuthorization.ts"), /"self-host-git-callback"/);
  assert.match(source("components/AppSummary.tsx"), /\^\(sf-\|self-host-dev-\|sha256:\)/);
});
