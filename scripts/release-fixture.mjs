import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./release-cargo.sh", import.meta.url));
export const targets = [
  "x86_64-unknown-linux-gnu",
  "aarch64-unknown-linux-gnu",
  "aarch64-apple-darwin",
];
export const intelMac = targets[2].replace("aarch64", "x86_64");
const s6Tools = ["s6-svscan", "s6-supervise", "s6-svscanctl", "s6-svc", "s6-svwait", "s6-svok", "s6-svstat", "s6-log", "s6-setlock", "s6-ftrigrd"];

export function tools(target) {
  return target.endsWith("-linux-gnu") ? [...s6Tools, "source-build-guard"] : s6Tools;
}

export function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "release-artifacts-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const prebuilt = join(cwd, "downloaded binaries");
  return {
    cwd,
    prebuilt,
    artifact(target, mode = 0o755) {
      const directory = join(prebuilt, target);
      mkdirSync(directory, { recursive: true });
      const file = join(directory, "hatago");
      writeFileSync(file, Buffer.from(`binary for ${target}\0\xff`, "latin1"));
      chmodSync(file, mode);
      const bundle = join(directory, "s6");
      mkdirSync(join(bundle, "bin"), { recursive: true });
      mkdirSync(join(bundle, "licenses"));
      for (const tool of tools(target)) {
        writeFileSync(join(bundle, "bin", tool), `binary ${tool} for ${target}`, { mode: 0o755 });
      }
      for (const license of (target.endsWith("-linux-gnu") ? ["s6", "skalibs", "musl", "zig"] : ["s6", "skalibs"])) {
        writeFileSync(join(bundle, "licenses", `${license}.txt`), `${license} license`);
      }
      writeFileSync(join(bundle, "versions.txt"), `target ${target}\nprefix ${target.endsWith("-linux-gnu") ? "/usr/libexec/self-host/s6" : "/Library/PrivilegedHelperTools/dev.momoi.self-host.s6"}\n`);
      return file;
    },
    run(target, overrides = {}) {
      return spawnSync("bash", [script, "build", `--target=${target}`, "--release", "--locked"], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, HATAGO_PREBUILT_DIR: undefined, SELF_HOST_PREBUILT_DIR: prebuilt, ...overrides },
      });
    },
  };
}
