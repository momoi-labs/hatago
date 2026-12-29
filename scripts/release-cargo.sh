#!/usr/bin/env bash
# Import matrix-built artifacts without compiling in the publishing job.
set -euo pipefail

prebuilt="${HATAGO_PREBUILT_DIR-${SELF_HOST_PREBUILT_DIR-}}"
if [[ -z "$prebuilt" ]]; then
  exec cargo "$@"
fi
target=""
for arg in "$@"; do
  case "$arg" in
    --target=*) target="${arg#--target=}" ;;
  esac
done

case "$target" in
  x86_64-unknown-linux-gnu|aarch64-unknown-linux-gnu|aarch64-apple-darwin) ;;
  *) echo "Unsupported or missing release target: $target" >&2; exit 1 ;;
esac

source_binary="$prebuilt/$target/hatago"
if [[ -L "$source_binary" || ! -f "$source_binary" || ! -x "$source_binary" ]]; then
  echo "Missing executable release artifact: $source_binary" >&2
  exit 1
fi

bundle="$prebuilt/$target/s6"
tools=(s6-svscan s6-supervise s6-svscanctl s6-svc s6-svwait s6-svok s6-svstat s6-log s6-setlock s6-ftrigrd)
licenses=(s6 skalibs)
prefix=/Library/PrivilegedHelperTools/dev.momoi.self-host.s6
if [[ "$target" == *-linux-gnu ]]; then
  tools+=(source-build-guard)
  licenses+=(musl zig)
  prefix=/usr/libexec/self-host/s6
fi
if [[ ! -d "$bundle" || -n "$(find "$bundle" -type l -print)" ]]; then
  echo "Missing or symlinked s6 bundle" >&2; exit 1
fi
for tool in "${tools[@]}"; do
  if [[ ! -f "$bundle/bin/$tool" || ! -x "$bundle/bin/$tool" ]]; then
    echo "Missing executable s6 artifact: $bundle/bin/$tool" >&2
    exit 1
  fi
done
for license in "${licenses[@]}"; do
  [[ -s "$bundle/licenses/$license.txt" ]] || { echo "Missing s6 license: $license" >&2; exit 1; }
done
grep -qxF "target $target" "$bundle/versions.txt" || { echo "Wrong or missing s6 target metadata" >&2; exit 1; }
grep -qxF "prefix $prefix" "$bundle/versions.txt" || { echo "Wrong or missing s6 prefix" >&2; exit 1; }

mkdir -p "target/$target/release"
cp "$source_binary" "target/$target/release/hatago"
rm -rf "target/$target/release/s6"
cp -R "$bundle" "target/$target/release/s6"
